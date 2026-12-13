import { createHash } from 'node:crypto';
import type { Clip, Sequence } from '@directorai/core';

export type SequenceFingerprintMode = 'structural' | 'content';

function stableClip(clip: Clip, mode: SequenceFingerprintMode): Record<string, unknown> {
  return {
    ...(mode === 'content' ? { name: clip.name } : {}),
    kind: clip.kind,
    timelineRange: clip.timelineRange,
    sourceRange: clip.sourceRange,
    source: clip.source,
    enabled: clip.enabled,
    effects: clip.effects,
  };
}

function stableSequence(sequence: Sequence, mode: SequenceFingerprintMode): Record<string, unknown> {
  return {
    duration: sequence.duration,
    settings: sequence.settings,
    tracks: sequence.tracks.map((track) => ({
      index: track.index,
      kind: track.kind,
      name: track.name,
      muted: track.muted,
      locked: track.locked,
      clips: track.clips.map((clip) => stableClip(clip, mode)),
    })),
    markers: sequence.markers,
  };
}

export function sequenceFingerprint(
  sequence: Sequence,
  mode: SequenceFingerprintMode = 'content'
): string {
  return createHash('sha256').update(JSON.stringify(stableSequence(sequence, mode))).digest('hex');
}

function clips(sequence: Sequence): Clip[] {
  return sequence.tracks.flatMap((track) => track.clips);
}

function secondsPerFrame(sequence: Sequence): number {
  const { numerator, denominator } = sequence.settings.frameRate;
  return numerator > 0 && denominator > 0 ? denominator / numerator : 1 / 30;
}

function closeWithinFrame(a: number, b: number, tolerance: number): boolean {
  return Math.abs(a - b) <= tolerance;
}

export interface SequenceTemporalIntegrityAssessment {
  readonly pass: boolean;
  readonly reasons: readonly string[];
  readonly invalidRanges: number;
  readonly sameTrackOverlaps: number;
  readonly pairedSourceCount: number;
  readonly avRangeMismatches: number;
  readonly toleranceSeconds: number;
}

/**
 * Strict pre-mutation baseline gate. It intentionally rejects existing A/V
 * drift for clips that share a source path: a sandbox clone is not safe merely
 * because it is an exact copy of an already-corrupt source sequence.
 */
export function assessSequenceTemporalIntegrity(
  sequence: Sequence
): SequenceTemporalIntegrityAssessment {
  const reasons: string[] = [];
  const toleranceSeconds = secondsPerFrame(sequence) / 2 + 1e-6;
  let invalidRanges = 0;
  let sameTrackOverlaps = 0;

  for (const track of sequence.tracks) {
    const ordered = [...track.clips].sort(
      (a, b) => Number(a.timelineRange.start) - Number(b.timelineRange.start)
    );
    for (let i = 0; i < ordered.length; i++) {
      const clip = ordered[i]!;
      const timelineStart = Number(clip.timelineRange.start);
      const timelineEnd = Number(clip.timelineRange.end);
      const sourceStart = Number(clip.sourceRange.start);
      const sourceEnd = Number(clip.sourceRange.end);
      if (
        ![timelineStart, timelineEnd, sourceStart, sourceEnd].every(Number.isFinite) ||
        timelineEnd <= timelineStart ||
        sourceEnd <= sourceStart
      ) {
        invalidRanges++;
      }
      if (i > 0) {
        const previousEnd = Number(ordered[i - 1]!.timelineRange.end);
        if (timelineStart < previousEnd - toleranceSeconds) sameTrackOverlaps++;
      }
    }
  }

  const videoByPath = new Map<string, Clip[]>();
  const audioByPath = new Map<string, Clip[]>();
  for (const clip of clips(sequence)) {
    const path = clip.source.path.trim().toLowerCase();
    if (!path) continue;
    const map = clip.kind === 'audio' ? audioByPath : clip.kind === 'video' ? videoByPath : null;
    if (!map) continue;
    const group = map.get(path) ?? [];
    group.push(clip);
    map.set(path, group);
  }

  let pairedSourceCount = 0;
  let avRangeMismatches = 0;
  for (const [path, videoClips] of videoByPath) {
    const audioClips = audioByPath.get(path);
    if (!audioClips) continue;
    const videoOrdered = [...videoClips].sort(
      (a, b) => Number(a.timelineRange.start) - Number(b.timelineRange.start)
    );
    const audioOrdered = [...audioClips].sort(
      (a, b) => Number(a.timelineRange.start) - Number(b.timelineRange.start)
    );
    const pairCount = Math.min(videoOrdered.length, audioOrdered.length);
    pairedSourceCount += pairCount;
    avRangeMismatches += Math.abs(videoOrdered.length - audioOrdered.length);
    for (let i = 0; i < pairCount; i++) {
      const video = videoOrdered[i]!;
      const audio = audioOrdered[i]!;
      const sameTimeline =
        closeWithinFrame(
          Number(video.timelineRange.start),
          Number(audio.timelineRange.start),
          toleranceSeconds
        ) &&
        closeWithinFrame(
          Number(video.timelineRange.end),
          Number(audio.timelineRange.end),
          toleranceSeconds
        );
      const sameSource =
        closeWithinFrame(
          Number(video.sourceRange.start),
          Number(audio.sourceRange.start),
          toleranceSeconds
        ) &&
        closeWithinFrame(
          Number(video.sourceRange.end),
          Number(audio.sourceRange.end),
          toleranceSeconds
        );
      if (!sameTimeline || !sameSource) avRangeMismatches++;
    }
  }

  if (invalidRanges > 0) reasons.push(`${invalidRanges} clip range(s) are invalid.`);
  if (sameTrackOverlaps > 0) {
    reasons.push(`${sameTrackOverlaps} unplanned same-track overlap(s) detected.`);
  }
  if (avRangeMismatches > 0) {
    reasons.push(`${avRangeMismatches} paired A/V range mismatch(es) detected.`);
  }
  return {
    pass: reasons.length === 0,
    reasons,
    invalidRanges,
    sameTrackOverlaps,
    pairedSourceCount,
    avRangeMismatches,
    toleranceSeconds,
  };
}

export interface SandboxCloneAssessment {
  readonly pass: boolean;
  readonly reasons: readonly string[];
  readonly sourceContentFingerprint: string;
  readonly targetContentFingerprint: string;
  readonly sourceStructuralFingerprint: string;
  readonly targetStructuralFingerprint: string;
  readonly clipCount: number;
}

export function assessSandboxClone(source: Sequence, target: Sequence): SandboxCloneAssessment {
  const reasons: string[] = [];
  if (source.id === target.id) reasons.push('Target sequence ID equals source sequence ID.');
  const sourceContentFingerprint = sequenceFingerprint(source, 'content');
  const targetContentFingerprint = sequenceFingerprint(target, 'content');
  const sourceStructuralFingerprint = sequenceFingerprint(source, 'structural');
  const targetStructuralFingerprint = sequenceFingerprint(target, 'structural');
  if (sourceContentFingerprint !== targetContentFingerprint) {
    reasons.push('Clone content fingerprint does not match source.');
  }
  if (sourceStructuralFingerprint !== targetStructuralFingerprint) {
    reasons.push('Clone structural fingerprint does not match source.');
  }
  const clipCount = clips(target).length;
  if (clipCount < 1) reasons.push('Sandbox clone has no clip to probe.');
  const sourceIntegrity = assessSequenceTemporalIntegrity(source);
  const targetIntegrity = assessSequenceTemporalIntegrity(target);
  if (!sourceIntegrity.pass) {
    reasons.push(`Source sequence baseline is not temporally safe: ${sourceIntegrity.reasons.join(' ')}`);
  }
  if (!targetIntegrity.pass) {
    reasons.push(`Target clone baseline is not temporally safe: ${targetIntegrity.reasons.join(' ')}`);
  }
  return {
    pass: reasons.length === 0,
    reasons,
    sourceContentFingerprint,
    targetContentFingerprint,
    sourceStructuralFingerprint,
    targetStructuralFingerprint,
    clipCount,
  };
}

export interface RenameRoundTripAssessment {
  readonly pass: boolean;
  readonly reasons: readonly string[];
  readonly mutationObserved: boolean;
  readonly structuralInvariant: boolean;
  readonly rollbackExact: boolean;
}

export function assessRenameRoundTrip(input: {
  before: Sequence;
  mutated: Sequence;
  restored: Sequence;
  targetClipId: string;
  expectedMutatedName: string;
}): RenameRoundTripAssessment {
  const reasons: string[] = [];
  const beforeClip = clips(input.before).find((clip) => clip.id === input.targetClipId);
  const mutatedClip = clips(input.mutated).find((clip) => clip.id === input.targetClipId);
  const restoredClip = clips(input.restored).find((clip) => clip.id === input.targetClipId);
  if (!beforeClip || !mutatedClip || !restoredClip) {
    reasons.push('Target clip is not stable across the rename round-trip.');
  }
  const mutationObserved = mutatedClip?.name === input.expectedMutatedName;
  if (!mutationObserved) reasons.push('Expected renamed value was not read back.');
  const structuralInvariant =
    sequenceFingerprint(input.before, 'structural') ===
      sequenceFingerprint(input.mutated, 'structural') &&
    sequenceFingerprint(input.before, 'structural') ===
      sequenceFingerprint(input.restored, 'structural');
  if (!structuralInvariant) reasons.push('Rename changed structural timeline state.');
  const rollbackExact =
    sequenceFingerprint(input.before, 'content') ===
      sequenceFingerprint(input.restored, 'content') && restoredClip?.name === beforeClip?.name;
  if (!rollbackExact) reasons.push('Inverse rename did not restore the exact content fingerprint.');
  if (
    sequenceFingerprint(input.before, 'content') ===
    sequenceFingerprint(input.mutated, 'content')
  ) {
    reasons.push('Mutation did not change the content fingerprint.');
  }
  return { pass: reasons.length === 0, reasons, mutationObserved, structuralInvariant, rollbackExact };
}
