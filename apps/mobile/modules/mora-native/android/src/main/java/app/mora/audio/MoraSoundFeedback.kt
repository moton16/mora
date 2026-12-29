package app.mora.audio

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.SoundPool
import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.min
import kotlin.math.sin

/**
 * Low-latency, zero-AudioFocus UI sound synthesizer + native haptic helper for Mora Android.
 *
 * Design notes:
 * - Uses `SoundPool` with `USAGE_ASSISTANCE_SONIFICATION` / `CONTENT_TYPE_SONIFICATION` so UI
 *   clicks never interrupt word pronunciation (`ExoPlayer` / `expo-speech`) or background music.
 * - Synthesizes 5 tiny warm wood/paper PCM WAV tones into app cache once (< 40 KB total),
 *   requiring zero external audio assets and zero third-party licenses.
 * - Respects system ringer mode: silently skips speaker output when device is in silent/vibrate
 *   mode unless headphones / Bluetooth audio are routed.
 * - Haptics rely exclusively on `View.performHapticFeedback` (no `VIBRATE` permission required,
 *   respects system touch feedback toggle, tuned per-OEM motor).
 */
internal class MoraSoundFeedback(private val context: Context) {
    private val sampleRate = 44100
    private val lock = Any()
    private var soundPool: SoundPool? = null
    private val soundIds = mutableMapOf<String, Int>()
    private val loadedIds = mutableSetOf<Int>()
    private var initialized = false

    fun warmUp() {
        synchronized(lock) {
            if (initialized) return
            initialized = true
            try {
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
                val pool = SoundPool.Builder()
                    .setMaxStreams(4)
                    .setAudioAttributes(attrs)
                    .build()
                pool.setOnLoadCompleteListener { _, sampleId, status ->
                    if (status == 0) {
                        synchronized(lock) {
                            loadedIds.add(sampleId)
                        }
                    }
                }
                soundPool = pool

                val cacheDir = File(context.cacheDir, "mora_sfx_v1")
                if (!cacheDir.exists()) cacheDir.mkdirs()

                val cues = mapOf(
                    "tap" to ::synthTap,
                    "soft" to ::synthSoft,
                    "correct" to ::synthCorrect,
                    "wrong" to ::synthWrong,
                    "complete" to ::synthComplete,
                )

                for ((name, generator) in cues) {
                    val file = File(cacheDir, "$name.wav")
                    if (!file.exists() || file.length() < 64L) {
                        val pcm = generator()
                        writeWavFile(file, pcm)
                    }
                    val id = pool.load(file.absolutePath, 1)
                    if (id > 0) {
                        soundIds[name] = id
                    }
                }
            } catch (_: Throwable) {
                // Non-fatal: UI feedback must never crash study flows
            }
        }
    }

    fun playCue(cue: String) {
        if (!canPlayUiAudio()) return
        if (!initialized) {
            warmUp()
        }
        val pool: SoundPool
        val soundId: Int
        synchronized(lock) {
            pool = soundPool ?: return
            soundId = soundIds[cue] ?: return
            if (!loadedIds.contains(soundId)) return
        }
        val volume = when (cue) {
            "tap" -> 0.24f
            "soft" -> 0.30f
            "correct" -> 0.38f
            "wrong" -> 0.34f
            "complete" -> 0.36f
            else -> 0.28f
        }
        try {
            pool.play(soundId, volume, volume, 1, 0, 1.0f)
        } catch (_: Throwable) {
            // ignore playback errors
        }
    }

    fun performHaptic(view: View?, kind: String) {
        if (view == null) return
        val constant = when (kind) {
            "tap", "neutral" -> HapticFeedbackConstants.CLOCK_TICK
            "select" -> HapticFeedbackConstants.CONTEXT_CLICK
            "positive", "complete" -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    HapticFeedbackConstants.CONFIRM
                } else {
                    HapticFeedbackConstants.CONTEXT_CLICK
                }
            }
            "negative" -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    HapticFeedbackConstants.REJECT
                } else {
                    HapticFeedbackConstants.LONG_PRESS
                }
            }
            else -> HapticFeedbackConstants.CLOCK_TICK
        }
        try {
            // Only ignore view-level flag; still honors system-wide haptic settings
            view.performHapticFeedback(constant, HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING)
        } catch (_: Throwable) {
            // ignore on devices without haptics
        }
    }

    fun release() {
        synchronized(lock) {
            try {
                soundPool?.release()
            } catch (_: Throwable) {
                // ignore
            }
            soundPool = null
            soundIds.clear()
            loadedIds.clear()
            initialized = false
        }
    }

    private fun canPlayUiAudio(): Boolean {
        val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return true
        if (am.ringerMode == AudioManager.RINGER_MODE_NORMAL) return true
        // When silent/vibrate, still allow soft feedback if user is wearing headphones
        return hasExternalAudioRoute(am)
    }

    private fun hasExternalAudioRoute(am: AudioManager): Boolean {
        val outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        for (dev in outputs) {
            when (dev.type) {
                AudioDeviceInfo.TYPE_WIRED_HEADSET,
                AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
                AudioDeviceInfo.TYPE_USB_HEADSET,
                -> return true
                else -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                        dev.type == AudioDeviceInfo.TYPE_BLE_HEADSET
                    ) {
                        return true
                    }
                }
            }
        }
        return false
    }

    /** Crisp paper-tap tick (~32ms) */
    private fun synthTap(): ShortArray {
        val len = (sampleRate * 0.032).toInt()
        val out = ShortArray(len)
        var phase = 0.0
        for (i in 0 until len) {
            val t = i.toDouble() / sampleRate
            val freq = 640.0 - 200.0 * (i.toDouble() / len)
            phase += 2.0 * PI * freq / sampleRate
            val attack = min(1.0, t / 0.0025)
            val env = attack * exp(-t * 145.0)
            val sample = sin(phase) * env * 0.42
            out[i] = floatToPcm16(sample)
        }
        return out
    }

    /** Calm wooden mid-tone for neutral / hard / next (~70ms) */
    private fun synthSoft(): ShortArray {
        return synthToneSequence(
            durationSec = 0.072,
            notes = listOf(ToneSpec(startSec = 0.0, freqStart = 659.25, freqEnd = 648.0, decay = 55.0, gain = 0.44)),
        )
    }

    /** Warm two-note upward wood-chime for correct / known (~135ms) */
    private fun synthCorrect(): ShortArray {
        return synthToneSequence(
            durationSec = 0.140,
            notes = listOf(
                ToneSpec(startSec = 0.0, freqStart = 587.33, freqEnd = 587.33, decay = 42.0, gain = 0.36),
                ToneSpec(startSec = 0.044, freqStart = 880.0, freqEnd = 880.0, decay = 32.0, gain = 0.44),
            ),
        )
    }

    /** Soft low wooden thud with gentle downward inflection for wrong / again (~120ms) */
    private fun synthWrong(): ShortArray {
        return synthToneSequence(
            durationSec = 0.125,
            notes = listOf(
                ToneSpec(startSec = 0.0, freqStart = 293.66, freqEnd = 228.0, decay = 30.0, gain = 0.50),
            ),
            harmonicMix = 0.14,
        )
    }

    /** Gentle 3-note triad cadence for session completion (~290ms) */
    private fun synthComplete(): ShortArray {
        return synthToneSequence(
            durationSec = 0.295,
            notes = listOf(
                ToneSpec(startSec = 0.0, freqStart = 587.33, freqEnd = 587.33, decay = 26.0, gain = 0.30),
                ToneSpec(startSec = 0.062, freqStart = 739.99, freqEnd = 739.99, decay = 24.0, gain = 0.32),
                ToneSpec(startSec = 0.124, freqStart = 880.0, freqEnd = 880.0, decay = 18.0, gain = 0.38),
            ),
        )
    }

    private data class ToneSpec(
        val startSec: Double,
        val freqStart: Double,
        val freqEnd: Double,
        val decay: Double,
        val gain: Double,
    )

    private fun synthToneSequence(
        durationSec: Double,
        notes: List<ToneSpec>,
        harmonicMix: Double = 0.10,
    ): ShortArray {
        val total = (sampleRate * durationSec).toInt()
        val acc = DoubleArray(total)
        for (note in notes) {
            val startIdx = (note.startSec * sampleRate).toInt().coerceIn(0, total)
            val span = (total - startIdx).coerceAtLeast(1)
            var phase = 0.0
            for (i in startIdx until total) {
                val localT = (i - startIdx).toDouble() / sampleRate
                val progress = (i - startIdx).toDouble() / span
                val freq = note.freqStart + (note.freqEnd - note.freqStart) * progress
                phase += 2.0 * PI * freq / sampleRate
                val attack = min(1.0, localT / 0.004)
                val env = attack * exp(-localT * note.decay)
                val wave = sin(phase) + harmonicMix * sin(phase * 2.0) * exp(-localT * note.decay * 1.4)
                acc[i] += wave * env * note.gain
            }
        }
        val out = ShortArray(total)
        for (i in 0 until total) {
            out[i] = floatToPcm16(acc[i].coerceIn(-0.95, 0.95))
        }
        return out
    }

    private fun floatToPcm16(v: Double): Short {
        val clamped = v.coerceIn(-1.0, 1.0)
        return (clamped * 32767.0).toInt().toShort()
    }

    private fun writeWavFile(file: File, pcm: ShortArray) {
        val dataSize = pcm.size * 2
        val byteRate = sampleRate * 2
        val baos = ByteArrayOutputStream(44 + dataSize)

        fun writeAscii(s: String) {
            baos.write(s.toByteArray(Charsets.US_ASCII))
        }

        fun writeIntLE(v: Int) {
            baos.write(v and 0xFF)
            baos.write((v ushr 8) and 0xFF)
            baos.write((v ushr 16) and 0xFF)
            baos.write((v ushr 24) and 0xFF)
        }

        fun writeShortLE(v: Int) {
            baos.write(v and 0xFF)
            baos.write((v ushr 8) and 0xFF)
        }

        writeAscii("RIFF")
        writeIntLE(36 + dataSize)
        writeAscii("WAVE")
        writeAscii("fmt ")
        writeIntLE(16) // PCM chunk size
        writeShortLE(1) // PCM format
        writeShortLE(1) // mono
        writeIntLE(sampleRate)
        writeIntLE(byteRate)
        writeShortLE(2) // block align
        writeShortLE(16) // bits per sample
        writeAscii("data")
        writeIntLE(dataSize)
        for (s in pcm) {
            writeShortLE(s.toInt())
        }

        FileOutputStream(file).use { fos ->
            fos.write(baos.toByteArray())
        }
    }
}
