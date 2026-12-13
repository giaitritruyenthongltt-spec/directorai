export type ReinsertOperationV2 = 'keep' | 'trim' | 'drop' | 'reorder';

/**
 * Immutable source identity plus the paired V/A placement requested by
 * Reinsert V2. Tick values stay as decimal strings so JSON transport never
 * rounds Premiere's 64-bit time domain through JavaScript Number.
 */
export interface ReinsertPairedSegmentV2 {
  readonly segmentId: string;
  readonly sequenceId: string;
  readonly projectItemId: string;
  readonly sourcePath: string;
  readonly sourceItemIndex: number;
  readonly videoTrack: number;
  readonly audioTrack: number;
  readonly sourceInTicks: string;
  readonly sourceOutTicks: string;
  readonly timelineStartTicks: string;
  readonly timelineEndTicks: string;
  readonly speedNumerator: number;
  readonly speedDenominator: number;
  readonly enabled: boolean;
  readonly operation: ReinsertOperationV2;
  readonly expectedPreviousSegmentId: string | null;
  readonly expectedNextSegmentId: string | null;
}

export interface ReinsertPlanContextV2 {
  readonly sequenceId: string;
  readonly ticksPerFrame: string;
  readonly secondaryAudioClipCount: number;
}

export function normalizeReinsertSourcePath(value: string): string {
  return value.trim().replace(/\\/g, '/').toLowerCase();
}

export function canonicalizeReinsertSegmentIdentityV2(
  segment: Omit<
    ReinsertPairedSegmentV2,
    | 'segmentId'
    | 'timelineStartTicks'
    | 'timelineEndTicks'
    | 'expectedPreviousSegmentId'
    | 'expectedNextSegmentId'
  >
): string {
  return [
    segment.sequenceId,
    segment.projectItemId,
    normalizeReinsertSourcePath(segment.sourcePath),
    segment.sourceInTicks,
    segment.sourceOutTicks,
    String(segment.sourceItemIndex),
    String(segment.videoTrack),
    String(segment.audioTrack),
  ].join('|');
}

/**
 * Canonical JSON used by both the Node planner and the UXP executor before a
 * mutation. Fields are enumerated explicitly so caller object insertion order
 * cannot change the approval hash.
 */
export function canonicalizeReinsertPairedPlanV2(
  segments: readonly ReinsertPairedSegmentV2[]
): string {
  const tick = (value: string): bigint => {
    try {
      return BigInt(value);
    } catch {
      return 0n;
    }
  };
  const canonical = [...segments]
    .sort((a, b) => {
      const aStart = tick(a.timelineStartTicks);
      const bStart = tick(b.timelineStartTicks);
      return aStart < bStart ? -1 : aStart > bStart ? 1 : a.segmentId.localeCompare(b.segmentId);
    })
    .map((segment) => ({
      segmentId: segment.segmentId,
      sequenceId: segment.sequenceId,
      projectItemId: segment.projectItemId,
      sourcePath: normalizeReinsertSourcePath(segment.sourcePath),
      sourceItemIndex: segment.sourceItemIndex,
      videoTrack: segment.videoTrack,
      audioTrack: segment.audioTrack,
      sourceInTicks: segment.sourceInTicks,
      sourceOutTicks: segment.sourceOutTicks,
      timelineStartTicks: segment.timelineStartTicks,
      timelineEndTicks: segment.timelineEndTicks,
      speedNumerator: segment.speedNumerator,
      speedDenominator: segment.speedDenominator,
      enabled: segment.enabled,
      operation: segment.operation,
      expectedPreviousSegmentId: segment.expectedPreviousSegmentId,
      expectedNextSegmentId: segment.expectedNextSegmentId,
    }));
  return JSON.stringify(canonical);
}

function encodeUtf8WithoutPlatformGlobals(value: string): Uint8Array {
  const bytes: number[] = [];
  for (const symbol of value) {
    let codePoint = symbol.codePointAt(0) ?? 0xfffd;
    // Match the Encoding Standard for an unpaired UTF-16 surrogate.
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) codePoint = 0xfffd;
    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    }
  }
  return Uint8Array.from(bytes);
}

/** UXP-safe SHA-256 for small UTF-8 contracts; no platform crypto/encoding globals. */
export function sha256HexUtf8(value: string): string {
  const bytes = encodeUtf8WithoutPlatformGlobals(value);
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const data = new Uint8Array(paddedLength);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const bitLength = bytes.length * 8;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);

  const k = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotateRight = (word: number, bits: number): number =>
    (word >>> bits) | (word << (32 - bits));

  for (let offset = 0; offset < data.length; offset += 64) {
    for (let index = 0; index < 16; index++) w[index] = view.getUint32(offset + index * 4, false);
    for (let index = 16; index < 64; index++) {
      const x = w[index - 15]!;
      const y = w[index - 2]!;
      const sigma0 = rotateRight(x, 7) ^ rotateRight(x, 18) ^ (x >>> 3);
      const sigma1 = rotateRight(y, 17) ^ rotateRight(y, 19) ^ (y >>> 10);
      w[index] = (w[index - 16]! + sigma0 + w[index - 7]! + sigma1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let index = 0; index < 64; index++) {
      const sum1 = rotateRight(e!, 6) ^ rotateRight(e!, 11) ^ rotateRight(e!, 25);
      const choice = (e! & f!) ^ (~e! & g!);
      const temp1 = (hh! + sum1 + choice + k[index]! + w[index]!) >>> 0;
      const sum0 = rotateRight(a!, 2) ^ rotateRight(a!, 13) ^ rotateRight(a!, 22);
      const majority = (a! & b!) ^ (a! & c!) ^ (b! & c!);
      const temp2 = (sum0 + majority) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d! + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0]! + a!) >>> 0;
    h[1] = (h[1]! + b!) >>> 0;
    h[2] = (h[2]! + c!) >>> 0;
    h[3] = (h[3]! + d!) >>> 0;
    h[4] = (h[4]! + e!) >>> 0;
    h[5] = (h[5]! + f!) >>> 0;
    h[6] = (h[6]! + g!) >>> 0;
    h[7] = (h[7]! + hh!) >>> 0;
  }
  return Array.from(h, (word) => word.toString(16).padStart(8, '0')).join('');
}
