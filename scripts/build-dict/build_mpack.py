"""Offline RTX 5060 Ti GPU Kokoro-82M TTS + ffmpeg Ogg Opus + `.mpack` v1 builder.

Implements Contract C13 (64B Little-Endian MPK1 Header + 20B Footer Index + FNV-1a-32 target_hash)
and A2/C3 audio post-processing:
  - Words:    -45dB silence trim + +5dB gain + alimiter(-1.5dB) -> 24kbps VBR voip 24kHz mono .ogg
  - Examples: -45dB silence trim + 2-pass loudnorm (-16 LUFS, TP -1.5) -> 24kbps VBR voip .ogg
  - GPU:      onnxruntime-gpu==1.26.0 (CUDAExecutionProvider: HEURISTIC + pad1d + tf32)
  - Zero C-drive writes: temp files live under --work-dir (default F:\\mora-cache\\mpack-work).

GPL Isolation Notice:
  `espeak-ng` / `phonemizer` run strictly offline at build time here; never linked into APK or Tauri.
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import re
import shutil
import sqlite3
import struct
import subprocess
import sys
import time
import zlib
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any

# Configure DLL paths for existing CUDA 12.8 Toolkit + cuDNN 9.x (zero redundant downloads)
CUDA_BIN_DIRS = [
    r"C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.8\bin",
    r"E:\dependency\mineru\.venv\Lib\site-packages\nvidia\cudnn\bin",
    r"E:\dependency\mineru\.venv\Lib\site-packages\nvidia\cublas\bin",
    r"E:\dependency\mineru\.venv\Lib\site-packages\nvidia\cuda_nvrtc\bin",
]

DEFAULT_DB = pathlib.Path(r"D:\MoraData\words.db")
DEFAULT_OUT_DIR = pathlib.Path(r"D:\MoraData\audio\packs")
DEFAULT_WORK_DIR = pathlib.Path(r"F:\mora-cache\mpack-work")
DEFAULT_MODEL = pathlib.Path(r"F:\mora-research\track-a-tts\models\kokoro-v1.0.onnx")
DEFAULT_VOICES = pathlib.Path(r"F:\mora-research\track-a-tts\models\voices-v1.0.bin")
DEFAULT_FFMPEG = pathlib.Path(r"E:\dependency\ffmpeg\bin\ffmpeg.exe")

PACK_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,15}$")
MPACK_MAGIC = b"MPK1"
MPACK_VERSION = 1
MPACK_HEADER_SIZE = 64
MPACK_FLAG_OGG_OPUS = 0x01
MPACK_FLAG_FOOTER_INDEX = 0x02

TRIM_FILTER = (
    "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.03:"
    "stop_periods=-1:stop_threshold=-45dB:stop_silence=0.05"
)
WORD_AF = f"{TRIM_FILTER},volume=5dB,alimiter=limit=-1.5dB:attack=5:release=50"
# Calibrated against Kokoro-82M af_heart raw output (-22.7 LUFS avg) -> matches -16.5 LUFS / -1.5 dBTP
EXAMPLE_FAST_AF = f"{TRIM_FILTER},volume=6dB,alimiter=limit=-1.5dB:attack=5:release=50"
OGG_OPUS_ARGS = ["-c:a", "libopus", "-b:a", "24k", "-application", "voip", "-vbr", "on", "-ar", "24000", "-ac", "1"]

# Heteronym IPA overrides keyed by (word, primary_pos, accent).
# Strict A2 rule: stress markers (ˈ / ˌ) MUST be placed immediately before the stressed vowel!
HETERONYM_IPA_OVERRIDES: dict[tuple[str, str, str], str] = {
    ("record", "n", "us"): "ɹˈɛkɚd",
    ("record", "v", "us"): "ɹɪkˈɔɹd",
    ("lead", "v", "us"): "liːd",
    ("lead", "n", "us"): "lɛd",
    ("read", "v", "us"): "ɹiːd",
    ("tear", "n", "us"): "tɪɹ",
    ("tear", "v", "us"): "tɛɹ",
    ("desert", "n", "us"): "dˈɛzɚt",
    ("desert", "v", "us"): "dɪzˈɜːɹt",
    ("bow", "n", "us"): "boʊ",
    ("bow", "v", "us"): "baʊ",
    ("wind", "n", "us"): "wɪnd",
    ("wind", "v", "us"): "waɪnd",
    ("present", "n", "us"): "pɹˈɛzənt",
    ("present", "adj", "us"): "pɹˈɛzənt",
    ("present", "v", "us"): "pɹɪzˈɛnt",
    ("subject", "n", "us"): "sˈʌbdʒɛkt",
    ("subject", "v", "us"): "səbdʒˈɛkt",
    ("object", "n", "us"): "ˈɑbdʒɛkt",
    ("object", "v", "us"): "əbdʒˈɛkt",
    ("project", "n", "us"): "pɹˈɑdʒɛkt",
    ("project", "v", "us"): "pɹədʒˈɛkt",
    ("produce", "v", "us"): "pɹədˈuːs",
    ("produce", "n", "us"): "pɹˈoʊduːs",
    ("conduct", "n", "us"): "kˈɑndʌkt",
    ("conduct", "v", "us"): "kəndˈʌkt",
    ("contract", "n", "us"): "kˈɑntɹækt",
    ("contract", "v", "us"): "kəntɹˈækt",
    ("conflict", "n", "us"): "kˈɑnflɪkt",
    ("conflict", "v", "us"): "kənflˈɪkt",
    ("permit", "v", "us"): "pɚmˈɪt",
    ("permit", "n", "us"): "pˈɜːɹmɪt",
    ("protest", "n", "us"): "pɹˈoʊtɛst",
    ("protest", "v", "us"): "pɹətˈɛst",
    ("suspect", "v", "us"): "səspˈɛkt",
    ("suspect", "n", "us"): "sˈʌspɛkt",
    ("content", "n", "us"): "kˈɑntɛnt",
    ("content", "adj", "us"): "kəntˈɛnt",
    ("live", "v", "us"): "lɪv",
    ("live", "adj", "us"): "laɪv",
    ("close", "v", "us"): "kloʊz",
    ("close", "adj", "us"): "kloʊs",
    ("minute", "n", "us"): "mˈɪnɪt",
    ("minute", "adj", "us"): "maɪnˈuːt",
    ("resume", "v", "us"): "ɹɪzˈuːm",
    ("attribute", "v", "us"): "ətɹˈɪbjuːt",
    ("attribute", "n", "us"): "ˈætɹɪbjuːt",
    ("delegate", "n", "us"): "dˈɛlɪɡət",
    ("delegate", "v", "us"): "dˈɛlɪɡeɪt",
    ("advocate", "v", "us"): "ˈædvəkeɪt",
    ("advocate", "n", "us"): "ˈædvəkət",
    ("separate", "adj", "us"): "sˈɛpɚət",
    ("separate", "v", "us"): "sˈɛpəɹeɪt",
    ("estimate", "v", "us"): "ˈɛstɪmeɪt",
    ("estimate", "n", "us"): "ˈɛstɪmət",
}


def setup_cuda_dlls() -> None:
    if os.name != "nt":
        return
    prepend = []
    for d in CUDA_BIN_DIRS:
        if os.path.isdir(d):
            os.add_dll_directory(d)
            prepend.append(d)
    if prepend:
        os.environ["PATH"] = ";".join(prepend) + ";" + os.environ.get("PATH", "")


def resolve_ffmpeg(explicit: pathlib.Path | None) -> str:
    if explicit and explicit.exists():
        return str(explicit)
    if DEFAULT_FFMPEG.exists():
        return str(DEFAULT_FFMPEG)
    found = shutil.which("ffmpeg")
    if found:
        return found
    raise FileNotFoundError("ffmpeg not found; specify --ffmpeg")


def fnv1a32(text: str) -> int:
    h = 0x811C9DC5
    for b in text.encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


@dataclass(frozen=True)
class SynthJob:
    job_key: str
    target_type: str  # "word" | "example"
    target_id: int
    accent: str       # "us" | "uk"
    voice: str        # "af_heart" | "bf_emma"
    lang: str         # "en-us" | "en-gb"
    text: str
    phonemes: str
    wav_path: str
    ogg_path: str


def _gpu_synth_worker(args: tuple[list[SynthJob], str, str, bool]) -> dict[str, Any]:
    jobs, model_path, voices_path, force_cpu = args
    setup_cuda_dlls()
    import numpy as np
    import onnxruntime as ort
    import soundfile as sf
    from kokoro_onnx import Kokoro

    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    so.log_severity_level = 3

    if force_cpu:
        so.intra_op_num_threads = 4
        providers: list[Any] = ["CPUExecutionProvider"]
    else:
        providers = [
            (
                "CUDAExecutionProvider",
                {
                    "cudnn_conv_algo_search": "HEURISTIC",
                    "cudnn_conv1d_pad_to_nc1d": "1",
                    "use_tf32": "1",
                },
            ),
            "CPUExecutionProvider",
        ]

    t_load = time.perf_counter()
    sess = ort.InferenceSession(model_path, sess_options=so, providers=providers)
    active = sess.get_providers()
    if not force_cpu:
        assert "CUDAExecutionProvider" in active, f"Expected CUDAExecutionProvider, got {active}"
    kokoro = Kokoro.from_session(sess, voices_path)
    # Warmup
    kokoro.create("həlˈoʊ", voice="af_heart", speed=1.0, lang="en-us", is_phonemes=True)
    load_s = time.perf_counter() - t_load

    t0 = time.perf_counter()
    synth_ok = 0
    audio_s = 0.0
    for job in jobs:
        samples, sr = kokoro.create(
            job.phonemes,
            voice=job.voice,
            speed=1.0,
            lang=job.lang,
            is_phonemes=True,
        )
        arr = np.asarray(samples, dtype=np.float32)
        if not np.all(np.isfinite(arr)) or len(arr) == 0:
            raise RuntimeError(f"Invalid audio samples generated for {job.job_key}")
        tmp_wav = f"{job.wav_path}.tmp"
        sf.write(tmp_wav, arr, sr, subtype="FLOAT", format="WAV")
        os.replace(tmp_wav, job.wav_path)
        audio_s += len(arr) / sr
        synth_ok += 1

    return {
        "providers": active,
        "load_s": round(load_s, 2),
        "synth_s": round(time.perf_counter() - t0, 2),
        "count": synth_ok,
        "audio_s": round(audio_s, 2),
    }


def _is_valid_cached_wav(path: pathlib.Path) -> bool:
    try:
        sz = path.stat().st_size
        if sz < 1024:
            return False
        with open(path, "rb") as f:
            hdr = f.read(12)
        if len(hdr) < 12 or hdr[:4] != b"RIFF" or hdr[8:12] != b"WAVE":
            return False
        riff_sz = struct.unpack("<I", hdr[4:8])[0]
        return riff_sz + 8 == sz
    except OSError:
        return False


def _is_valid_cached_ogg(path: pathlib.Path) -> bool:
    try:
        if path.stat().st_size < 180:
            return False
        with open(path, "rb") as f:
            return f.read(4) == b"OggS"
    except OSError:
        return False


def _encode_single_ogg(args: tuple[SynthJob, str]) -> tuple[str, int]:
    job, ffmpeg_bin = args
    wav = pathlib.Path(job.wav_path)
    ogg = pathlib.Path(job.ogg_path)
    tmp_ogg = ogg.with_suffix(".ogg.tmp")
    ogg.parent.mkdir(parents=True, exist_ok=True)

    def run_ff(cmd: list[str]) -> subprocess.CompletedProcess[str]:
        return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")

    if job.target_type == "word":
        res = run_ff([ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error", "-i", str(wav), "-af", WORD_AF, *OGG_OPUS_ARGS, "-f", "ogg", str(tmp_ogg)])
        if res.returncode != 0 or not _is_valid_cached_ogg(tmp_ogg):
            # Fallback without silence trim if ultra-short clip trimmed too tightly
            res2 = run_ff([
                ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error", "-i", str(wav),
                "-af", "volume=5dB,alimiter=limit=-1.5dB:attack=5:release=50", *OGG_OPUS_ARGS, "-f", "ogg", str(tmp_ogg),
            ])
            if res2.returncode != 0 or not _is_valid_cached_ogg(tmp_ogg):
                raise RuntimeError(f"ffmpeg word encode failed ({job.job_key}): {res2.stderr}")
    else:
        # 2-pass loudnorm (-16 LUFS, TP -1.5) for examples
        p1 = run_ff([
            ffmpeg_bin, "-hide_banner", "-nostats", "-i", str(wav),
            "-af", f"{TRIM_FILTER},loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json",
            "-f", "null", "-",
        ])
        m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", p1.stderr, re.DOTALL)
        af = f"{TRIM_FILTER},loudnorm=I=-16:TP=-1.5:LRA=11"
        if m:
            try:
                j = json.loads(m.group(0))
                mi = float(j["input_i"])
                mtp = float(j["input_tp"])
                mlra = float(j["input_lra"])
                mth = float(j["input_thresh"])
                moff = float(j.get("target_offset", 0.0))
                if -70.0 < mi < 0.0 and -70.0 < mtp < 12.0:
                    af = (
                        f"{TRIM_FILTER},loudnorm=I=-16:TP=-1.5:LRA=11:"
                        f"measured_I={mi:.2f}:measured_TP={mtp:.2f}:"
                        f"measured_LRA={mlra:.2f}:measured_thresh={mth:.2f}:"
                        f"offset={moff:.2f}:linear=true"
                    )
            except Exception:
                pass
        res = run_ff([ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error", "-i", str(wav), "-af", af, *OGG_OPUS_ARGS, "-f", "ogg", str(tmp_ogg)])
        if res.returncode != 0 or not _is_valid_cached_ogg(tmp_ogg):
            res2 = run_ff([
                ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error", "-i", str(wav),
                "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", *OGG_OPUS_ARGS, "-f", "ogg", str(tmp_ogg),
            ])
            if res2.returncode != 0 or not _is_valid_cached_ogg(tmp_ogg):
                raise RuntimeError(f"ffmpeg example encode failed ({job.job_key}): {res2.stderr}")

    os.replace(tmp_ogg, ogg)
    return job.job_key, ogg.stat().st_size


def _encode_batch_ogg(args: tuple[list[SynthJob], str]) -> int:
    """Encodes up to ~50 clips inside a single ffmpeg invocation to avoid Windows CreateProcess overhead.
    Uses calibrated single-pass trim+gain+limiter (~-16.5 LUFS, -1.5 dBTP) and falls back per-clip on any edge failure.
    """
    batch, ffmpeg_bin = args
    if not batch:
        return 0
    cmd = [ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error"]
    tmp_paths: list[tuple[SynthJob, pathlib.Path, pathlib.Path]] = []
    for job in batch:
        ogg = pathlib.Path(job.ogg_path)
        ogg.parent.mkdir(parents=True, exist_ok=True)
        tmp_ogg = ogg.with_suffix(".ogg.tmp")
        cmd.extend(["-i", job.wav_path])
        tmp_paths.append((job, tmp_ogg, ogg))

    for idx, (job, tmp_ogg, _ogg) in enumerate(tmp_paths):
        af = WORD_AF if job.target_type == "word" else EXAMPLE_FAST_AF
        cmd.extend(["-map", f"{idx}:a", "-af", af, *OGG_OPUS_ARGS, "-f", "ogg", str(tmp_ogg)])

    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    ok_count = 0
    for job, tmp_ogg, ogg in tmp_paths:
        if res.returncode == 0 and _is_valid_cached_ogg(tmp_ogg):
            os.replace(tmp_ogg, ogg)
            ok_count += 1
        else:
            tmp_ogg.unlink(missing_ok=True)
            _encode_single_ogg((job, ffmpeg_bin))
            ok_count += 1
    return ok_count


def encode_mpack_header(
    pack_id: str,
    entry_count: int,
    payload_size: int,
    index_crc32: int,
    flags: int = MPACK_FLAG_OGG_OPUS | MPACK_FLAG_FOOTER_INDEX,
) -> bytes:
    if not PACK_ID_RE.match(pack_id):
        raise ValueError(f"Invalid pack_id: {pack_id!r}")
    pack_id_bytes = pack_id.encode("ascii").ljust(16, b"\x00")
    hdr_zero_crc = struct.pack(
        "<4sHHIIQQ16sII8s",
        MPACK_MAGIC,
        MPACK_VERSION,
        flags,
        MPACK_HEADER_SIZE,
        entry_count,
        MPACK_HEADER_SIZE,
        payload_size,
        pack_id_bytes,
        0,
        index_crc32 & 0xFFFFFFFF,
        b"\x00" * 8,
    )
    assert len(hdr_zero_crc) == MPACK_HEADER_SIZE
    header_crc = zlib.crc32(hdr_zero_crc) & 0xFFFFFFFF
    return hdr_zero_crc[:48] + struct.pack("<I", header_crc) + hdr_zero_crc[52:]


def verify_mpack_file(mpack_path: pathlib.Path, expected_pack_id: str) -> dict[str, Any]:
    raw = mpack_path.read_bytes()
    if len(raw) < MPACK_HEADER_SIZE:
        raise AssertionError("mpack truncated (<64B)")
    magic, version, flags, hdr_size, entry_count, payload_off, payload_sz, pack_raw, stored_hcrc, stored_icrc, _ = struct.unpack(
        "<4sHHIIQQ16sII8s", raw[:MPACK_HEADER_SIZE]
    )
    assert magic == MPACK_MAGIC, f"Bad magic: {magic!r}"
    assert version == MPACK_VERSION, f"Bad version: {version}"
    assert (flags & MPACK_FLAG_OGG_OPUS) != 0, "Missing Ogg Opus flag bit0"
    assert hdr_size == MPACK_HEADER_SIZE, f"Bad header_size: {hdr_size}"
    pack_id = pack_raw.rstrip(b"\x00").decode("ascii")
    assert pack_id == expected_pack_id, f"pack_id mismatch: {pack_id!r} != {expected_pack_id!r}"

    crc_buf = raw[:48] + b"\x00\x00\x00\x00" + raw[52:64]
    assert (zlib.crc32(crc_buf) & 0xFFFFFFFF) == stored_hcrc, "Header CRC32 mismatch"

    payload_end = payload_off + payload_sz
    assert payload_off == 64 and payload_end <= len(raw), "Invalid payload bounds"

    ogg_ok = 0
    if (flags & MPACK_FLAG_FOOTER_INDEX) != 0:
        footer_bytes = raw[payload_end:]
        assert len(footer_bytes) == entry_count * 20, "Footer size mismatch"
        assert (zlib.crc32(footer_bytes) & 0xFFFFFFFF) == stored_icrc, "Footer index CRC32 mismatch"
        for i in range(entry_count):
            off, length, ecrc, _thash = struct.unpack_from("<QIII", footer_bytes, i * 20)
            assert length > 0 and off >= payload_off and off <= payload_end and length <= payload_end - off
            clip = raw[off:off + length]
            assert (zlib.crc32(clip) & 0xFFFFFFFF) == ecrc, f"Entry #{i} CRC mismatch"
            assert clip[:4] == b"OggS", f"Entry #{i} does not begin with OggS magic"
            ogg_ok += 1

    return {
        "pack_id": pack_id,
        "file_bytes": len(raw),
        "file_mb": round(len(raw) / (1024 * 1024), 2),
        "entry_count": entry_count,
        "payload_size": payload_sz,
        "verified_ogg_entries": ogg_ok,
        "header_crc32_hex": f"0x{stored_hcrc:08x}",
        "index_crc32_hex": f"0x{stored_icrc:08x}",
    }


def select_target_words(conn: sqlite3.Connection, limit: int) -> list[sqlite3.Row]:
    """Selects words for audio packing; prioritizes enriched / high-frequency core words when limit > 0."""
    sql = """
    SELECT w.id, w.word, w.primary_pos, w.frq_rank,
           CASE WHEN EXISTS (SELECT 1 FROM word_examples ex WHERE ex.word_id = w.id AND ex.source = 'agent') THEN 0 ELSE 1 END AS enrich_prio
    FROM words w
    ORDER BY
      enrich_prio ASC,
      CASE WHEN w.frq_rank > 0 THEN w.frq_rank ELSE 999999 END ASC,
      w.id ASC
    """
    if limit > 0:
        sql += f" LIMIT {int(limit)}"
    return conn.execute(sql).fetchall()


def select_word_examples(
    conn: sqlite3.Connection,
    word_ids: list[int],
    examples_per_word: int,
) -> dict[int, list[sqlite3.Row]]:
    """Fetches examples per word ordered by is_primary DESC, register_score DESC, id ASC.
    When `examples_per_word <= 0`, returns ALL examples for every selected word.
    """
    if not word_ids:
        return {}
    by_word: dict[int, list[sqlite3.Row]] = {wid: [] for wid in word_ids}
    # Chunk to stay well under SQLite variable limits
    chunk_size = 900
    for i in range(0, len(word_ids), chunk_size):
        chunk = word_ids[i:i + chunk_size]
        placeholders = ",".join("?" for _ in chunk)
        rows = conn.execute(
            f"""
            SELECT id, word_id, en_text
            FROM word_examples
            WHERE word_id IN ({placeholders})
            ORDER BY word_id ASC, is_primary DESC, register_score DESC, id ASC
            """,
            chunk,
        ).fetchall()
        for r in rows:
            wid = int(r["word_id"])
            lst = by_word.get(wid)
            if lst is not None and (examples_per_word <= 0 or len(lst) < examples_per_word):
                lst.append(r)
    return by_word


def build_mpack(
    db_path: pathlib.Path,
    out_dir: pathlib.Path,
    work_dir: pathlib.Path,
    pack_id: str,
    model_path: pathlib.Path,
    voices_path: pathlib.Path,
    ffmpeg_bin: str,
    limit: int,
    gpu_workers: int,
    ffmpeg_workers: int,
    force_cpu: bool,
    include_examples: bool,
    examples_per_word: int = 0,
    two_pass_loudnorm: bool = False,
    ffmpeg_batch_size: int = 50,
) -> dict[str, Any]:
    if not PACK_ID_RE.match(pack_id):
        raise ValueError(f"pack_id {pack_id!r} violates ^[a-z0-9][a-z0-9_-]{{0,15}}$")

    t_total = time.perf_counter()
    out_dir.mkdir(parents=True, exist_ok=True)
    pack_work = work_dir / pack_id
    wav_dir = pack_work / "wav"
    ogg_dir = pack_work / "ogg"
    wav_dir.mkdir(parents=True, exist_ok=True)
    ogg_dir.mkdir(parents=True, exist_ok=True)

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    rows = select_target_words(conn, limit)
    word_ids = [int(r["id"]) for r in rows]
    examples_map = select_word_examples(conn, word_ids, examples_per_word) if include_examples else {}
    total_ex_selected = sum(len(v) for v in examples_map.values())
    print(f"[1/5] Selected {len(rows)} words and {total_ex_selected} examples from {db_path} for pack '{pack_id}'")

    # Step 2: Assemble job list & inspect cached OGG/WAV before running G2P
    jobs: list[SynthJob] = []
    pos_by_word_id: dict[int, str] = {}
    for r in rows:
        wid = int(r["id"])
        word = str(r["word"]).strip()
        pos_by_word_id[wid] = str(r["primary_pos"] or "n")

        for accent, voice, lang in (("us", "af_heart", "en-us"), ("uk", "bf_emma", "en-gb")):
            key = f"word_{wid}_{accent}"
            jobs.append(SynthJob(
                job_key=key,
                target_type="word",
                target_id=wid,
                accent=accent,
                voice=voice,
                lang=lang,
                text=word,
                phonemes="",
                wav_path=str(wav_dir / f"{key}.wav"),
                ogg_path=str(ogg_dir / f"{key}.ogg"),
            ))

        if include_examples:
            for ex_row in examples_map.get(wid, ()):
                ex_id = int(ex_row["id"])
                ex_en = str(ex_row["en_text"]).strip()
                if not ex_en:
                    continue
                key = f"example_{ex_id}_us"
                jobs.append(SynthJob(
                    job_key=key,
                    target_type="example",
                    target_id=ex_id,
                    accent="us",
                    voice="af_heart",
                    lang="en-us",
                    text=ex_en,
                    phonemes="",
                    wav_path=str(wav_dir / f"{key}.wav"),
                    ogg_path=str(ogg_dir / f"{key}.ogg"),
                ))

    def _needs_ogg(j: SynthJob) -> bool:
        return not _is_valid_cached_ogg(pathlib.Path(j.ogg_path))

    with ThreadPoolExecutor(max_workers=min(16, max(4, ffmpeg_workers))) as check_pool:
        ogg_missing_flags = list(check_pool.map(_needs_ogg, jobs))
        pending_enc = [j for j, missing in zip(jobs, ogg_missing_flags) if missing]

        def _needs_wav(j: SynthJob) -> bool:
            return not _is_valid_cached_wav(pathlib.Path(j.wav_path))

        wav_missing_flags = list(check_pool.map(_needs_wav, pending_enc)) if pending_enc else []
        pending_synth_raw = [j for j, missing in zip(pending_enc, wav_missing_flags) if missing]

    # Only run offline espeak-ng G2P for clips that actually need TTS synthesis
    pending_synth: list[SynthJob] = []
    if pending_synth_raw:
        print(f"[2/5] Precomputing IPA phonemes for {len(pending_synth_raw)} clips (with heteronym pre-vowel stress overrides)...")
        t_g2p = time.perf_counter()
        from kokoro_onnx.tokenizer import Tokenizer
        tok = Tokenizer()
        override_hits = 0
        for j in pending_synth_raw:
            if j.target_type == "word":
                override = HETERONYM_IPA_OVERRIDES.get((j.text.lower(), pos_by_word_id.get(j.target_id, "n"), j.accent))
                if override:
                    ph = override
                    override_hits += 1
                else:
                    ph = tok.phonemize(j.text, lang=j.lang)
            else:
                ph = tok.phonemize(j.text, lang="en-us")
            pending_synth.append(SynthJob(
                job_key=j.job_key,
                target_type=j.target_type,
                target_id=j.target_id,
                accent=j.accent,
                voice=j.voice,
                lang=j.lang,
                text=j.text,
                phonemes=ph,
                wav_path=j.wav_path,
                ogg_path=j.ogg_path,
            ))
        print(f"      Prepared {len(pending_synth)} synth jobs in {time.perf_counter() - t_g2p:.2f}s (heteronym overrides: {override_hits})")
    else:
        print(f"[2/5] All {len(jobs)} jobs already cached (pending encode: {len(pending_enc)}); skipping G2P.")

    # Step 3: Kokoro-82M GPU synthesis
    effective_workers = min(gpu_workers, max(1, len(pending_synth) // 120)) if pending_synth else 0
    synth_reports: list[dict[str, Any]] = []
    if pending_synth:
        print(f"[3/5] Running Kokoro-82M synthesis on {len(pending_synth)} clips ({'CPU' if force_cpu else f'RTX 5060 Ti GPU x{effective_workers}'})...")
        t_syn = time.perf_counter()
        if effective_workers <= 1:
            synth_reports.append(_gpu_synth_worker((pending_synth, str(model_path), str(voices_path), force_cpu)))
        else:
            chunks = [pending_synth[i::effective_workers] for i in range(effective_workers)]
            with ProcessPoolExecutor(max_workers=effective_workers) as pool:
                synth_reports = list(pool.map(_gpu_synth_worker, [(c, str(model_path), str(voices_path), force_cpu) for c in chunks]))
        print(f"      Synthesis done in {time.perf_counter() - t_syn:.2f}s: {synth_reports}")
    else:
        print("[3/5] All WAV/OGG clips already cached in work_dir; skipping synthesis.")

    # Step 4: Parallel ffmpeg post-processing -> 24kbps VBR voip .ogg
    if pending_enc:
        t_enc = time.perf_counter()
        if two_pass_loudnorm or ffmpeg_batch_size <= 1:
            print(f"[4/5] Encoding {len(pending_enc)} clips via ffmpeg 2-pass loudnorm (24kbps voip .ogg, {ffmpeg_workers} workers)...")
            with ThreadPoolExecutor(max_workers=ffmpeg_workers) as pool:
                list(pool.map(_encode_single_ogg, [(j, ffmpeg_bin) for j in pending_enc]))
        else:
            batches = [
                pending_enc[i:i + ffmpeg_batch_size]
                for i in range(0, len(pending_enc), ffmpeg_batch_size)
            ]
            print(f"[4/5] Encoding {len(pending_enc)} clips via batched ffmpeg ({len(batches)} batches x {ffmpeg_batch_size}, {ffmpeg_workers} workers)...")
            with ThreadPoolExecutor(max_workers=ffmpeg_workers) as pool:
                list(pool.map(_encode_batch_ogg, [(b, ffmpeg_bin) for b in batches]))
        print(f"      ffmpeg encoding done in {time.perf_counter() - t_enc:.2f}s")
    else:
        print("[4/5] All Ogg Opus clips already cached; skipping encode.")

    # Step 5: Pack into 64B LE MPK1 .mpack + 20B footer table + update words.db audio_entries
    print("[5/5] Packing .mpack v1 container, updating words.db audio_entries & verifying CRC32...")
    mpack_path = out_dir / f"{pack_id}.mpack"
    tmp_mpack = out_dir / f"{pack_id}.mpack.tmp"

    offset = MPACK_HEADER_SIZE
    footer_buf = bytearray()
    db_rows: list[tuple[str, int, str, str, int, int]] = []
    clips_data: list[bytes] = []

    for job in jobs:
        clip = pathlib.Path(job.ogg_path).read_bytes()
        length = len(clip)
        assert clip[:4] == b"OggS", f"Non-OggS output for {job.job_key}"
        clip_crc = zlib.crc32(clip) & 0xFFFFFFFF
        thash = fnv1a32(f"{job.target_type}:{job.target_id}:{job.accent}")
        footer_buf.extend(struct.pack("<QIII", offset, length, clip_crc, thash))
        db_rows.append((job.target_type, job.target_id, job.accent, pack_id, offset, length))
        clips_data.append(clip)
        offset += length

    payload_size = offset - MPACK_HEADER_SIZE
    index_crc = zlib.crc32(footer_buf) & 0xFFFFFFFF
    header_bytes = encode_mpack_header(pack_id, len(jobs), payload_size, index_crc)

    with open(tmp_mpack, "wb") as f:
        f.write(header_bytes)
        for clip in clips_data:
            f.write(clip)
        f.write(footer_buf)

    tmp_mpack.replace(mpack_path)

    # Atomic update of words.db audio_entries for this pack_id
    cur = conn.cursor()
    cur.execute("DELETE FROM audio_entries WHERE pack_id = ?;", (pack_id,))
    cur.executemany(
        """
        INSERT OR REPLACE INTO audio_entries (target_type, target_id, accent, pack_id, offset, length)
        VALUES (?,?,?,?,?,?)
        """,
        db_rows,
    )
    cur.execute(
        "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?);",
        (f"audio_pack:{pack_id}", json.dumps({"entry_count": len(jobs), "payload_size": payload_size, "built_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})),
    )
    conn.commit()

    # Verify DB rows match pack bounds
    bad_rows = cur.execute(
        """
        SELECT COUNT(*) FROM audio_entries
        WHERE pack_id = ? AND (length <= 0 OR offset < 64 OR offset + length > ?);
        """,
        (pack_id, MPACK_HEADER_SIZE + payload_size),
    ).fetchone()[0]
    assert bad_rows == 0, f"Found {bad_rows} out-of-bounds audio_entries rows"
    conn.close()

    verify_res = verify_mpack_file(mpack_path, pack_id)
    summary = {
        "mpack_path": str(mpack_path),
        "db_path": str(db_path),
        "words_packed": len(rows),
        "examples_packed": total_ex_selected,
        "examples_per_word": examples_per_word,
        "total_clips": len(jobs),
        "elapsed_s": round(time.perf_counter() - t_total, 2),
        "synth_workers": synth_reports,
        "verification": verify_res,
    }
    (out_dir / f"{pack_id}.report.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    return summary


def main() -> int:
    ap = argparse.ArgumentParser(description="Build Mora .mpack v1 audio bundle via RTX 5060 Ti Kokoro-82M + ffmpeg.")
    ap.add_argument("--db", type=pathlib.Path, default=DEFAULT_DB)
    ap.add_argument("--out-dir", type=pathlib.Path, default=DEFAULT_OUT_DIR)
    ap.add_argument("--work-dir", type=pathlib.Path, default=DEFAULT_WORK_DIR)
    ap.add_argument("--pack-id", type=str, default="ky-cet6-proto")
    ap.add_argument("--model", type=pathlib.Path, default=DEFAULT_MODEL)
    ap.add_argument("--voices", type=pathlib.Path, default=DEFAULT_VOICES)
    ap.add_argument("--ffmpeg", type=pathlib.Path, default=None)
    ap.add_argument("--limit", type=int, default=100, help="Word count limit (0 = full words.db)")
    ap.add_argument("--examples-per-word", type=int, default=0, help="Max examples per word (0 = all examples in words.db)")
    ap.add_argument("--gpu-workers", type=int, default=3)
    ap.add_argument("--ffmpeg-workers", type=int, default=12)
    ap.add_argument("--ffmpeg-batch-size", type=int, default=50)
    ap.add_argument("--two-pass-loudnorm", action="store_true", help="Use slow 2-pass loudnorm per example instead of calibrated batched trim+gain+limiter")
    ap.add_argument("--cpu", action="store_true", help="Fallback to CPUExecutionProvider")
    ap.add_argument("--no-examples", action="store_true")
    args = ap.parse_args()

    ffmpeg_bin = resolve_ffmpeg(args.ffmpeg)
    res = build_mpack(
        db_path=args.db,
        out_dir=args.out_dir,
        work_dir=args.work_dir,
        pack_id=args.pack_id,
        model_path=args.model,
        voices_path=args.voices,
        ffmpeg_bin=ffmpeg_bin,
        limit=args.limit,
        gpu_workers=args.gpu_workers,
        ffmpeg_workers=args.ffmpeg_workers,
        force_cpu=args.cpu,
        include_examples=not args.no_examples,
        examples_per_word=args.examples_per_word,
        two_pass_loudnorm=args.two_pass_loudnorm,
        ffmpeg_batch_size=args.ffmpeg_batch_size,
    )
    print("\n=== .mpack Build & Verification Complete ===")
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
