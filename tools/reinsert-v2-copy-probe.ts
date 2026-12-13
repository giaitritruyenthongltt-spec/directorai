/**
 * DEV-only, two-run Reinsert V2 proof on fresh sequence clones.
 *
 * The protected source is read-only. Every run performs:
 * source fingerprint -> fresh clone -> exact tick manifest -> guarded V2 call
 * -> eight-boundary read-back -> source invariant -> activate source -> delete clone.
 */
import WebSocket from 'ws';
import type { Project, Sequence } from '../packages/core/src/index.js';
import type { ReinsertPairedSegmentV2 } from '../packages/shared/src/index.js';
import {
  assessReinsertPairedPlanV2,
  createReinsertSegmentIdV2,
  REINSERT_V2_COPY_CONFIRM_TOKEN,
} from '../apps/server/src/reinsert-safety.js';
import {
  assessSandboxClone,
  sequenceFingerprint,
} from '../apps/server/src/mutation-sandbox-contract.js';

const URL = 'ws://127.0.0.1:7778';
const CONFIRM = '--confirm-reinsert-v2-copy-mutation';

interface RpcResponse {
  id?: number;
  result?: unknown;
  error?: { message?: string };
}

interface TimelineSegment {
  readonly projectItemId: string;
  readonly sourcePath: string;
  readonly sourceInTicks: string;
  readonly sourceOutTicks: string;
  readonly timelineStartTicks: string;
  readonly timelineEndTicks: string;
  readonly track: number;
  readonly itemIndex: number;
}

interface TimelineManifest {
  readonly sequenceId?: string;
  readonly ticksPerFrame?: string;
  readonly segments?: readonly TimelineSegment[];
  readonly errors?: readonly unknown[];
  readonly error?: string;
}

interface ReinsertReadback {
  readonly videoSourceInTicks: string;
  readonly videoSourceOutTicks: string;
  readonly audioSourceInTicks: string;
  readonly audioSourceOutTicks: string;
  readonly videoTimelineStartTicks: string;
  readonly videoTimelineEndTicks: string;
  readonly audioTimelineStartTicks: string;
  readonly audioTimelineEndTicks: string;
}

interface ReinsertResult {
  readonly pass?: boolean;
  readonly phase?: string;
  readonly planHash?: string;
  readonly placed?: number;
  readonly disposableClone?: boolean;
  readonly reasons?: readonly string[];
  readonly readbacks?: readonly ReinsertReadback[];
  readonly clearReadback?: {
    readonly targetClipCounts?: { readonly video?: number; readonly audio?: number };
    readonly outOfScopeFingerprintMatched?: boolean;
    readonly actionDiagnostics?: {
      readonly inputClipCounts?: { readonly video?: number; readonly audio?: number };
      readonly addedClipCounts?: { readonly video?: number; readonly audio?: number };
      readonly removalActionCount?: number;
      readonly transactionAccepted?: boolean;
    };
  } | null;
  readonly checkpointId?: string;
}

function argument(name: string): string {
  const prefix = `--${name}=`;
  const value = process.argv
    .find((entry) => entry.startsWith(prefix))
    ?.slice(prefix.length)
    .trim();
  if (!value) throw new Error(`Missing required argument: ${prefix}<value>`);
  return value;
}

function optionalIntegerArgument(name: string, fallback: number): number {
  const prefix = `--${name}=`;
  const raw = process.argv.find((entry) => entry.startsWith(prefix))?.slice(prefix.length).trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 15_000) {
    throw new Error(`${prefix}<value> must be an integer from 0 to 15000.`);
  }
  return value;
}

async function observationHold(milliseconds: number): Promise<void> {
  if (milliseconds <= 0) return;
  await new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

function normalizePath(value: string): string {
  return value
    .trim()
    .replace(/^\\\\\?\\/, '')
    .replace(/\\/g, '/')
    .toLowerCase();
}

function call<T>(ws: WebSocket, id: number, method: string, params: unknown = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 300_000);
    const handler = (raw: WebSocket.RawData): void => {
      const message = JSON.parse(raw.toString()) as RpcResponse;
      if (message.id !== id) return;
      ws.off('message', handler);
      clearTimeout(timer);
      if (message.error) reject(new Error(message.error.message ?? `${method} failed`));
      else resolve(message.result as T);
    };
    ws.on('message', handler);
    ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  });
}

function countTrack(sequence: Sequence, kind: 'video' | 'audio', index: number): number {
  return (
    sequence.tracks.find((track) => track.kind === kind && track.index === index)?.clips.length ?? 0
  );
}

function countSecondaryAudio(sequence: Sequence): number {
  return sequence.tracks
    .filter((track) => track.kind === 'audio' && track.index > 0)
    .reduce((count, track) => count + track.clips.length, 0);
}

function frameDelta(actual: string, expected: string, ticksPerFrame: string): string {
  const delta = BigInt(actual) - BigInt(expected);
  const frame = BigInt(ticksPerFrame);
  if (frame <= 0n || delta % frame !== 0n) throw new Error('Read-back delta is off-frame.');
  return (delta / frame).toString();
}

async function connect(): Promise<WebSocket> {
  const ws = new WebSocket(URL);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('DirectorAI connection timed out.')), 5_000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once('error', reject);
  });
  return ws;
}

async function main(): Promise<void> {
  if (!process.argv.includes(CONFIRM)) {
    throw new Error(`Missing explicit confirmation argument: ${CONFIRM}`);
  }
  if (process.env.DIRECTORAI_MUTATION_SANDBOX !== 'copy-only') {
    throw new Error('DIRECTORAI_MUTATION_SANDBOX must equal copy-only for this process.');
  }
  const sourceSequenceId = argument('source-sequence-id');
  const expectedProjectPath = argument('expected-project-path');
  const observeMs = optionalIntegerArgument('observe-ms', 0);
  const ws = await connect();
  let id = 1;

  try {
    const status = await call<{
      panelConnected?: boolean;
      adapterMode?: string;
      panelRuntime?: { channel?: string; sourceCommit?: string };
      serverRuntime?: { channel?: string; sourceCommit?: string };
    }>(ws, id++, '_control.status');
    if (
      !status.panelConnected ||
      status.adapterMode !== 'uxp' ||
      status.panelRuntime?.channel !== 'dev-d' ||
      status.serverRuntime?.channel !== 'dev-d' ||
      !status.panelRuntime.sourceCommit ||
      status.panelRuntime.sourceCommit !== status.serverRuntime.sourceCommit
    ) {
      throw new Error('D-live server/panel fingerprint is not safe for Reinsert V2.');
    }
    const capabilities = await call<{
      support?: { sandboxCopyReady?: boolean };
      mutationPerformed?: boolean;
    }>(ws, id++, '_control.capabilities');
    if (!capabilities.support?.sandboxCopyReady || capabilities.mutationPerformed !== false) {
      throw new Error('Live capability matrix does not permit mutation-on-copy.');
    }
    const project = await call<Project>(ws, id++, 'project.get');
    if (normalizePath(project.metadata.path) !== normalizePath(expectedProjectPath)) {
      throw new Error('Active project path is not the explicitly approved project.');
    }
    const active = await call<Sequence>(ws, id++, 'project.getActiveSequence');
    if (active.id !== sourceSequenceId) {
      throw new Error('The explicitly protected source sequence is not active.');
    }
    const sourceFingerprint = sequenceFingerprint(active, 'content');
    const initialSequences = await call<Sequence[]>(ws, id++, 'project.listSequences');
    const runs: Record<string, unknown>[] = [];

    for (let runNumber = 1; runNumber <= 2; runNumber++) {
      let clone: Sequence | null = null;
      let cleanupPass = false;
      try {
        const sourceBefore = (await call<Sequence[]>(ws, id++, 'project.listSequences')).find(
          (sequence) => sequence.id === sourceSequenceId
        );
        if (!sourceBefore || sequenceFingerprint(sourceBefore, 'content') !== sourceFingerprint) {
          throw new Error(`Run ${runNumber}: source fingerprint changed before cloning.`);
        }
        clone = await call<Sequence>(ws, id++, 'project.cloneSequence', {
          sequenceId: sourceSequenceId,
        });
        const cloneAssessment = assessSandboxClone(sourceBefore, clone);
        if (!cloneAssessment.pass) {
          throw new Error(
            `Run ${runNumber}: clone contract failed: ${cloneAssessment.reasons.join(' ')}`
          );
        }
        const activeClone = await call<Sequence>(ws, id++, 'project.getActiveSequence');
        if (activeClone.id !== clone.id) throw new Error(`Run ${runNumber}: clone is not active.`);
        if (
          countTrack(activeClone, 'video', 0) !== 1 ||
          countTrack(activeClone, 'audio', 0) !== 1
        ) {
          throw new Error(`Run ${runNumber}: V1/A1 must each contain exactly one paired clip.`);
        }
        if (countSecondaryAudio(activeClone) !== 0) {
          throw new Error(`Run ${runNumber}: secondary audio is not empty.`);
        }

        // DEV observability gate: leave the disposable clone visible before mutation so an
        // operator can verify the exact active timeline. Production/offline runs keep this at 0.
        await observationHold(observeMs);

        const manifest = await call<TimelineManifest>(ws, id++, 'recut.timelineSegments');
        if (manifest.error || manifest.errors?.length || manifest.sequenceId !== clone.id) {
          throw new Error(`Run ${runNumber}: exact timeline manifest failed.`);
        }
        if (!manifest.ticksPerFrame || !/^[1-9]\d*$/.test(manifest.ticksPerFrame)) {
          throw new Error(`Run ${runNumber}: sequence timebase is unavailable.`);
        }
        if (manifest.segments?.length !== 1) {
          throw new Error(`Run ${runNumber}: expected exactly one video segment.`);
        }
        const source = manifest.segments[0]!;
        if (
          !source.projectItemId ||
          !source.sourcePath ||
          source.track !== 0 ||
          source.itemIndex !== 0
        ) {
          throw new Error(`Run ${runNumber}: stable source identity is incomplete.`);
        }
        const base = {
          sequenceId: clone.id,
          projectItemId: source.projectItemId,
          sourcePath: source.sourcePath,
          sourceItemIndex: source.itemIndex,
          videoTrack: 0,
          audioTrack: 0,
          sourceInTicks: source.sourceInTicks,
          sourceOutTicks: source.sourceOutTicks,
          speedNumerator: 1,
          speedDenominator: 1,
          enabled: true,
          operation: 'keep' as const,
        };
        const segment: ReinsertPairedSegmentV2 = {
          ...base,
          segmentId: createReinsertSegmentIdV2(base),
          timelineStartTicks: source.timelineStartTicks,
          timelineEndTicks: source.timelineEndTicks,
          expectedPreviousSegmentId: null,
          expectedNextSegmentId: null,
        };
        const context = {
          sequenceId: clone.id,
          ticksPerFrame: manifest.ticksPerFrame,
          secondaryAudioClipCount: 0,
        };
        const assessment = assessReinsertPairedPlanV2([segment], context);
        if (!assessment.pass) {
          throw new Error(`Run ${runNumber}: plan rejected: ${assessment.reasons.join(' ')}`);
        }
        const request = {
          expectedProjectPath,
          approvedPlanHash: assessment.planHash,
          copyOnly: true as const,
          expectedInitialTargetClipCounts: { video: 1, audio: 1 },
          context,
          segments: [segment],
        };
        const result = await call<ReinsertResult>(ws, id++, 'sandbox.reinsertV2', {
          confirmToken: REINSERT_V2_COPY_CONFIRM_TOKEN,
          copyOnly: true,
          sourceSequenceId,
          cloneSequenceId: clone.id,
          request,
        });
        // Hold the post-mutation/read-back state before validation or clone cleanup. This makes
        // a failed clear/reinsert visible without weakening the fail-closed cleanup contract.
        await observationHold(observeMs);
        if (
          result.pass !== true ||
          result.phase !== 'complete' ||
          result.placed !== 1 ||
          result.planHash !== assessment.planHash ||
          result.disposableClone !== false ||
          !result.checkpointId ||
          result.readbacks?.length !== 1
        ) {
          throw new Error(
            `Run ${runNumber}: UXP executor did not complete exactly: ${(result.reasons ?? []).join(' ')} ` +
              `clearReadback=${JSON.stringify(result.clearReadback ?? null)}`
          );
        }
        const readback = result.readbacks[0]!;
        const deltas = {
          videoSourceIn: frameDelta(
            readback.videoSourceInTicks,
            segment.sourceInTicks,
            context.ticksPerFrame
          ),
          videoSourceOut: frameDelta(
            readback.videoSourceOutTicks,
            segment.sourceOutTicks,
            context.ticksPerFrame
          ),
          audioSourceIn: frameDelta(
            readback.audioSourceInTicks,
            segment.sourceInTicks,
            context.ticksPerFrame
          ),
          audioSourceOut: frameDelta(
            readback.audioSourceOutTicks,
            segment.sourceOutTicks,
            context.ticksPerFrame
          ),
          videoTimelineStart: frameDelta(
            readback.videoTimelineStartTicks,
            segment.timelineStartTicks,
            context.ticksPerFrame
          ),
          videoTimelineEnd: frameDelta(
            readback.videoTimelineEndTicks,
            segment.timelineEndTicks,
            context.ticksPerFrame
          ),
          audioTimelineStart: frameDelta(
            readback.audioTimelineStartTicks,
            segment.timelineStartTicks,
            context.ticksPerFrame
          ),
          audioTimelineEnd: frameDelta(
            readback.audioTimelineEndTicks,
            segment.timelineEndTicks,
            context.ticksPerFrame
          ),
        };
        if (Object.values(deltas).some((value) => value !== '0')) {
          throw new Error(`Run ${runNumber}: a read-back boundary differs by one or more frames.`);
        }
        const postManifest = await call<TimelineManifest>(ws, id++, 'recut.timelineSegments');
        const post = postManifest.segments?.[0];
        if (
          postManifest.sequenceId !== clone.id ||
          postManifest.segments?.length !== 1 ||
          !post ||
          post.projectItemId !== segment.projectItemId ||
          normalizePath(post.sourcePath) !== normalizePath(segment.sourcePath) ||
          post.sourceInTicks !== segment.sourceInTicks ||
          post.sourceOutTicks !== segment.sourceOutTicks ||
          post.timelineStartTicks !== segment.timelineStartTicks ||
          post.timelineEndTicks !== segment.timelineEndTicks
        ) {
          throw new Error(`Run ${runNumber}: independent video manifest read-back failed.`);
        }
        const sourceDuring = (await call<Sequence[]>(ws, id++, 'project.listSequences')).find(
          (sequence) => sequence.id === sourceSequenceId
        );
        if (!sourceDuring || sequenceFingerprint(sourceDuring, 'content') !== sourceFingerprint) {
          throw new Error(`Run ${runNumber}: protected source changed during clone mutation.`);
        }

        await call(ws, id++, 'project.setActiveSequence', { sequenceId: sourceSequenceId });
        await call(ws, id++, 'project.deleteSequence', { sequenceId: clone.id });
        const sequencesAfter = await call<Sequence[]>(ws, id++, 'project.listSequences');
        const activeSource = await call<Sequence>(ws, id++, 'project.getActiveSequence');
        cleanupPass =
          activeSource.id === sourceSequenceId &&
          sequenceFingerprint(activeSource, 'content') === sourceFingerprint &&
          sequencesAfter.length === initialSequences.length &&
          !sequencesAfter.some((sequence) => sequence.id === clone!.id);
        if (!cleanupPass)
          throw new Error(`Run ${runNumber}: clone cleanup or source invariant failed.`);
        runs.push({
          runNumber,
          pass: true,
          cloneIsolated: true,
          checkpointCreated: true,
          planHashVerified: true,
          exactBoundaryFrameDeltas: deltas,
          independentVideoManifestVerified: true,
          pairedAudioReadbackVerified: true,
          sourceInvariant: true,
          cloneCleanupVerified: true,
        });
      } finally {
        if (!cleanupPass && clone) {
          try {
            await call(ws, id++, 'project.setActiveSequence', { sequenceId: sourceSequenceId });
            await call(ws, id++, 'project.deleteSequence', { sequenceId: clone.id });
          } catch {
            // Leave only the exact disposable clone for inspection if safe cleanup itself fails.
          }
        }
      }
    }

    process.stdout.write(
      JSON.stringify({
        schemaVersion: 1,
        pass: true,
        runtimeCommit: status.serverRuntime.sourceCommit,
        runCount: runs.length,
        allBoundaryFrameDeltasZero: runs.every((run) =>
          Object.values(run.exactBoundaryFrameDeltas as Record<string, string>).every(
            (value) => value === '0'
          )
        ),
        sourceInvariant: true,
        cloneCleanupVerified: true,
        productionMutationEnabled: false,
        observableMode: observeMs > 0,
        observeMs,
        runs,
      })
    );
  } finally {
    ws.close();
  }
}

main().catch((error) => {
  process.stderr.write(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
