import { describe, expect, it } from 'vitest';
import { MockPremiereAdapter } from '@directorai/premiere-adapter';
import {
  assessRenameRoundTrip,
  assessSandboxClone,
  assessSequenceTemporalIntegrity,
  sequenceFingerprint,
} from '../mutation-sandbox-contract.js';
import type { Sequence } from '@directorai/core';

describe('mutation-on-copy contract', () => {
  it('rejects an exact clone when both source and clone contain the same A/V corruption', () => {
    const corrupt = {
      id: 'source',
      name: 'source',
      duration: 20,
      settings: {
        width: 1920,
        height: 1080,
        frameRate: { numerator: 30, denominator: 1 },
        sampleRate: 48_000,
      },
      markers: [],
      tracks: [
        {
          id: 'video-0',
          index: 0,
          kind: 'video',
          name: 'V1',
          muted: false,
          locked: false,
          clips: [
            {
              id: 'v1',
              name: 'shot',
              kind: 'video',
              trackId: 'video-0',
              timelineRange: { start: 0, end: 10 },
              sourceRange: { start: 0, end: 5 },
              source: { path: 'D:\\fixture\\shot.mp4', duration: 20, hasVideo: true, hasAudio: false },
              effects: [],
              enabled: true,
            },
            {
              id: 'v2',
              name: 'shot',
              kind: 'video',
              trackId: 'video-0',
              timelineRange: { start: 5, end: 15 },
              sourceRange: { start: 5, end: 10 },
              source: { path: 'D:\\fixture\\shot.mp4', duration: 20, hasVideo: true, hasAudio: false },
              effects: [],
              enabled: true,
            },
          ],
        },
        {
          id: 'audio-0',
          index: 0,
          kind: 'audio',
          name: 'A1',
          muted: false,
          locked: false,
          clips: [
            {
              id: 'a1',
              name: 'shot',
              kind: 'audio',
              trackId: 'audio-0',
              timelineRange: { start: 0, end: 5 },
              sourceRange: { start: 0, end: 5 },
              source: { path: 'D:\\fixture\\shot.mp4', duration: 20, hasVideo: false, hasAudio: true },
              effects: [],
              enabled: true,
            },
            {
              id: 'a2',
              name: 'shot',
              kind: 'audio',
              trackId: 'audio-0',
              timelineRange: { start: 5, end: 10 },
              sourceRange: { start: 0, end: 5 },
              source: { path: 'D:\\fixture\\shot.mp4', duration: 20, hasVideo: false, hasAudio: true },
              effects: [],
              enabled: true,
            },
          ],
        },
      ],
    } as Sequence;
    const clone = { ...corrupt, id: 'clone' } as Sequence;

    expect(assessSequenceTemporalIntegrity(corrupt)).toMatchObject({
      pass: false,
      sameTrackOverlaps: 1,
      avRangeMismatches: 2,
    });
    expect(assessSandboxClone(corrupt, clone).reasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Source sequence baseline is not temporally safe'),
        expect.stringContaining('Target clone baseline is not temporally safe'),
      ])
    );
  });

  it('rejects an otherwise exact clone when no safe probe clip exists', async () => {
    const adapter = new MockPremiereAdapter();
    const source = await adapter.getActiveSequence();
    expect(source).not.toBeNull();
    const clone = await adapter.cloneSequence(source!.id);
    expect(assessSandboxClone(source!, clone)).toMatchObject({ pass: false, clipCount: 0 });

    // An empty clone is intentionally rejected until it has a safe probe target.
    expect(assessSandboxClone(source!, clone).reasons).toContain(
      'Sandbox clone has no clip to probe.'
    );
  });

  it('verifies one-clip rename, structural invariance and exact inverse rollback', async () => {
    const adapter = new MockPremiereAdapter();
    const source = await adapter.getActiveSequence();
    await adapter.importFile({ path: 'D:\\fixture\\shot.mp4' });
    const sourceBefore = (await adapter.listSequences()).find((sequence) => sequence.id === source!.id)!;
    const clone = await adapter.cloneSequence(source!.id);
    const initial = await adapter.getActiveSequence();
    const target = initial!.tracks.flatMap((track) => track.clips)[0]!;
    const renamed = `DAI_SANDBOX_${target.name}`;
    await adapter.renameClip(target.id, renamed, clone.id);
    const mutated = await adapter.getActiveSequence();
    const sourceDuringMutation = (await adapter.listSequences()).find(
      (sequence) => sequence.id === source!.id
    )!;
    await adapter.renameClip(target.id, target.name, clone.id);
    const restored = await adapter.getActiveSequence();

    expect(assessSandboxClone(await adapter.listSequences().then((all) => all[0]!), clone).pass).toBe(
      true
    );
    expect(
      assessRenameRoundTrip({
        before: initial!,
        mutated: mutated!,
        restored: restored!,
        targetClipId: target.id,
        expectedMutatedName: renamed,
      })
    ).toMatchObject({
      pass: true,
      mutationObserved: true,
      structuralInvariant: true,
      rollbackExact: true,
    });
    expect(sequenceFingerprint(restored!)).toBe(sequenceFingerprint(initial!));
    expect(sequenceFingerprint(sourceDuringMutation)).toBe(sequenceFingerprint(sourceBefore));
  });

  it('refuses deleting the active clone and permits exact cleanup after switching back', async () => {
    const adapter = new MockPremiereAdapter();
    const source = await adapter.getActiveSequence();
    const clone = await adapter.cloneSequence(source!.id);
    await expect(adapter.deleteSequence(clone.id)).rejects.toThrow(/active sequence/i);
    await adapter.setActiveSequence(source!.id);
    await expect(adapter.deleteSequence(clone.id)).resolves.toBeUndefined();
    expect((await adapter.listSequences()).some((sequence) => sequence.id === clone.id)).toBe(false);
  });
});
