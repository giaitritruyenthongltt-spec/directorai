import { describe, expect, it } from 'vitest';
import {
  assertReinsertOperationSafe,
  assessReinsertPairedPlanV2,
  assessReinsertSourceManifest,
  createReinsertSegmentIdV2,
  REINSERT_INCIDENT_CODE,
  type ReinsertPairedSegmentV2,
  type ReinsertOperation,
} from '../reinsert-safety.js';

describe('legacy reinsert P0 safety gate', () => {
  const blocked: ReinsertOperation[] = [
    'auto.buildCut',
    'auto.trimDead',
    'auto.reorderByStory',
  ];

  it.each(blocked)('fails closed for %s before any panel write', (operation) => {
    expect(() => assertReinsertOperationSafe(operation)).toThrow(REINSERT_INCIDENT_CODE);
  });

  it('requires stable tick identity and rejects same-track overlap', () => {
    const base = {
      projectItemId: 'project-item-1',
      sourcePath: 'D:/fixture/shot.mp4',
      sourceInTicks: '0',
      sourceOutTicks: '100',
      timelineStartTicks: '0',
      timelineEndTicks: '100',
      track: 0,
      itemIndex: 0,
    };
    expect(assessReinsertSourceManifest([base])).toMatchObject({
      pass: true,
      segmentCount: 1,
    });
    expect(
      assessReinsertSourceManifest([
        base,
        {
          ...base,
          sourceInTicks: '100',
          sourceOutTicks: '200',
          timelineStartTicks: '50',
          timelineEndTicks: '150',
          itemIndex: 1,
        },
      ])
    ).toMatchObject({ pass: false, sameTrackOverlapCount: 1 });
  });
});

describe('paired TickTime reinsert V2 contract', () => {
  const sequenceId = 'sequence-clean-copy';
  const ticksPerFrame = '100';

  function segment(
    input: Partial<ReinsertPairedSegmentV2> &
      Pick<ReinsertPairedSegmentV2, 'sourceItemIndex' | 'sourceInTicks' | 'sourceOutTicks'>
  ): ReinsertPairedSegmentV2 {
    const base = {
      sequenceId,
      projectItemId: 'project-item-1',
      sourcePath: 'D:/fixture/shot.mp4',
      sourceItemIndex: input.sourceItemIndex,
      videoTrack: 0,
      audioTrack: 0,
      sourceInTicks: input.sourceInTicks,
      sourceOutTicks: input.sourceOutTicks,
      speedNumerator: 1,
      speedDenominator: 1,
      enabled: true,
      operation: 'trim' as const,
    };
    return {
      ...base,
      segmentId: createReinsertSegmentIdV2(base),
      timelineStartTicks: '0',
      timelineEndTicks: String(BigInt(input.sourceOutTicks) - BigInt(input.sourceInTicks)),
      expectedPreviousSegmentId: null,
      expectedNextSegmentId: null,
      ...input,
    };
  }

  it('accepts a frame-aligned paired A/V plan and returns a stable hash', () => {
    const first = segment({ sourceItemIndex: 0, sourceInTicks: '0', sourceOutTicks: '300' });
    const secondBase = segment({
      sourceItemIndex: 1,
      sourceInTicks: '300',
      sourceOutTicks: '500',
      timelineStartTicks: '300',
      timelineEndTicks: '500',
    });
    const second = { ...secondBase, expectedPreviousSegmentId: first.segmentId };
    const linkedFirst = { ...first, expectedNextSegmentId: second.segmentId };
    const context = { sequenceId, ticksPerFrame, secondaryAudioClipCount: 0 };
    const assessment = assessReinsertPairedPlanV2([linkedFirst, second], context);
    expect(assessment).toMatchObject({
      pass: true,
      segmentCount: 2,
      durationMismatchCount: 0,
      offFrameBoundaryCount: 0,
      adjacencyMismatchCount: 0,
      secondaryAudioBlocked: false,
    });
    expect(assessment.planHash).toHaveLength(64);
    expect(assessReinsertPairedPlanV2([second, linkedFirst], context).planHash).toBe(
      assessment.planHash
    );
  });

  it('rejects off-frame ranges, wrong speed duration, overlap and adjacency drift', () => {
    const first = segment({
      sourceItemIndex: 0,
      sourceInTicks: '0',
      sourceOutTicks: '300',
      timelineEndTicks: '200',
      speedNumerator: 1,
      speedDenominator: 1,
      expectedNextSegmentId: 'wrong-next',
    });
    const second = segment({
      sourceItemIndex: 1,
      sourceInTicks: '301',
      sourceOutTicks: '501',
      timelineStartTicks: '100',
      timelineEndTicks: '300',
    });
    expect(
      assessReinsertPairedPlanV2([first, second], {
        sequenceId,
        ticksPerFrame,
        secondaryAudioClipCount: 0,
      })
    ).toMatchObject({
      pass: false,
      durationMismatchCount: 1,
      offFrameBoundaryCount: 2,
      sameTrackOverlapCount: 1,
      adjacencyMismatchCount: 2,
    });
  });

  it('fails closed when secondary audio has content or stable identity changes', () => {
    const valid = segment({ sourceItemIndex: 0, sourceInTicks: '0', sourceOutTicks: '300' });
    const changed = { ...valid, projectItemId: 'different-with-stale-segment-id' };
    expect(
      assessReinsertPairedPlanV2([changed], {
        sequenceId,
        ticksPerFrame,
        secondaryAudioClipCount: 2,
      })
    ).toMatchObject({
      pass: false,
      invalidIdentityCount: 1,
      secondaryAudioBlocked: true,
    });
  });

  it.each([
    { numerator: 2, denominator: 1, timelineEnd: '200' },
    { numerator: 1, denominator: 2, timelineEnd: '800' },
  ])('validates exact rational speed %#', ({ numerator, denominator, timelineEnd }) => {
    const fastOrSlow = segment({
      sourceItemIndex: 0,
      sourceInTicks: '0',
      sourceOutTicks: '400',
      timelineEndTicks: timelineEnd,
      speedNumerator: numerator,
      speedDenominator: denominator,
    });
    expect(
      assessReinsertPairedPlanV2([fastOrSlow], {
        sequenceId,
        ticksPerFrame,
        secondaryAudioClipCount: 0,
      })
    ).toMatchObject({ pass: true, durationMismatchCount: 0 });
  });
});
