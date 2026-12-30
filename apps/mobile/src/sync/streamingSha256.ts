import type { File } from 'expo-file-system';
import { FileMode } from 'expo-file-system';

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

/**
 * Pure TypeScript streaming FIPS 180-4 SHA-256 hasher (Hermes-safe, constant ~1KB memory).
 * Enables verifying 250MB+ `.mpack` offline audio bundles without loading them into RAM.
 */
export class StreamingSha256 {
  private h0 = 0x6a09e667;
  private h1 = 0xbb67ae85;
  private h2 = 0x3c6ef372;
  private h3 = 0xa54ff53a;
  private h4 = 0x510e527f;
  private h5 = 0x9b05688c;
  private h6 = 0x1f83d9ab;
  private h7 = 0x5be0cd19;

  private readonly block = new Uint8Array(64);
  private readonly blockView = new DataView(this.block.buffer);
  private readonly w = new Uint32Array(64);
  private blockOffset = 0;
  private totalBytes = 0;

  update(chunk: Uint8Array): void {
    let pos = 0;
    const len = chunk.byteLength;
    this.totalBytes += len;

    while (pos < len) {
      const space = 64 - this.blockOffset;
      const take = Math.min(space, len - pos);
      this.block.set(chunk.subarray(pos, pos + take), this.blockOffset);
      this.blockOffset += take;
      pos += take;

      if (this.blockOffset === 64) {
        this.compressBlock();
        this.blockOffset = 0;
      }
    }
  }

  digestHex(): string {
    const bitLen = this.totalBytes * 8;
    this.block[this.blockOffset++] = 0x80;

    if (this.blockOffset > 56) {
      this.block.fill(0, this.blockOffset, 64);
      this.compressBlock();
      this.blockOffset = 0;
    }

    this.block.fill(0, this.blockOffset, 56);
    const hiBits = Math.floor(bitLen / 0x100000000);
    const loBits = bitLen >>> 0;
    this.blockView.setUint32(56, hiBits, false);
    this.blockView.setUint32(60, loBits, false);
    this.compressBlock();

    const parts = [this.h0, this.h1, this.h2, this.h3, this.h4, this.h5, this.h6, this.h7];
    return parts.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
  }

  private compressBlock(): void {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      w[i] = this.blockView.getUint32(i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const w16 = w[i - 16] ?? 0;
      const w7 = w[i - 7] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = (w16 + s0 + w7 + s1) >>> 0;
    }

    let a = this.h0;
    let b = this.h1;
    let c = this.h2;
    let d = this.h3;
    let e = this.h4;
    let f = this.h5;
    let g = this.h6;
    let h = this.h7;

    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.h0 = (this.h0 + a) >>> 0;
    this.h1 = (this.h1 + b) >>> 0;
    this.h2 = (this.h2 + c) >>> 0;
    this.h3 = (this.h3 + d) >>> 0;
    this.h4 = (this.h4 + e) >>> 0;
    this.h5 = (this.h5 + f) >>> 0;
    this.h6 = (this.h6 + g) >>> 0;
    this.h7 = (this.h7 + h) >>> 0;
  }
}

const STREAM_CHUNK_BYTES = 512 * 1024;

/**
 * Streams a local file in 512KB slices and yields its lowercase SHA-256 hex digest.
 */
export async function computeFileSha256Hex(
  file: File,
  onChunk?: (readBytes: number, totalBytes: number) => void,
): Promise<string> {
  const totalBytes = file.size;
  const hasher = new StreamingSha256();
  const handle = file.open(FileMode.ReadOnly);
  let readSoFar = 0;

  try {
    while (readSoFar < totalBytes) {
      const want = Math.min(STREAM_CHUNK_BYTES, totalBytes - readSoFar);
      const chunk = handle.readBytes(want);
      if (chunk.byteLength === 0) break;
      hasher.update(chunk);
      readSoFar += chunk.byteLength;
      onChunk?.(readSoFar, totalBytes);
      // Yield back to the JS event loop between chunks on large audio packs
      if (readSoFar < totalBytes && readSoFar % (4 * STREAM_CHUNK_BYTES) === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
  } finally {
    handle.close();
  }

  return hasher.digestHex();
}
