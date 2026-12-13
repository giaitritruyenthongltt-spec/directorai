import { describe, expect, it } from 'vitest';
import {
  canonicalizeReinsertPairedPlanV2,
  canonicalizeReinsertSegmentIdentityV2,
  sha256HexUtf8,
  type ReinsertPairedSegmentV2,
} from '@directorai/shared';
import {
  executeReinsertPairedPlanV2,
  type ReinsertV2ExecutionHost,
  type ReinsertV2ClearActionDiagnostics,
  type ReinsertV2Readback,
} from '../reinsert-v2-executor.js';
import {
  clearPairedTargetTracksAtomicallyInLock,
  placePairAtomicallyInLock,
  rangePairAtomicallyInLock,
  resolveTrackItemTypeClip,
} from '../reinsert-v2-uxp-host.js';

async function hashText(value: string): Promise<string> {
  return sha256HexUtf8(value);
}

async function hashPlan(segments: readonly ReinsertPairedSegmentV2[]): Promise<string> {
  return await hashText(canonicalizeReinsertPairedPlanV2(segments));
}

function segment(overrides: Partial<ReinsertPairedSegmentV2> = {}): ReinsertPairedSegmentV2 {
  return {
    segmentId: 'a'.repeat(64),
    sequenceId: 'copy-sequence-guid',
    projectItemId: 'source-project-item',
    sourcePath: 'D:\\fixture\\source.mp4',
    sourceItemIndex: 0,
    videoTrack: 0,
    audioTrack: 0,
    sourceInTicks: '100',
    sourceOutTicks: '400',
    timelineStartTicks: '0',
    timelineEndTicks: '300',
    speedNumerator: 1,
    speedDenominator: 1,
    enabled: true,
    operation: 'trim',
    expectedPreviousSegmentId: null,
    expectedNextSegmentId: null,
    ...overrides,
  };
}

function expectedReadback(value: ReinsertPairedSegmentV2): ReinsertV2Readback {
  return {
    projectItemId: value.projectItemId,
    sourcePath: value.sourcePath,
    videoTrack: value.videoTrack,
    audioTrack: value.audioTrack,
    videoSourceInTicks: value.sourceInTicks,
    videoSourceOutTicks: value.sourceOutTicks,
    audioSourceInTicks: value.sourceInTicks,
    audioSourceOutTicks: value.sourceOutTicks,
    videoTimelineStartTicks: value.timelineStartTicks,
    videoTimelineEndTicks: value.timelineEndTicks,
    audioTimelineStartTicks: value.timelineStartTicks,
    audioTimelineEndTicks: value.timelineEndTicks,
  };
}

class FakeHost implements ReinsertV2ExecutionHost {
  counts = { video: 1, audio: 1 };
  secondaryAudio = 0;
  clearCalls = 0;
  placeCalls = 0;
  outOfScope = 'outside-scope-fingerprint';
  countsAfterClear = { video: 0, audio: 0 };
  outOfScopeAfterClear: string | null = null;
  readbackOverride: Partial<ReinsertV2Readback> = {};
  sequenceEnd = '300';

  async getActiveProjectPath(): Promise<string> { return 'D:/jobs/clean-copy.prproj'; }
  async getActiveSequenceId(): Promise<string> { return 'copy-sequence-guid'; }
  async getTicksPerFrame(): Promise<string> { return '100'; }
  async countSecondaryAudioClips(): Promise<number> { return this.secondaryAudio; }
  async getTargetClipCounts(): Promise<{ video: number; audio: number }> { return { ...this.counts }; }
  async getLockedTargetTracks(): Promise<readonly string[]> { return []; }
  async fingerprintOutOfScope(): Promise<string> { return this.outOfScope; }
  async clearTargetTracksAtomically(): Promise<ReinsertV2ClearActionDiagnostics> {
    this.clearCalls++;
    this.counts = { ...this.countsAfterClear };
    if (this.outOfScopeAfterClear !== null) this.outOfScope = this.outOfScopeAfterClear;
    return {
      inputClipCounts: { video: 1, audio: 1 },
      addedClipCounts: { video: 1, audio: 1 },
      removalActionCount: 2,
      transactionAccepted: true,
    };
  }
  async placeAndRangePair(value: ReinsertPairedSegmentV2): Promise<ReinsertV2Readback> {
    this.placeCalls++;
    this.counts = { video: this.counts.video + 1, audio: this.counts.audio + 1 };
    return { ...expectedReadback(value), ...this.readbackOverride };
  }
  async getSequenceEndTicks(): Promise<string> { return this.sequenceEnd; }
}

async function requestFor(segments: readonly ReinsertPairedSegmentV2[]) {
  const identified = await Promise.all(segments.map(async (value) => ({
    ...value,
    segmentId: await hashText(canonicalizeReinsertSegmentIdentityV2(value)),
  })));
  const sealed = identified.map((value, index) => ({
    ...value,
    expectedPreviousSegmentId: index > 0 ? identified[index - 1]!.segmentId : null,
    expectedNextSegmentId: index + 1 < identified.length ? identified[index + 1]!.segmentId : null,
  }));
  return {
    expectedProjectPath: 'D:\\jobs\\clean-copy.prproj',
    approvedPlanHash: await hashPlan(sealed),
    copyOnly: true as const,
    expectedInitialTargetClipCounts: { video: 1, audio: 1 },
    context: { sequenceId: 'copy-sequence-guid', ticksPerFrame: '100', secondaryAudioClipCount: 0 },
    segments: sealed,
  };
}

describe('Reinsert V2 paired executor', () => {
  it('uses TrackItemType.CLIP rather than MediaType when reading track items', () => {
    expect(
      resolveTrackItemTypeClip({
        Constants: { TrackItemType: { CLIP: 7 }, MediaType: { VIDEO: 1, AUDIO: 2 } },
      })
    ).toBe(7);
    expect(resolveTrackItemTypeClip({ Constants: {} })).toBe(1);
  });

  it('finishes async inventory before creating and executing both removal actions inside the project lock', async () => {
    let insideLock = false;
    const actions: Record<string, unknown>[] = [];
    const project = {
      lockedAccess: (callback: () => void) => {
        insideLock = true;
        try { callback(); } finally { insideLock = false; }
      },
      getActiveSequence: async () => {
        expect(insideLock).toBe(false);
        return { id: 'active-sequence' };
      },
      executeTransaction: (callback: (compound: { addAction: (action: Record<string, unknown>) => void }) => void) => {
        expect(insideLock).toBe(true);
        callback({ addAction: (action) => actions.push(action) });
        return true;
      },
    };
    const videoMediaType = Object.freeze({ hostEnum: 'VIDEO' });
    const audioMediaType = Object.freeze({ hostEnum: 'AUDIO' });
    const pp = {
      Constants: { MediaType: { VIDEO: videoMediaType, AUDIO: audioMediaType } },
      TrackItemSelection: {
        createEmptySelection: (callback: (selection: { items: string[]; addItem: (item: string) => boolean }) => void) => {
          const items: string[] = [];
          callback({ items, addItem: (item) => { items.push(item); return true; } });
          return true;
        },
      },
      SequenceEditor: {
        getEditor: () => ({
          createRemoveItemsAction: (selection: { items: string[] }, ripple: boolean, mediaType: unknown, shiftOverlapping: boolean) => ({
            items: [...selection.items], ripple, mediaType, shiftOverlapping, createdInsideLock: insideLock,
          }),
        }),
      },
    };
    await clearPairedTargetTracksAtomicallyInLock(
      pp,
      project,
      [0],
      [0],
      async (kind, index, _sequence, includeEmptyTrackItems) => {
        expect(insideLock).toBe(false);
        expect(includeEmptyTrackItems).toBe(false);
        return [`${kind}-${index}`];
      }
    );
    expect(actions).toEqual([
      { items: ['video-0'], ripple: false, mediaType: videoMediaType, shiftOverlapping: false, createdInsideLock: true },
      { items: ['audio-0'], ripple: false, mediaType: audioMediaType, shiftOverlapping: false, createdInsideLock: true },
    ]);
  });

  it('keeps place and range lock/transaction callbacks synchronous', () => {
    let insideLock = false;
    const actions: unknown[] = [];
    const project = {
      lockedAccess: (callback: () => unknown) => {
        insideLock = true;
        try { expect(callback()).toBeUndefined(); } finally { insideLock = false; }
      },
      executeTransaction: (callback: (compound: { addAction: (action: unknown) => void }) => unknown) => {
        expect(insideLock).toBe(true);
        expect(callback({ addAction: (action) => actions.push(action) })).toBeUndefined();
        return true;
      },
    };
    const pp = {
      TickTime: { createWithTicks: (ticks: string) => ({ ticks }) },
      SequenceEditor: {
        getEditor: () => ({
          createOverwriteItemAction: (...args: unknown[]) => ({ kind: 'overwrite', args }),
        }),
      },
    };
    const value = segment();
    const rangedItem = {
      createSetInPointAction: (time: unknown) => ({ kind: 'in', time }),
      createSetOutPointAction: (time: unknown) => ({ kind: 'out', time }),
      createSetStartAction: (time: unknown) => ({ kind: 'start', time }),
      createSetEndAction: (time: unknown) => ({ kind: 'end', time }),
    };
    placePairAtomicallyInLock(pp, project, { id: 'sequence' }, { id: 'master' }, value);
    rangePairAtomicallyInLock(pp, project, rangedItem, rangedItem, value);
    expect(actions).toHaveLength(9);
    expect(actions[0]).toMatchObject({ kind: 'overwrite' });
  });

  it('clears once, places one pair and accepts exact zero-frame read-back', async () => {
    const host = new FakeHost();
    const result = await executeReinsertPairedPlanV2(host, await requestFor([segment()]));
    expect(result).toMatchObject({ pass: true, phase: 'complete', placed: 1, disposableClone: false });
    expect(result.clearReadback).toEqual({
      targetClipCounts: { video: 0, audio: 0 },
      outOfScopeFingerprintMatched: true,
      actionDiagnostics: {
        inputClipCounts: { video: 1, audio: 1 },
        addedClipCounts: { video: 1, audio: 1 },
        removalActionCount: 2,
        transactionAccepted: true,
      },
    });
    expect(host).toMatchObject({ clearCalls: 1, placeCalls: 1 });
  });

  it('rejects an altered payload hash before any mutation', async () => {
    const host = new FakeHost();
    const request = await requestFor([segment()]);
    const result = await executeReinsertPairedPlanV2(host, { ...request, approvedPlanHash: 'b'.repeat(64) });
    expect(result).toMatchObject({ pass: false, phase: 'preflight', disposableClone: false });
    expect(host).toMatchObject({ clearCalls: 0, placeCalls: 0 });
  });

  it('fails closed before mutation for secondary audio or unsupported retime', async () => {
    const secondaryHost = new FakeHost();
    secondaryHost.secondaryAudio = 1;
    const secondary = await executeReinsertPairedPlanV2(secondaryHost, await requestFor([segment()]));
    expect(secondary).toMatchObject({ pass: false, phase: 'preflight' });
    expect(secondaryHost.clearCalls).toBe(0);

    const retimeHost = new FakeHost();
    const retimed = segment({ speedNumerator: 2, sourceOutTicks: '600', timelineEndTicks: '300' });
    const retime = await executeReinsertPairedPlanV2(retimeHost, await requestFor([retimed]));
    expect(retime).toMatchObject({ pass: false, phase: 'preflight' });
    expect(retimeHost.clearCalls).toBe(0);
  });

  it('marks the clone disposable and stops on the first A/V read-back mismatch', async () => {
    const host = new FakeHost();
    host.readbackOverride = { audioSourceInTicks: '0' };
    const result = await executeReinsertPairedPlanV2(host, await requestFor([segment()]));
    expect(result).toMatchObject({ pass: false, phase: 'place', placed: 1, disposableClone: true });
    expect(result.reasons.join(' ')).toContain('audio source-in');
  });

  it('reports exact residual target counts after clear and stops before placement', async () => {
    const host = new FakeHost();
    host.countsAfterClear = { video: 1, audio: 0 };
    const result = await executeReinsertPairedPlanV2(host, await requestFor([segment()]));
    expect(result).toMatchObject({
      pass: false,
      phase: 'clear',
      placed: 0,
      disposableClone: true,
      clearReadback: {
        targetClipCounts: { video: 1, audio: 0 },
        outOfScopeFingerprintMatched: true,
      },
    });
    expect(result.reasons).toEqual(['Target tracks still contain clips after clear: V=1/A=0.']);
    expect(host.placeCalls).toBe(0);
  });

  it('reports out-of-scope drift separately from target-track clearing', async () => {
    const host = new FakeHost();
    host.outOfScopeAfterClear = 'changed-outside-scope-fingerprint';
    const result = await executeReinsertPairedPlanV2(host, await requestFor([segment()]));
    expect(result).toMatchObject({
      pass: false,
      phase: 'clear',
      placed: 0,
      disposableClone: true,
      clearReadback: {
        targetClipCounts: { video: 0, audio: 0 },
        outOfScopeFingerprintMatched: false,
      },
    });
    expect(result.reasons).toEqual(['Out-of-scope content changed during clear.']);
    expect(host.placeCalls).toBe(0);
  });
});
