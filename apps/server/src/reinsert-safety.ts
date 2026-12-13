import { createHash } from 'node:crypto';
import {
  canonicalizeReinsertPairedPlanV2,
  canonicalizeReinsertSegmentIdentityV2,
  normalizeReinsertSourcePath,
  sha256HexUtf8,
  type ReinsertPairedSegmentV2,
  type ReinsertPlanContextV2,
} from '@directorai/shared';

export type {
  ReinsertOperationV2,
  ReinsertPairedSegmentV2,
  ReinsertPlanContextV2,
} from '@directorai/shared';

/**
 * P0 safety gate for the legacy CLEAR + reinsert engines.
 *
 * Evidence from I-021 shows that these engines can change sequence duration,
 * overlap video items, and rebuild audio from the wrong source range. Keep the
 * gate closed until a frame-accurate replacement passes copy-only A/V tests.
 */
export const REINSERT_INCIDENT_CODE = 'DIRECTORAI_P0_REINSERT_AV_DESYNC';

/** Explicit phrase required by the DEV-only, copy-only composite route. */
export const REINSERT_V2_COPY_CONFIRM_TOKEN = 'DIRECTORAI_REINSERT_V2_COPY_ONLY';

export type ReinsertOperation = 'auto.buildCut' | 'auto.trimDead' | 'auto.reorderByStory';

export function assertReinsertOperationSafe(operation: ReinsertOperation): void {
  throw new Error(
    `${REINSERT_INCIDENT_CODE}: ${operation} is disabled. ` +
      'Legacy CLEAR+reinsert can corrupt timeline ranges and original A/V sync; see I-021.'
  );
}

export interface ReinsertSourceSegmentV2 {
  readonly projectItemId: string;
  readonly sourcePath: string;
  readonly sourceInTicks: string;
  readonly sourceOutTicks: string;
  readonly timelineStartTicks: string;
  readonly timelineEndTicks: string;
  readonly track: number;
  readonly itemIndex: number;
}

export interface ReinsertManifestAssessment {
  readonly pass: boolean;
  readonly reasons: readonly string[];
  readonly segmentCount: number;
  readonly invalidIdentityCount: number;
  readonly invalidRangeCount: number;
  readonly sameTrackOverlapCount: number;
  readonly duplicateSegmentCount: number;
  readonly segmentIds: readonly string[];
}

export interface ReinsertPlanAssessmentV2 {
  readonly pass: boolean;
  readonly reasons: readonly string[];
  readonly planHash: string;
  readonly segmentCount: number;
  readonly invalidIdentityCount: number;
  readonly invalidRangeCount: number;
  readonly invalidTrackCount: number;
  readonly invalidSpeedCount: number;
  readonly durationMismatchCount: number;
  readonly offFrameBoundaryCount: number;
  readonly sameTrackOverlapCount: number;
  readonly adjacencyMismatchCount: number;
  readonly duplicateSegmentCount: number;
  readonly secondaryAudioBlocked: boolean;
}

function parseTick(value: string): bigint | null {
  if (!/^-?\d+$/.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

function segmentId(segment: ReinsertSourceSegmentV2): string {
  return createHash('sha256')
    .update(
      [
        segment.projectItemId,
        segment.sourcePath.toLowerCase(),
        segment.sourceInTicks,
        segment.sourceOutTicks,
        String(segment.track),
        segment.timelineStartTicks,
      ].join('|')
    )
    .digest('hex');
}

function normalizeSourcePath(value: string): string {
  return normalizeReinsertSourcePath(value);
}

export function createReinsertSegmentIdV2(
  segment: Omit<
    ReinsertPairedSegmentV2,
    | 'segmentId'
    | 'timelineStartTicks'
    | 'timelineEndTicks'
    | 'expectedPreviousSegmentId'
    | 'expectedNextSegmentId'
  >
): string {
  return sha256HexUtf8(canonicalizeReinsertSegmentIdentityV2(segment));
}

function canonicalPlanHash(segments: readonly ReinsertPairedSegmentV2[]): string {
  return sha256HexUtf8(canonicalizeReinsertPairedPlanV2(segments));
}

/**
 * Fail-closed validation for a V2 paired placement plan. This function is
 * intentionally pure: a panel executor must require `pass=true` and preserve
 * `planHash` in its pre/post evidence before any Premiere transaction.
 */
export function assessReinsertPairedPlanV2(
  segments: readonly ReinsertPairedSegmentV2[],
  context: ReinsertPlanContextV2
): ReinsertPlanAssessmentV2 {
  const reasons: string[] = [];
  const ticksPerFrame = parseTick(context.ticksPerFrame);
  let invalidIdentityCount = 0;
  let invalidRangeCount = 0;
  let invalidTrackCount = 0;
  let invalidSpeedCount = 0;
  let durationMismatchCount = 0;
  let offFrameBoundaryCount = 0;
  let sameTrackOverlapCount = 0;
  let adjacencyMismatchCount = 0;
  let duplicateSegmentCount = 0;
  const seen = new Set<string>();
  const executable: {
    segment: ReinsertPairedSegmentV2;
    start: bigint;
    end: bigint;
  }[] = [];

  if (!context.sequenceId.trim()) reasons.push('V2 plan context lacks a sequence identity.');
  if (ticksPerFrame === null || ticksPerFrame <= 0n) {
    reasons.push('V2 plan ticks-per-frame is invalid.');
  }

  for (const segment of segments) {
    const expectedId = createReinsertSegmentIdV2(segment);
    if (
      !segment.sequenceId.trim() ||
      segment.sequenceId !== context.sequenceId ||
      !segment.projectItemId.trim() ||
      !normalizeSourcePath(segment.sourcePath) ||
      segment.sourceItemIndex < 0 ||
      !Number.isInteger(segment.sourceItemIndex) ||
      segment.segmentId !== expectedId
    ) {
      invalidIdentityCount++;
    }
    if (seen.has(segment.segmentId)) duplicateSegmentCount++;
    seen.add(segment.segmentId);

    if (
      !Number.isInteger(segment.videoTrack) ||
      !Number.isInteger(segment.audioTrack) ||
      segment.videoTrack < 0 ||
      segment.audioTrack < 0
    ) {
      invalidTrackCount++;
    }
    if (
      !Number.isSafeInteger(segment.speedNumerator) ||
      !Number.isSafeInteger(segment.speedDenominator) ||
      segment.speedNumerator <= 0 ||
      segment.speedDenominator <= 0
    ) {
      invalidSpeedCount++;
    }

    const sourceIn = parseTick(segment.sourceInTicks);
    const sourceOut = parseTick(segment.sourceOutTicks);
    const timelineStart = parseTick(segment.timelineStartTicks);
    const timelineEnd = parseTick(segment.timelineEndTicks);
    if (
      sourceIn === null ||
      sourceOut === null ||
      timelineStart === null ||
      timelineEnd === null ||
      sourceIn < 0n ||
      timelineStart < 0n ||
      sourceOut <= sourceIn ||
      timelineEnd <= timelineStart
    ) {
      invalidRangeCount++;
      continue;
    }

    if (ticksPerFrame !== null && ticksPerFrame > 0n) {
      for (const tick of [sourceIn, sourceOut, timelineStart, timelineEnd]) {
        if (tick % ticksPerFrame !== 0n) offFrameBoundaryCount++;
      }
    }
    if (
      segment.speedNumerator > 0 &&
      segment.speedDenominator > 0 &&
      (sourceOut - sourceIn) * BigInt(segment.speedDenominator) !==
        (timelineEnd - timelineStart) * BigInt(segment.speedNumerator)
    ) {
      durationMismatchCount++;
    }
    if (segment.operation !== 'drop') {
      executable.push({ segment, start: timelineStart, end: timelineEnd });
    }
  }

  executable.sort((a, b) =>
    a.start < b.start ? -1 : a.start > b.start ? 1 : a.segment.segmentId.localeCompare(b.segment.segmentId)
  );
  const videoEnds = new Map<number, bigint>();
  const audioEnds = new Map<number, bigint>();
  for (let index = 0; index < executable.length; index++) {
    const current = executable[index]!;
    const previous = executable[index - 1]?.segment ?? null;
    const next = executable[index + 1]?.segment ?? null;
    if (
      current.segment.expectedPreviousSegmentId !== (previous?.segmentId ?? null) ||
      current.segment.expectedNextSegmentId !== (next?.segmentId ?? null)
    ) {
      adjacencyMismatchCount++;
    }
    const previousVideoEnd = videoEnds.get(current.segment.videoTrack);
    const previousAudioEnd = audioEnds.get(current.segment.audioTrack);
    if (
      (previousVideoEnd !== undefined && current.start < previousVideoEnd) ||
      (previousAudioEnd !== undefined && current.start < previousAudioEnd)
    ) {
      sameTrackOverlapCount++;
    }
    videoEnds.set(current.segment.videoTrack, current.end);
    audioEnds.set(current.segment.audioTrack, current.end);
  }

  const secondaryAudioBlocked = context.secondaryAudioClipCount > 0;
  if (segments.length === 0) reasons.push('V2 paired reinsert plan is empty.');
  if (invalidIdentityCount) reasons.push(`${invalidIdentityCount} V2 segment identity error(s).`);
  if (invalidRangeCount) reasons.push(`${invalidRangeCount} V2 tick range error(s).`);
  if (invalidTrackCount) reasons.push(`${invalidTrackCount} V2 track-pair error(s).`);
  if (invalidSpeedCount) reasons.push(`${invalidSpeedCount} V2 speed rational error(s).`);
  if (durationMismatchCount) reasons.push(`${durationMismatchCount} V2 duration/speed mismatch(es).`);
  if (offFrameBoundaryCount) reasons.push(`${offFrameBoundaryCount} V2 tick value(s) are off-frame.`);
  if (sameTrackOverlapCount) reasons.push(`${sameTrackOverlapCount} V2 target-track overlap(s).`);
  if (adjacencyMismatchCount) reasons.push(`${adjacencyMismatchCount} V2 adjacency mismatch(es).`);
  if (duplicateSegmentCount) reasons.push(`${duplicateSegmentCount} duplicate V2 segment ID(s).`);
  if (secondaryAudioBlocked) {
    reasons.push('Secondary audio contains clips; no V2 retime/reflow policy is approved.');
  }

  return {
    pass: reasons.length === 0,
    reasons,
    planHash: canonicalPlanHash(segments),
    segmentCount: segments.length,
    invalidIdentityCount,
    invalidRangeCount,
    invalidTrackCount,
    invalidSpeedCount,
    durationMismatchCount,
    offFrameBoundaryCount,
    sameTrackOverlapCount,
    adjacencyMismatchCount,
    duplicateSegmentCount,
    secondaryAudioBlocked,
  };
}

/** Validates the read-only source manifest before a V2 edit plan may exist. */
export function assessReinsertSourceManifest(
  segments: readonly ReinsertSourceSegmentV2[]
): ReinsertManifestAssessment {
  const reasons: string[] = [];
  let invalidIdentityCount = 0;
  let invalidRangeCount = 0;
  let sameTrackOverlapCount = 0;
  let duplicateSegmentCount = 0;
  const ids: string[] = [];
  const seen = new Set<string>();
  const byTrack = new Map<number, { start: bigint; end: bigint }[]>();

  for (const segment of segments) {
    if (!segment.projectItemId.trim() || !segment.sourcePath.trim()) invalidIdentityCount++;
    const sourceIn = parseTick(segment.sourceInTicks);
    const sourceOut = parseTick(segment.sourceOutTicks);
    const timelineStart = parseTick(segment.timelineStartTicks);
    const timelineEnd = parseTick(segment.timelineEndTicks);
    if (
      sourceIn === null ||
      sourceOut === null ||
      timelineStart === null ||
      timelineEnd === null ||
      sourceOut <= sourceIn ||
      timelineEnd <= timelineStart
    ) {
      invalidRangeCount++;
      continue;
    }
    const id = segmentId(segment);
    ids.push(id);
    if (seen.has(id)) duplicateSegmentCount++;
    seen.add(id);
    const track = byTrack.get(segment.track) ?? [];
    track.push({ start: timelineStart, end: timelineEnd });
    byTrack.set(segment.track, track);
  }

  for (const ranges of byTrack.values()) {
    ranges.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    for (let i = 1; i < ranges.length; i++) {
      if (ranges[i]!.start < ranges[i - 1]!.end) sameTrackOverlapCount++;
    }
  }

  if (segments.length === 0) reasons.push('Reinsert source manifest is empty.');
  if (invalidIdentityCount > 0) {
    reasons.push(`${invalidIdentityCount} segment(s) lack stable ProjectItem/path identity.`);
  }
  if (invalidRangeCount > 0) reasons.push(`${invalidRangeCount} segment tick range(s) are invalid.`);
  if (sameTrackOverlapCount > 0) {
    reasons.push(`${sameTrackOverlapCount} same-track overlap(s) exist in the source manifest.`);
  }
  if (duplicateSegmentCount > 0) reasons.push(`${duplicateSegmentCount} duplicate segment ID(s) found.`);
  return {
    pass: reasons.length === 0,
    reasons,
    segmentCount: segments.length,
    invalidIdentityCount,
    invalidRangeCount,
    sameTrackOverlapCount,
    duplicateSegmentCount,
    segmentIds: ids,
  };
}
