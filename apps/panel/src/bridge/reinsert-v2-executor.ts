import {
  canonicalizeReinsertPairedPlanV2,
  canonicalizeReinsertSegmentIdentityV2,
  normalizeReinsertSourcePath,
  sha256HexUtf8,
  type ReinsertPairedSegmentV2,
  type ReinsertPlanContextV2,
} from '@directorai/shared';

export interface ReinsertV2ClipCounts {
  readonly video: number;
  readonly audio: number;
}

export interface ReinsertV2Readback {
  readonly projectItemId: string;
  readonly sourcePath: string;
  readonly videoTrack: number;
  readonly audioTrack: number;
  readonly videoSourceInTicks: string;
  readonly videoSourceOutTicks: string;
  readonly audioSourceInTicks: string;
  readonly audioSourceOutTicks: string;
  readonly videoTimelineStartTicks: string;
  readonly videoTimelineEndTicks: string;
  readonly audioTimelineStartTicks: string;
  readonly audioTimelineEndTicks: string;
}

export interface ReinsertV2ClearReadback {
  readonly targetClipCounts: ReinsertV2ClipCounts;
  readonly outOfScopeFingerprintMatched: boolean;
  readonly actionDiagnostics: ReinsertV2ClearActionDiagnostics;
}

export interface ReinsertV2ClearActionDiagnostics {
  readonly inputClipCounts: ReinsertV2ClipCounts;
  readonly addedClipCounts: ReinsertV2ClipCounts;
  readonly removalActionCount: number;
  readonly transactionAccepted: boolean;
}

/** Host boundary kept deliberately small so the transaction policy can be unit tested. */
export interface ReinsertV2ExecutionHost {
  getActiveProjectPath(): Promise<string>;
  getActiveSequenceId(): Promise<string>;
  getTicksPerFrame(): Promise<string>;
  countSecondaryAudioClips(): Promise<number>;
  getTargetClipCounts(videoTracks: readonly number[], audioTracks: readonly number[]): Promise<ReinsertV2ClipCounts>;
  getLockedTargetTracks(videoTracks: readonly number[], audioTracks: readonly number[]): Promise<readonly string[]>;
  fingerprintOutOfScope(videoTracks: readonly number[], audioTracks: readonly number[]): Promise<string>;
  clearTargetTracksAtomically(videoTracks: readonly number[], audioTracks: readonly number[]): Promise<ReinsertV2ClearActionDiagnostics>;
  placeAndRangePair(segment: ReinsertPairedSegmentV2): Promise<ReinsertV2Readback>;
  getSequenceEndTicks(): Promise<string>;
}

export interface ExecuteReinsertPairedPlanV2Request {
  readonly expectedProjectPath: string;
  readonly approvedPlanHash: string;
  readonly copyOnly: true;
  readonly expectedInitialTargetClipCounts: ReinsertV2ClipCounts;
  readonly context: ReinsertPlanContextV2;
  readonly segments: readonly ReinsertPairedSegmentV2[];
}

export type ReinsertV2ExecutionPhase =
  | 'preflight'
  | 'clear'
  | 'place'
  | 'final-readback'
  | 'complete';

export interface ExecuteReinsertPairedPlanV2Result {
  readonly pass: boolean;
  readonly phase: ReinsertV2ExecutionPhase;
  readonly planHash: string;
  readonly placed: number;
  readonly disposableClone: boolean;
  readonly reasons: readonly string[];
  readonly readbacks: readonly ReinsertV2Readback[];
  readonly clearReadback: ReinsertV2ClearReadback | null;
}

function parseTick(value: string): bigint | null {
  if (!/^(0|[1-9]\d*)$/.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

function normalizeProjectPath(value: string): string {
  return value.trim().replace(/^\\\\\?\\/, '').replace(/\\/g, '/').toLowerCase();
}

function uniqueTracks(segments: readonly ReinsertPairedSegmentV2[], kind: 'video' | 'audio'): number[] {
  const key = kind === 'video' ? 'videoTrack' : 'audioTrack';
  return [...new Set(segments.map((segment) => segment[key]))].sort((a, b) => a - b);
}

function readbackReasons(
  segment: ReinsertPairedSegmentV2,
  actual: ReinsertV2Readback
): string[] {
  const expectedPath = normalizeReinsertSourcePath(segment.sourcePath);
  const actualPath = normalizeReinsertSourcePath(actual.sourcePath);
  const reasons: string[] = [];
  if (actual.projectItemId !== segment.projectItemId || actualPath !== expectedPath) {
    reasons.push(`${segment.segmentId}: source identity changed during placement.`);
  }
  if (actual.videoTrack !== segment.videoTrack || actual.audioTrack !== segment.audioTrack) {
    reasons.push(`${segment.segmentId}: target V/A track pair changed.`);
  }
  for (const [label, value, expected] of [
    ['video source-in', actual.videoSourceInTicks, segment.sourceInTicks],
    ['video source-out', actual.videoSourceOutTicks, segment.sourceOutTicks],
    ['audio source-in', actual.audioSourceInTicks, segment.sourceInTicks],
    ['audio source-out', actual.audioSourceOutTicks, segment.sourceOutTicks],
    ['video timeline-start', actual.videoTimelineStartTicks, segment.timelineStartTicks],
    ['video timeline-end', actual.videoTimelineEndTicks, segment.timelineEndTicks],
    ['audio timeline-start', actual.audioTimelineStartTicks, segment.timelineStartTicks],
    ['audio timeline-end', actual.audioTimelineEndTicks, segment.timelineEndTicks],
  ] as const) {
    if (value !== expected) reasons.push(`${segment.segmentId}: ${label} read-back mismatch.`);
  }
  return reasons;
}

async function preflightReasons(
  host: ReinsertV2ExecutionHost,
  request: ExecuteReinsertPairedPlanV2Request,
  executable: readonly ReinsertPairedSegmentV2[],
  videoTracks: readonly number[],
  audioTracks: readonly number[]
): Promise<{ reasons: string[]; planHash: string; outOfScopeFingerprint: string }> {
  const reasons: string[] = [];
  let planHash = '';
  try {
    planHash = sha256HexUtf8(canonicalizeReinsertPairedPlanV2(request.segments));
  } catch (error) {
    reasons.push(error instanceof Error ? error.message : String(error));
  }
  if (!/^[a-f0-9]{64}$/.test(request.approvedPlanHash) || planHash !== request.approvedPlanHash) {
    reasons.push('Approved plan hash does not match the canonical payload.');
  }
  if (request.copyOnly !== true) reasons.push('Reinsert V2 is copy-only.');

  const [projectPath, sequenceId, ticksPerFrame, secondaryAudio, locks, counts, fingerprint] =
    await Promise.all([
      host.getActiveProjectPath(),
      host.getActiveSequenceId(),
      host.getTicksPerFrame(),
      host.countSecondaryAudioClips(),
      host.getLockedTargetTracks(videoTracks, audioTracks),
      host.getTargetClipCounts(videoTracks, audioTracks),
      host.fingerprintOutOfScope(videoTracks, audioTracks),
    ]);
  if (normalizeProjectPath(projectPath) !== normalizeProjectPath(request.expectedProjectPath)) {
    reasons.push('Active project path differs from the approved clean-copy project.');
  }
  if (sequenceId !== request.context.sequenceId) reasons.push('Active sequence GUID changed.');
  if (ticksPerFrame !== request.context.ticksPerFrame) reasons.push('Sequence timebase changed.');
  if (secondaryAudio !== request.context.secondaryAudioClipCount || secondaryAudio > 0) {
    reasons.push('Secondary audio is present or differs from the approved snapshot.');
  }
  if (locks.length) reasons.push(`Target track(s) are locked: ${locks.join(', ')}.`);
  if (
    counts.video !== request.expectedInitialTargetClipCounts.video ||
    counts.audio !== request.expectedInitialTargetClipCounts.audio
  ) {
    reasons.push(
      `Initial target clip counts differ from the approved snapshot: ` +
        `actual V=${counts.video}/A=${counts.audio}, ` +
        `expected V=${request.expectedInitialTargetClipCounts.video}/A=${request.expectedInitialTargetClipCounts.audio}.`
    );
  }

  const frame = parseTick(request.context.ticksPerFrame);
  if (!frame || frame <= 0n) reasons.push('ticksPerFrame is invalid.');
  if (!request.segments.length || !executable.length) reasons.push('Executable paired plan is empty.');
  const seen = new Set<string>();
  for (const segment of request.segments) {
    if (seen.has(segment.segmentId)) reasons.push(`${segment.segmentId}: duplicate segment ID.`);
    seen.add(segment.segmentId);
    if (segment.sequenceId !== request.context.sequenceId) reasons.push(`${segment.segmentId}: sequence mismatch.`);
    const expectedSegmentId = sha256HexUtf8(canonicalizeReinsertSegmentIdentityV2(segment));
    if (segment.segmentId !== expectedSegmentId) reasons.push(`${segment.segmentId}: stable segment identity mismatch.`);
    if (!segment.projectItemId.trim() || !normalizeReinsertSourcePath(segment.sourcePath)) {
      reasons.push(`${segment.segmentId}: missing stable source identity.`);
    }
    if (!Number.isInteger(segment.videoTrack) || segment.videoTrack < 0 || !Number.isInteger(segment.audioTrack) || segment.audioTrack < 0) {
      reasons.push(`${segment.segmentId}: invalid V/A track pair.`);
    }
    if (!Number.isSafeInteger(segment.sourceItemIndex) || segment.sourceItemIndex < 0) {
      reasons.push(`${segment.segmentId}: invalid source item index.`);
    }
    if (segment.speedNumerator !== 1 || segment.speedDenominator !== 1) {
      reasons.push(`${segment.segmentId}: retime is not enabled in the V2 executor.`);
    }
    if ((segment.operation === 'drop') === segment.enabled) {
      reasons.push(`${segment.segmentId}: enabled state conflicts with operation.`);
    }
    const values = [segment.sourceInTicks, segment.sourceOutTicks, segment.timelineStartTicks, segment.timelineEndTicks].map(parseTick);
    if (values.some((value) => value === null)) {
      reasons.push(`${segment.segmentId}: invalid tick string.`);
      continue;
    }
    const [sourceIn, sourceOut, timelineStart, timelineEnd] = values as bigint[];
    if (sourceOut <= sourceIn || timelineEnd <= timelineStart || sourceOut - sourceIn !== timelineEnd - timelineStart) {
      reasons.push(`${segment.segmentId}: invalid or unequal source/timeline duration.`);
    }
    if (frame && values.some((value) => value! % frame !== 0n)) {
      reasons.push(`${segment.segmentId}: tick value is off-frame.`);
    }
  }

  const ordered = executable
    .map((segment) => ({
      segment,
      start: parseTick(segment.timelineStartTicks) ?? 0n,
      end: parseTick(segment.timelineEndTicks) ?? 0n,
    }))
    .sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : a.segment.segmentId.localeCompare(b.segment.segmentId));
  const videoEnds = new Map<number, bigint>();
  const audioEnds = new Map<number, bigint>();
  for (let index = 0; index < ordered.length; index++) {
    const current = ordered[index]!;
    const previous = ordered[index - 1]?.segment ?? null;
    const next = ordered[index + 1]?.segment ?? null;
    if (
      current.segment.expectedPreviousSegmentId !== (previous?.segmentId ?? null) ||
      current.segment.expectedNextSegmentId !== (next?.segmentId ?? null)
    ) {
      reasons.push(`${current.segment.segmentId}: adjacency proof mismatch.`);
    }
    const videoEnd = videoEnds.get(current.segment.videoTrack);
    const audioEnd = audioEnds.get(current.segment.audioTrack);
    if ((videoEnd !== undefined && current.start < videoEnd) || (audioEnd !== undefined && current.start < audioEnd)) {
      reasons.push(`${current.segment.segmentId}: target-track overlap.`);
    }
    videoEnds.set(current.segment.videoTrack, current.end);
    audioEnds.set(current.segment.audioTrack, current.end);
  }
  return { reasons, planHash, outOfScopeFingerprint: fingerprint };
}

/**
 * Fail-closed orchestration. The source sequence is never touched: callers
 * must point the host at an explicitly approved clone and discard that clone
 * whenever `disposableClone` is true.
 */
export async function executeReinsertPairedPlanV2(
  host: ReinsertV2ExecutionHost,
  request: ExecuteReinsertPairedPlanV2Request
): Promise<ExecuteReinsertPairedPlanV2Result> {
  const executable = request.segments.filter((segment) => segment.enabled && segment.operation !== 'drop');
  const videoTracks = uniqueTracks(request.segments, 'video');
  const audioTracks = uniqueTracks(request.segments, 'audio');
  const preflight = await preflightReasons(host, request, executable, videoTracks, audioTracks);
  if (preflight.reasons.length) {
    return { pass: false, phase: 'preflight', planHash: preflight.planHash, placed: 0, disposableClone: false, reasons: preflight.reasons, readbacks: [], clearReadback: null };
  }

  let clearActionDiagnostics: ReinsertV2ClearActionDiagnostics;
  try {
    clearActionDiagnostics = await host.clearTargetTracksAtomically(videoTracks, audioTracks);
  } catch (error) {
    return { pass: false, phase: 'clear', planHash: preflight.planHash, placed: 0, disposableClone: true, reasons: [error instanceof Error ? error.message : String(error)], readbacks: [], clearReadback: null };
  }
  const empty = await host.getTargetClipCounts(videoTracks, audioTracks);
  const fingerprintAfterClear = await host.fingerprintOutOfScope(videoTracks, audioTracks);
  const clearReadback: ReinsertV2ClearReadback = {
    targetClipCounts: empty,
    outOfScopeFingerprintMatched: fingerprintAfterClear === preflight.outOfScopeFingerprint,
    actionDiagnostics: clearActionDiagnostics,
  };
  const clearReasons: string[] = [];
  if (empty.video !== 0 || empty.audio !== 0) {
    clearReasons.push(`Target tracks still contain clips after clear: V=${empty.video}/A=${empty.audio}.`);
  }
  if (!clearReadback.outOfScopeFingerprintMatched) {
    clearReasons.push('Out-of-scope content changed during clear.');
  }
  if (clearReasons.length) {
    return { pass: false, phase: 'clear', planHash: preflight.planHash, placed: 0, disposableClone: true, reasons: clearReasons, readbacks: [], clearReadback };
  }

  const readbacks: ReinsertV2Readback[] = [];
  for (const segment of executable) {
    try {
      const readback = await host.placeAndRangePair(segment);
      readbacks.push(readback);
      const reasons = readbackReasons(segment, readback);
      if (reasons.length) {
        return { pass: false, phase: 'place', planHash: preflight.planHash, placed: readbacks.length, disposableClone: true, reasons, readbacks, clearReadback };
      }
    } catch (error) {
      return { pass: false, phase: 'place', planHash: preflight.planHash, placed: readbacks.length, disposableClone: true, reasons: [error instanceof Error ? error.message : String(error)], readbacks, clearReadback };
    }
  }

  const expectedEnd = executable.reduce((max, segment) => {
    const value = parseTick(segment.timelineEndTicks) ?? 0n;
    return value > max ? value : max;
  }, 0n).toString();
  const [finalCounts, finalEnd, finalFingerprint] = await Promise.all([
    host.getTargetClipCounts(videoTracks, audioTracks),
    host.getSequenceEndTicks(),
    host.fingerprintOutOfScope(videoTracks, audioTracks),
  ]);
  const reasons: string[] = [];
  if (finalCounts.video !== executable.length || finalCounts.audio !== executable.length) {
    reasons.push('Final paired clip counts differ from the executable plan.');
  }
  if (finalEnd !== expectedEnd) reasons.push('Final sequence end differs from the plan.');
  if (finalFingerprint !== preflight.outOfScopeFingerprint) reasons.push('Out-of-scope content changed during placement.');
  if (reasons.length) {
    return { pass: false, phase: 'final-readback', planHash: preflight.planHash, placed: readbacks.length, disposableClone: true, reasons, readbacks, clearReadback };
  }
  return { pass: true, phase: 'complete', planHash: preflight.planHash, placed: readbacks.length, disposableClone: false, reasons: [], readbacks, clearReadback };
}
