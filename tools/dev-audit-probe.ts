import { ReadonlyRpcClient, type ControlStatus } from '../apps/server/src/readonly-mcp-bridge.js';

interface SequenceLike {
  id?: string;
  duration?: number;
  settings?: { frameRate?: { numerator?: number; denominator?: number } };
  tracks?: Array<{ clips?: unknown[] }>;
  markers?: unknown[];
}

function countCollection(value: unknown, keys: string[]): number {
  if (Array.isArray(value)) return value.length;
  if (!value || typeof value !== 'object') return 0;
  for (const key of keys) {
    const candidate = (value as Record<string, unknown>)[key];
    if (Array.isArray(candidate)) return candidate.length;
  }
  return 0;
}

function snapshot(sequence: SequenceLike): Record<string, unknown> {
  const tracks = Array.isArray(sequence.tracks) ? sequence.tracks : [];
  return {
    sequenceId: sequence.id ?? null,
    duration: sequence.duration ?? null,
    frameRate: sequence.settings?.frameRate ?? null,
    trackCount: tracks.length,
    clipCount: tracks.reduce((sum, track) => sum + (track.clips?.length ?? 0), 0),
    markerCount: sequence.markers?.length ?? 0,
  };
}

async function main(): Promise<void> {
  const expectedCommit = process.env.DIRECTORAI_SOURCE_COMMIT;
  const expectedChannel = process.env.DIRECTORAI_RUNTIME_CHANNEL ?? 'dev-d';
  if (!expectedCommit) throw new Error('DIRECTORAI_SOURCE_COMMIT is required.');

  const client = new ReadonlyRpcClient();
  const status = await client.call<ControlStatus>('_control.status');
  if (!status.ok || !status.panelConnected || status.adapterMode !== 'uxp') {
    throw new Error('Real Premiere UXP is not connected.');
  }
  if (status.readOnlyInventoryMutationEnabled !== false) {
    throw new Error('Read-only inventory mutation guard is not false.');
  }
  if (
    status.serverRuntime.channel !== expectedChannel ||
    status.serverRuntime.sourceCommit !== expectedCommit
  ) {
    throw new Error('Server runtime fingerprint does not match the audited D source.');
  }
  if (
    status.panelRuntime?.channel !== expectedChannel ||
    status.panelRuntime.sourceCommit !== expectedCommit
  ) {
    throw new Error('UXP panel fingerprint does not match the audited D source.');
  }

  const project = await client.call<Record<string, unknown>>('project.get');
  const capabilities = await client.call<{
    support?: {
      readInventory?: boolean;
      selectionRead?: boolean;
      projectItemColorLabelRead?: boolean;
      projectItemColorLabelWrite?: boolean;
      selectionSetContract?: string;
      sandboxCopyReady?: boolean;
    };
    mutationPerformed?: boolean;
    gaps?: unknown[];
  }>('_control.capabilities');
  if (
    capabilities.mutationPerformed !== false ||
    capabilities.support?.readInventory !== true ||
    capabilities.support.selectionRead !== true ||
    capabilities.support.projectItemColorLabelRead !== true ||
    capabilities.support.projectItemColorLabelWrite !== true ||
    capabilities.support.sandboxCopyReady !== true
  ) {
    throw new Error('Premiere compatibility matrix did not pass required read/color checks.');
  }
  const utf8Sample = 'Cảnh bắn súng — nhân vật nói: “Tiến lên!” 🎬';
  const utf8 = await client.call<{ text?: unknown; mutationPerformed?: unknown }>(
    '_control.echoUtf8',
    { text: utf8Sample }
  );
  if (utf8.text !== utf8Sample || utf8.mutationPerformed !== false) {
    throw new Error('UTF-8 live round-trip failed.');
  }
  const before = await client.call<SequenceLike>('project.getActiveSequence');
  if (!before?.id) throw new Error('No active Premiere sequence.');
  const clips = await client.call('timeline.listClips', { sequenceId: before.id });
  const tracks = await client.call('tracks.list', { sequenceId: before.id });
  const markers = await client.call('marker.list', { sequenceId: before.id });
  const after = await client.call<SequenceLike>('project.getActiveSequence');
  const beforeSnapshot = snapshot(before);
  const afterSnapshot = snapshot(after);
  if (JSON.stringify(beforeSnapshot) !== JSON.stringify(afterSnapshot)) {
    throw new Error('Read-only audit changed the active sequence snapshot.');
  }

  process.stdout.write(
    JSON.stringify({
      pass: true,
      status,
      inventory: {
        projectReadable: Boolean(project && typeof project === 'object'),
        sequence: beforeSnapshot,
        clipResultCount: countCollection(clips, ['clips', 'items']),
        trackResultCount: countCollection(tracks, ['tracks', 'items']),
        markerResultCount: countCollection(markers, ['markers', 'items']),
      },
      mutationInvariant: true,
      compatibility: {
        pass: true,
        selectionSetContract: capabilities.support.selectionSetContract,
        sandboxCopyReady: capabilities.support.sandboxCopyReady,
        gapCount: capabilities.gaps?.length ?? 0,
      },
      utf8RoundTrip: { pass: true, textMatched: true, mutationPerformed: false },
    })
  );
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
