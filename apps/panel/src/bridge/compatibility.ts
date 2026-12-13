export interface PremiereCompatibilityInput {
  readonly hostVersion: string;
  readonly uxpVersion: string;
  readonly features: Readonly<Record<string, boolean>>;
}

export interface CapabilityGap {
  readonly capability: string;
  readonly severity: 'block-read' | 'block-write' | 'optional';
  readonly message: string;
}

const REQUIRED_READ = [
  'project.getActiveProject',
  'project.getActiveSequence',
  'sequence.getVideoTrackCount',
  'sequence.getAudioTrackCount',
  'sequence.getVideoTrack',
  'sequence.getAudioTrack',
  'track.getTrackItems',
  'trackItem.getProjectItem',
  'sequence.getTimebase',
] as const;

function versionParts(raw: string): [number, number, number] | null {
  const match = raw.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

export function isPremiereAtLeast(raw: string, major: number, minor: number): boolean | null {
  const value = versionParts(raw);
  if (!value) return null;
  return value[0] > major || (value[0] === major && value[1] >= minor);
}

export function assessPremiereCompatibility(input: PremiereCompatibilityInput): {
  readonly schemaVersion: 1;
  readonly hostVersion: string;
  readonly uxpVersion: string;
  readonly features: Readonly<Record<string, boolean>>;
  readonly support: {
    readonly readInventory: boolean;
    readonly selectionRead: boolean;
    readonly selectionWrite: boolean;
    readonly selectionSetContract: 'async-promise-boolean' | 'sync-boolean' | 'unknown';
    readonly projectItemColorLabelRead: boolean;
    readonly projectItemColorLabelWrite: boolean;
    readonly trackItemColorLabelExpected: false;
    readonly transactionWrite: boolean;
    readonly sequenceClone: boolean;
    readonly sequenceDelete: boolean;
    readonly trackItemRename: boolean;
    readonly sandboxCopyReady: boolean;
  };
  readonly gaps: readonly CapabilityGap[];
} {
  const has = (name: string): boolean => input.features[name] === true;
  const gaps: CapabilityGap[] = [];
  for (const capability of REQUIRED_READ) {
    if (!has(capability)) {
      gaps.push({ capability, severity: 'block-read', message: 'Required read API is missing.' });
    }
  }

  const selectionRead = has('sequence.getSelection') && has('selection.getTrackItems');
  if (!selectionRead) {
    gaps.push({
      capability: 'sequence.selection.read',
      severity: 'block-read',
      message: 'Selection cannot be inventoried safely.',
    });
  }
  const selectionWrite = has('sequence.setSelection');
  if (!selectionWrite) {
    gaps.push({
      capability: 'sequence.setSelection',
      severity: 'block-write',
      message: 'Selection write must remain disabled.',
    });
  }

  const projectItemColorLabelRead = has('projectItem.getColorLabelIndex');
  const projectItemColorLabelWrite = has('projectItem.createSetColorLabelAction');
  if (!projectItemColorLabelRead) {
    gaps.push({
      capability: 'projectItem.getColorLabelIndex',
      severity: 'block-read',
      message: 'Project-item color labels cannot be verified.',
    });
  }
  if (!projectItemColorLabelWrite) {
    gaps.push({
      capability: 'projectItem.createSetColorLabelAction',
      severity: 'block-write',
      message: 'Color-label mutation must remain disabled.',
    });
  }

  const transactionWrite = has('project.lockedAccess') && has('project.executeTransaction');
  const sequenceClone = has('sequence.createCloneAction') && has('project.setActiveSequence');
  const sequenceDelete = has('project.deleteSequence');
  const trackItemRename = has('trackItem.createSetNameAction');
  if (!transactionWrite) {
    gaps.push({
      capability: 'project.transaction.write',
      severity: 'block-write',
      message: 'Mutation must remain disabled without lockedAccess + executeTransaction.',
    });
  }
  if (!sequenceClone) {
    gaps.push({
      capability: 'sequence.clone',
      severity: 'block-write',
      message: 'Mutation-on-copy cannot create and activate an isolated sequence.',
    });
  }
  if (!sequenceDelete) {
    gaps.push({
      capability: 'project.deleteSequence',
      severity: 'block-write',
      message: 'Sandbox clone cannot be cleaned up safely.',
    });
  }
  if (!trackItemRename) {
    gaps.push({
      capability: 'trackItem.createSetNameAction',
      severity: 'block-write',
      message: 'The reversible one-clip rename probe is unavailable.',
    });
  }

  const is263 = isPremiereAtLeast(input.hostVersion, 26, 3);
  return {
    schemaVersion: 1,
    hostVersion: input.hostVersion,
    uxpVersion: input.uxpVersion,
    features: input.features,
    support: {
      readInventory: REQUIRED_READ.every(has),
      selectionRead,
      selectionWrite,
      selectionSetContract:
        is263 === null ? 'unknown' : is263 ? 'sync-boolean' : 'async-promise-boolean',
      projectItemColorLabelRead,
      projectItemColorLabelWrite,
      trackItemColorLabelExpected: false,
      transactionWrite,
      sequenceClone,
      sequenceDelete,
      trackItemRename,
      sandboxCopyReady: transactionWrite && sequenceClone && sequenceDelete && trackItemRename,
    },
    gaps,
  };
}
