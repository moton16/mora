import { fnv1a32 } from '../domain/hash.ts';

/**
 * Shared `.mpack` v1 binary container contract (Contract C13).
 * Identical across Python `scripts/build-dict`, Android Kotlin `MpackDataSource`,
 * and Windows Tauri Rust `localaudio.rs`.
 * Pure TypeScript with zero Node/DOM/RN dependencies.
 */

export const MPACK_MAGIC = 'MPK1';
export const MPACK_VERSION = 1;
export const MPACK_HEADER_SIZE = 64;
export const MPACK_FOOTER_ENTRY_SIZE = 20;
export const MPACK_FLAG_OGG_OPUS = 0x01;
export const MPACK_FLAG_FOOTER_INDEX = 0x02;
export const MPACK_PACK_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,15}$/;
export const MPACK_MAX_SLICE_BYTES = 16 * 1024 * 1024;

export type MpackTargetType = 'word' | 'example';
export type MpackAccent = 'us' | 'uk';

export interface MpackHeader {
  readonly version: number;
  readonly flags: number;
  readonly headerSize: number;
  readonly entryCount: number;
  readonly payloadOffset: number;
  readonly payloadSize: number;
  readonly packId: string;
  readonly headerCrc32: number;
  readonly indexCrc32: number;
}

export interface MpackFooterEntry {
  readonly offset: number;
  readonly length: number;
  readonly crc32: number;
  readonly targetHash: number;
}

export interface ParsedMpackSliceRef {
  readonly packId: string;
  readonly offset: number;
  readonly length: number;
}

export class MpackFormatError extends Error {
  readonly code:
    | 'INVALID_PACK_ID'
    | 'TRUNCATED'
    | 'BAD_MAGIC'
    | 'UNSUPPORTED_VERSION'
    | 'UNSUPPORTED_FLAGS'
    | 'INVALID_HEADER_SIZE'
    | 'HEADER_CRC_MISMATCH'
    | 'INDEX_CRC_MISMATCH'
    | 'INVALID_BOUNDS'
    | 'PACK_ID_MISMATCH'
    | 'INVALID_URI';

  constructor(code: MpackFormatError['code'], message: string) {
    super(message);
    this.name = 'MpackFormatError';
    this.code = code;
  }
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Pure TypeScript IEEE 802.3 CRC-32 matching Python `zlib.crc32`,
 * Java/Kotlin `java.util.zip.CRC32`, and Rust `crc32fast::hash`.
 */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    const idx = (crc ^ (bytes[i] ?? 0)) & 0xff;
    crc = (CRC32_TABLE[idx] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function isValidMpackPackId(packId: string): boolean {
  return MPACK_PACK_ID_REGEX.test(packId);
}

/**
 * Computes the deterministic FNV-1a 32-bit `target_hash` stored in optional
 * 20-byte `.mpack` footer entries: `FNV-1a-32("<target_type>:<target_id>:<accent>")`.
 */
export function computeMpackTargetHash(
  targetType: MpackTargetType,
  targetId: number,
  accent: MpackAccent,
): number {
  if (!Number.isInteger(targetId) || targetId < 0) {
    throw new MpackFormatError('INVALID_BOUNDS', `Invalid targetId: ${String(targetId)}`);
  }
  return fnv1a32(`${targetType}:${targetId}:${accent}`);
}

function readUint64AsSafeNumber(view: DataView, byteOffset: number, label: string): number {
  const lo = view.getUint32(byteOffset, true);
  const hi = view.getUint32(byteOffset + 4, true);
  if (hi > 0x1fffff) {
    throw new MpackFormatError('INVALID_BOUNDS', `${label} exceeds Number.MAX_SAFE_INTEGER`);
  }
  return hi * 0x100000000 + lo;
}

function writeUint64FromSafeNumber(
  view: DataView,
  byteOffset: number,
  value: number,
  label: string,
): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new MpackFormatError('INVALID_BOUNDS', `${label} must be a non-negative safe integer`);
  }
  const lo = value >>> 0;
  const hi = Math.floor(value / 0x100000000) >>> 0;
  view.setUint32(byteOffset, lo, true);
  view.setUint32(byteOffset + 4, hi, true);
}

/**
 * Encodes a valid 64-byte Little-Endian `MPK1` header with computed IEEE CRC-32.
 */
export function encodeMpackHeader(input: {
  packId: string;
  entryCount: number;
  payloadSize: number;
  payloadOffset?: number;
  flags?: number;
  indexCrc32?: number;
}): Uint8Array {
  if (!isValidMpackPackId(input.packId)) {
    throw new MpackFormatError('INVALID_PACK_ID', `Invalid pack_id: "${input.packId}"`);
  }
  const payloadOffset = input.payloadOffset ?? MPACK_HEADER_SIZE;
  const flags = input.flags ?? MPACK_FLAG_OGG_OPUS;
  const indexCrc32 = (flags & MPACK_FLAG_FOOTER_INDEX) !== 0 ? (input.indexCrc32 ?? 0) >>> 0 : 0;

  if ((flags & MPACK_FLAG_OGG_OPUS) === 0) {
    throw new MpackFormatError('UNSUPPORTED_FLAGS', 'bit0 (Ogg Opus) must be set in mpack flags');
  }
  if (
    !Number.isInteger(input.entryCount) ||
    input.entryCount < 0 ||
    input.entryCount > 0xffffffff
  ) {
    throw new MpackFormatError('INVALID_BOUNDS', `Invalid entryCount: ${String(input.entryCount)}`);
  }
  if (payloadOffset < MPACK_HEADER_SIZE) {
    throw new MpackFormatError('INVALID_BOUNDS', `payloadOffset must be >= ${MPACK_HEADER_SIZE}`);
  }
  if (!Number.isSafeInteger(input.payloadSize) || input.payloadSize < 0) {
    throw new MpackFormatError(
      'INVALID_BOUNDS',
      `Invalid payloadSize: ${String(input.payloadSize)}`,
    );
  }

  const buf = new Uint8Array(MPACK_HEADER_SIZE);
  const view = new DataView(buf.buffer);

  // 0x00..0x04 magic "MPK1"
  buf[0] = 0x4d;
  buf[1] = 0x50;
  buf[2] = 0x4b;
  buf[3] = 0x31;
  // 0x04..0x06 version = 1
  view.setUint16(4, MPACK_VERSION, true);
  // 0x06..0x08 flags
  view.setUint16(6, flags & 0xffff, true);
  // 0x08..0x0C header_size = 64
  view.setUint32(8, MPACK_HEADER_SIZE, true);
  // 0x0C..0x10 entry_count
  view.setUint32(12, input.entryCount >>> 0, true);
  // 0x10..0x18 payload_offset (u64 LE)
  writeUint64FromSafeNumber(view, 16, payloadOffset, 'payloadOffset');
  // 0x18..0x20 payload_size (u64 LE)
  writeUint64FromSafeNumber(view, 24, input.payloadSize, 'payloadSize');
  // 0x20..0x30 pack_id (16B ASCII NUL-padded)
  for (let i = 0; i < input.packId.length; i++) {
    buf[32 + i] = input.packId.charCodeAt(i);
  }
  // 0x30..0x34 header_crc32 left as 0 during CRC calculation
  // 0x34..0x38 index_crc32
  view.setUint32(52, indexCrc32, true);
  // 0x38..0x40 reserved = 0

  const headerCrc = crc32(buf);
  view.setUint32(48, headerCrc, true);
  return buf;
}

/**
 * Parses and validates a 64-byte Little-Endian `MPK1` header.
 * Optionally checks file byte length bounds and expected `pack_id`.
 */
export function parseMpackHeader(
  bytes: Uint8Array,
  options?: { expectedPackId?: string; totalFileBytes?: number },
): MpackHeader {
  if (bytes.byteLength < MPACK_HEADER_SIZE) {
    throw new MpackFormatError('TRUNCATED', `mpack header truncated (${bytes.byteLength} < 64B)`);
  }

  const hdr = bytes.subarray(0, MPACK_HEADER_SIZE);
  const view = new DataView(hdr.buffer, hdr.byteOffset, MPACK_HEADER_SIZE);

  const magic = String.fromCharCode(hdr[0] ?? 0, hdr[1] ?? 0, hdr[2] ?? 0, hdr[3] ?? 0);
  if (magic !== MPACK_MAGIC) {
    throw new MpackFormatError('BAD_MAGIC', `Invalid mpack magic: "${magic}"`);
  }

  const version = view.getUint16(4, true);
  if (version !== MPACK_VERSION) {
    throw new MpackFormatError('UNSUPPORTED_VERSION', `Unsupported mpack version: ${version}`);
  }

  const flags = view.getUint16(6, true);
  if ((flags & MPACK_FLAG_OGG_OPUS) === 0) {
    throw new MpackFormatError('UNSUPPORTED_FLAGS', `Expected Ogg Opus flag bit0=1, got ${flags}`);
  }

  const headerSize = view.getUint32(8, true);
  if (headerSize !== MPACK_HEADER_SIZE) {
    throw new MpackFormatError('INVALID_HEADER_SIZE', `Unexpected header_size: ${headerSize}`);
  }

  const entryCount = view.getUint32(12, true);
  const payloadOffset = readUint64AsSafeNumber(view, 16, 'payloadOffset');
  const payloadSize = readUint64AsSafeNumber(view, 24, 'payloadSize');

  // Extract 16-byte ASCII NUL-padded pack_id
  let packIdEnd = 16;
  for (let i = 0; i < 16; i++) {
    if (hdr[32 + i] === 0) {
      packIdEnd = i;
      break;
    }
  }
  for (let i = packIdEnd; i < 16; i++) {
    if (hdr[32 + i] !== 0) {
      throw new MpackFormatError('INVALID_PACK_ID', 'Non-NUL byte after NUL terminator in pack_id');
    }
  }
  let packId = '';
  for (let i = 0; i < packIdEnd; i++) {
    packId += String.fromCharCode(hdr[32 + i] ?? 0);
  }
  if (!isValidMpackPackId(packId)) {
    throw new MpackFormatError('INVALID_PACK_ID', `Invalid embedded pack_id: "${packId}"`);
  }
  if (options?.expectedPackId !== undefined && packId !== options.expectedPackId) {
    throw new MpackFormatError(
      'PACK_ID_MISMATCH',
      `pack_id mismatch: embedded "${packId}" !== expected "${options.expectedPackId}"`,
    );
  }

  const storedHeaderCrc = view.getUint32(48, true);
  const indexCrc32 = view.getUint32(52, true);

  const crcBuf = new Uint8Array(hdr);
  crcBuf[48] = 0;
  crcBuf[49] = 0;
  crcBuf[50] = 0;
  crcBuf[51] = 0;
  const computedCrc = crc32(crcBuf);
  if (computedCrc !== storedHeaderCrc) {
    throw new MpackFormatError(
      'HEADER_CRC_MISMATCH',
      `mpack header CRC32 mismatch: expected 0x${storedHeaderCrc.toString(16)}, got 0x${computedCrc.toString(16)}`,
    );
  }

  if (payloadOffset < MPACK_HEADER_SIZE) {
    throw new MpackFormatError('INVALID_BOUNDS', `payloadOffset (${payloadOffset}) < 64`);
  }
  if (payloadSize > Number.MAX_SAFE_INTEGER - payloadOffset) {
    throw new MpackFormatError(
      'INVALID_BOUNDS',
      'payloadOffset + payloadSize overflows safe integer',
    );
  }
  const payloadEnd = payloadOffset + payloadSize;
  const totalFileBytes = options?.totalFileBytes;
  if (totalFileBytes !== undefined) {
    if (payloadEnd > totalFileBytes) {
      throw new MpackFormatError(
        'INVALID_BOUNDS',
        `payloadEnd (${payloadEnd}) exceeds file length (${totalFileBytes})`,
      );
    }
    if ((flags & MPACK_FLAG_FOOTER_INDEX) !== 0) {
      const footerLen = entryCount * MPACK_FOOTER_ENTRY_SIZE;
      if (footerLen > totalFileBytes - payloadEnd) {
        throw new MpackFormatError(
          'TRUNCATED',
          `footer index truncated: need ${footerLen}B after payloadEnd`,
        );
      }
    }
  }

  return {
    version,
    flags,
    headerSize,
    entryCount,
    payloadOffset,
    payloadSize,
    packId,
    headerCrc32: storedHeaderCrc,
    indexCrc32,
  };
}

/**
 * Overflow-safe slice bounds assertion matching Kotlin `MpackDataSource` and Rust `localaudio.rs`.
 */
export function assertValidMpackSlice(header: MpackHeader, offset: number, length: number): void {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)) {
    throw new MpackFormatError('INVALID_BOUNDS', 'offset and length must be safe integers');
  }
  const payloadEnd = header.payloadOffset + header.payloadSize;
  if (
    length <= 0 ||
    length > MPACK_MAX_SLICE_BYTES ||
    offset < header.payloadOffset ||
    offset > payloadEnd ||
    length > payloadEnd - offset
  ) {
    throw new MpackFormatError(
      'INVALID_BOUNDS',
      `mpack slice [${offset}, +${length}) outside [${header.payloadOffset}, ${payloadEnd})`,
    );
  }
}

export function encodeMpackFooter(entries: readonly MpackFooterEntry[]): {
  bytes: Uint8Array;
  indexCrc32: number;
} {
  const bytes = new Uint8Array(entries.length * MPACK_FOOTER_ENTRY_SIZE);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const base = i * MPACK_FOOTER_ENTRY_SIZE;
    writeUint64FromSafeNumber(view, base, entry.offset, 'entry.offset');
    view.setUint32(base + 8, entry.length >>> 0, true);
    view.setUint32(base + 12, entry.crc32 >>> 0, true);
    view.setUint32(base + 16, entry.targetHash >>> 0, true);
  }
  return { bytes, indexCrc32: crc32(bytes) };
}

/**
 * Verifies the optional 20B-per-entry footer index against `header.indexCrc32`
 * and parses all entries.
 */
export function parseMpackFooter(header: MpackHeader, footerBytes: Uint8Array): MpackFooterEntry[] {
  if ((header.flags & MPACK_FLAG_FOOTER_INDEX) === 0) {
    return [];
  }
  const expectedBytes = header.entryCount * MPACK_FOOTER_ENTRY_SIZE;
  if (footerBytes.byteLength < expectedBytes) {
    throw new MpackFormatError(
      'TRUNCATED',
      `footer buffer too small (${footerBytes.byteLength} < ${expectedBytes})`,
    );
  }
  const exact = footerBytes.subarray(0, expectedBytes);
  const actualCrc = crc32(exact);
  if (actualCrc !== header.indexCrc32) {
    throw new MpackFormatError(
      'INDEX_CRC_MISMATCH',
      `footer index CRC32 mismatch: expected 0x${header.indexCrc32.toString(16)}, got 0x${actualCrc.toString(16)}`,
    );
  }

  const view = new DataView(exact.buffer, exact.byteOffset, expectedBytes);
  const out: MpackFooterEntry[] = [];
  for (let i = 0; i < header.entryCount; i++) {
    const base = i * MPACK_FOOTER_ENTRY_SIZE;
    const offset = readUint64AsSafeNumber(view, base, 'footer.offset');
    const length = view.getUint32(base + 8, true);
    const entryCrc = view.getUint32(base + 12, true);
    const targetHash = view.getUint32(base + 16, true);
    assertValidMpackSlice(header, offset, length);
    out.push({ offset, length, crc32: entryCrc, targetHash });
  }
  return out;
}

/**
 * Verifies a full in-memory `.mpack` file buffer (Header CRC + Footer CRC + every entry CRC).
 * Intended for test suites, build verification, and pack import validation.
 */
export function verifyMpackBuffer(
  fileBytes: Uint8Array,
  expectedPackId?: string,
): {
  header: MpackHeader;
  entries: MpackFooterEntry[];
} {
  const header = parseMpackHeader(fileBytes, {
    expectedPackId,
    totalFileBytes: fileBytes.byteLength,
  });
  if ((header.flags & MPACK_FLAG_FOOTER_INDEX) === 0) {
    return { header, entries: [] };
  }
  const payloadEnd = header.payloadOffset + header.payloadSize;
  const entries = parseMpackFooter(header, fileBytes.subarray(payloadEnd));
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const slice = fileBytes.subarray(entry.offset, entry.offset + entry.length);
    const actual = crc32(slice);
    if (actual !== entry.crc32) {
      throw new MpackFormatError(
        'INDEX_CRC_MISMATCH',
        `Entry #${i} payload CRC32 mismatch at offset ${entry.offset}`,
      );
    }
  }
  return { header, entries };
}

export function formatMpackAndroidUri(packId: string, offset: number, length: number): string {
  if (!isValidMpackPackId(packId)) {
    throw new MpackFormatError('INVALID_PACK_ID', `Invalid pack_id: "${packId}"`);
  }
  if (!Number.isSafeInteger(offset) || offset < MPACK_HEADER_SIZE) {
    throw new MpackFormatError('INVALID_BOUNDS', `Invalid offset: ${String(offset)}`);
  }
  if (!Number.isSafeInteger(length) || length <= 0 || length > MPACK_MAX_SLICE_BYTES) {
    throw new MpackFormatError('INVALID_BOUNDS', `Invalid length: ${String(length)}`);
  }
  return `mpack://${packId}/${offset}/${length}`;
}

export function parseMpackAndroidUri(uri: string): ParsedMpackSliceRef {
  if (uri.includes('?') || uri.includes('#') || uri.includes('..') || uri.includes('\\')) {
    throw new MpackFormatError('INVALID_URI', `Forbidden characters in mpack URI: ${uri}`);
  }
  const match = /^mpack:\/\/([^/]+)\/([0-9]+)\/([0-9]+)$/.exec(uri);
  if (!match) {
    throw new MpackFormatError('INVALID_URI', `Malformed mpack URI: ${uri}`);
  }
  const packId = match[1] ?? '';
  const offset = Number(match[2]);
  const length = Number(match[3]);
  if (!isValidMpackPackId(packId)) {
    throw new MpackFormatError('INVALID_PACK_ID', `Invalid pack_id in URI: ${packId}`);
  }
  if (
    !Number.isSafeInteger(offset) ||
    offset < MPACK_HEADER_SIZE ||
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    length > MPACK_MAX_SLICE_BYTES
  ) {
    throw new MpackFormatError('INVALID_BOUNDS', `Invalid slice numbers in URI: ${uri}`);
  }
  return { packId, offset, length };
}

export function formatDesktopLocalAudioMpackUrl(
  packId: string,
  offset: number,
  length: number,
  useHttps = false,
): string {
  // Validate via shared URI guard
  formatMpackAndroidUri(packId, offset, length);
  const scheme = useHttps ? 'https' : 'http';
  return `${scheme}://localaudio.localhost/mpack/${packId}/${offset}/${length}`;
}

export function parseLocalAudioMpackPath(pathname: string): ParsedMpackSliceRef {
  if (
    pathname.includes('?') ||
    pathname.includes('#') ||
    pathname.includes('..') ||
    pathname.includes('\\')
  ) {
    throw new MpackFormatError(
      'INVALID_URI',
      `Forbidden characters in localaudio path: ${pathname}`,
    );
  }
  const match = /^\/?mpack\/([^/]+)\/([0-9]+)\/([0-9]+)$/.exec(pathname);
  if (!match) {
    throw new MpackFormatError('INVALID_URI', `Malformed localaudio mpack path: ${pathname}`);
  }
  const packId = match[1] ?? '';
  const offset = Number(match[2]);
  const length = Number(match[3]);
  if (!isValidMpackPackId(packId)) {
    throw new MpackFormatError('INVALID_PACK_ID', `Invalid pack_id in path: ${packId}`);
  }
  if (
    !Number.isSafeInteger(offset) ||
    offset < MPACK_HEADER_SIZE ||
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    length > MPACK_MAX_SLICE_BYTES
  ) {
    throw new MpackFormatError('INVALID_BOUNDS', `Invalid slice numbers in path: ${pathname}`);
  }
  return { packId, offset, length };
}
