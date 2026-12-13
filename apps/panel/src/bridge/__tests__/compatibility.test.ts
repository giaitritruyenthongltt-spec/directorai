import { describe, expect, it } from 'vitest';
import { assessPremiereCompatibility, isPremiereAtLeast } from '../compatibility.js';

const completeFeatures = {
  'project.getActiveProject': true,
  'project.getActiveSequence': true,
  'project.setActiveSequence': true,
  'project.lockedAccess': true,
  'project.executeTransaction': true,
  'project.deleteSequence': true,
  'sequence.getVideoTrackCount': true,
  'sequence.getAudioTrackCount': true,
  'sequence.getVideoTrack': true,
  'sequence.getAudioTrack': true,
  'track.getTrackItems': true,
  'trackItem.getProjectItem': true,
  'sequence.getTimebase': true,
  'sequence.getSelection': true,
  'sequence.setSelection': true,
  'sequence.createCloneAction': true,
  'selection.getTrackItems': true,
  'projectItem.getColorLabelIndex': true,
  'projectItem.createSetColorLabelAction': true,
  'trackItem.createSetNameAction': true,
};

describe('Premiere compatibility contract', () => {
  it('recognizes the 26.3 setSelection contract change', () => {
    expect(isPremiereAtLeast('26.0.0', 26, 3)).toBe(false);
    expect(isPremiereAtLeast('26.3.1', 26, 3)).toBe(true);
    expect(isPremiereAtLeast('unknown', 26, 3)).toBeNull();
  });

  it('accepts the documented ProjectItem color-label owner on 26.0', () => {
    const result = assessPremiereCompatibility({
      hostVersion: '26.0.0',
      uxpVersion: 'uxp-8.1.0-local',
      features: completeFeatures,
    });
    expect(result.support).toMatchObject({
      readInventory: true,
      selectionRead: true,
      selectionWrite: true,
      selectionSetContract: 'async-promise-boolean',
      projectItemColorLabelRead: true,
      projectItemColorLabelWrite: true,
      trackItemColorLabelExpected: false,
      transactionWrite: true,
      sequenceClone: true,
      sequenceDelete: true,
      trackItemRename: true,
      sandboxCopyReady: true,
    });
    expect(result.gaps).toEqual([]);
  });

  it('fails loud when a required read or color-label action is missing', () => {
    const result = assessPremiereCompatibility({
      hostVersion: '26.3.0',
      uxpVersion: 'uxp-8.1.0-local',
      features: {
        ...completeFeatures,
        'sequence.getTimebase': false,
        'projectItem.createSetColorLabelAction': false,
        'sequence.createCloneAction': false,
      },
    });
    expect(result.support.readInventory).toBe(false);
    expect(result.support.projectItemColorLabelWrite).toBe(false);
    expect(result.support.selectionSetContract).toBe('sync-boolean');
    expect(result.support.sandboxCopyReady).toBe(false);
    expect(result.gaps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ capability: 'sequence.getTimebase', severity: 'block-read' }),
        expect.objectContaining({
          capability: 'projectItem.createSetColorLabelAction',
          severity: 'block-write',
        }),
        expect.objectContaining({ capability: 'sequence.clone', severity: 'block-write' }),
      ])
    );
  });
});
