/**
 * DEV-only reversible mutation-on-copy probe.
 *
 * Preconditions are intentionally redundant. The script refuses to run unless
 * both an explicit CLI phrase and a process-local environment mode are present.
 * It never mutates the source sequence: clone -> checkpoint -> rename/read-back
 * -> inverse rename/read-back -> switch to source -> delete exact clone.
 */
import WebSocket from 'ws';
import { execFile } from 'node:child_process';
import type { Clip, Sequence } from '@directorai/core';
import {
  assessRenameRoundTrip,
  assessSandboxClone,
  sequenceFingerprint,
} from '../apps/server/src/mutation-sandbox-contract.js';

const URL = 'ws://127.0.0.1:7778';
const CONFIRM = '--confirm-copy-mutation';
const NATIVE_UNDO_CONFIRM = '--confirm-native-undo-on-copy';
const NATIVE_UNDO_TOKEN = 'DIRECTORAI_NATIVE_UNDO_ON_ACTIVE_CLONE';

interface RpcResponse {
  id?: number;
  result?: unknown;
  error?: { message?: string };
}

function call<T>(ws: WebSocket, id: number, method: string, params: unknown = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 120_000);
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

function allClips(sequence: Sequence): Clip[] {
  return sequence.tracks.flatMap((track) => track.clips);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function invokeNativeUndoHelper(): Promise<void> {
  const helper = process.env.DIRECTORAI_NATIVE_UNDO_HELPER;
  if (!helper) throw new Error('DIRECTORAI_NATIVE_UNDO_HELPER is required.');
  return new Promise<void>((resolve, reject) => {
    execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        helper,
        '-ConfirmToken',
        NATIVE_UNDO_TOKEN,
      ],
      { windowsHide: true, timeout: 15_000 },
      (error) => {
        if (error) reject(new Error('Semantic native Undo helper failed.'));
        else resolve();
      }
    );
  });
}

async function main(): Promise<void> {
  const nativeUndoRequested = process.argv.includes(NATIVE_UNDO_CONFIRM);
  if (!process.argv.includes(CONFIRM)) {
    throw new Error(`Missing explicit confirmation argument: ${CONFIRM}`);
  }
  if (process.env.DIRECTORAI_MUTATION_SANDBOX !== 'copy-only') {
    throw new Error('DIRECTORAI_MUTATION_SANDBOX must equal copy-only for this process.');
  }
  if (nativeUndoRequested && process.env.DIRECTORAI_NATIVE_UNDO_SANDBOX !== 'copy-only') {
    throw new Error('DIRECTORAI_NATIVE_UNDO_SANDBOX must equal copy-only for native Undo.');
  }

  const ws = new WebSocket(URL);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('DirectorAI server connection timed out')),
      5_000
    );
    ws.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once('error', reject);
  });

  let id = 1;
  let source: Sequence | null = null;
  let clone: Sequence | null = null;
  let target: Clip | null = null;
  let originalName: string | null = null;
  let renamed = false;
  let cleanupPass = false;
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
      status.panelRuntime.sourceCommit !== status.serverRuntime.sourceCommit
    ) {
      throw new Error('D-live server/panel fingerprint is not safe for mutation probe.');
    }
    const capabilities = await call<{
      support?: { sandboxCopyReady?: boolean };
      mutationPerformed?: boolean;
    }>(ws, id++, '_control.capabilities');
    if (!capabilities.support?.sandboxCopyReady || capabilities.mutationPerformed !== false) {
      throw new Error('Live capability matrix does not permit mutation-on-copy.');
    }

    source = await call<Sequence>(ws, id++, 'project.getActiveSequence');
    if (!source?.id || allClips(source).length < 1)
      throw new Error('Source sequence has no probe clip.');
    const initialSequences = await call<Sequence[]>(ws, id++, 'project.listSequences');
    const sourceFingerprint = sequenceFingerprint(source, 'content');

    clone = await call<Sequence>(ws, id++, 'project.cloneSequence', { sequenceId: source.id });
    const cloneAssessment = assessSandboxClone(source, clone);
    if (!cloneAssessment.pass) {
      throw new Error(`Clone contract failed: ${cloneAssessment.reasons.join(' ')}`);
    }
    const activeClone = await call<Sequence>(ws, id++, 'project.getActiveSequence');
    if (activeClone.id !== clone.id) throw new Error('New clone is not the active sequence.');

    const checkpoint = await call<{ id?: string }>(ws, id++, 'checkpoint.snapshot', {
      label: 'mutation-copy-probe-before-rename',
    });
    if (!checkpoint.id) throw new Error('Checkpoint was not created before rename.');

    target = allClips(activeClone).find((clip) => clip.kind === 'video') ?? null;
    if (!target) throw new Error('Sandbox clone has no video clip.');
    originalName = target.name;
    const newName = `DAI_SANDBOX_PROBE_${originalName}`.slice(0, 96);
    await call(ws, id++, 'timeline.renameClip', {
      sequenceId: clone.id,
      clipId: target.id,
      newName,
    });
    renamed = true;
    const mutated = await call<Sequence>(ws, id++, 'project.getActiveSequence');
    let restored: Sequence;
    if (nativeUndoRequested) {
      await invokeNativeUndoHelper();
      let observed: Sequence | null = null;
      for (let attempt = 0; attempt < 20; attempt++) {
        observed = await call<Sequence>(ws, id++, 'project.getActiveSequence');
        if (
          observed.id === activeClone.id &&
          sequenceFingerprint(observed, 'content') === sequenceFingerprint(activeClone, 'content')
        ) {
          break;
        }
        await delay(250);
      }
      if (!observed) throw new Error('Native Undo read-back did not return a sequence.');
      restored = observed;
    } else {
      await call(ws, id++, 'timeline.renameClip', {
        sequenceId: clone.id,
        clipId: target.id,
        newName: originalName,
      });
      restored = await call<Sequence>(ws, id++, 'project.getActiveSequence');
    }
    const roundTrip = assessRenameRoundTrip({
      before: activeClone,
      mutated,
      restored,
      targetClipId: target.id,
      expectedMutatedName: newName,
    });
    if (!roundTrip.pass) {
      throw new Error(`Rename round-trip failed: ${roundTrip.reasons.join(' ')}`);
    }
    renamed = false;

    await call(ws, id++, 'project.setActiveSequence', { sequenceId: source.id });
    await call(ws, id++, 'project.deleteSequence', { sequenceId: clone.id });
    const finalSource = await call<Sequence>(ws, id++, 'project.getActiveSequence');
    const finalSequences = await call<Sequence[]>(ws, id++, 'project.listSequences');
    cleanupPass =
      finalSource.id === source.id &&
      sequenceFingerprint(finalSource, 'content') === sourceFingerprint &&
      finalSequences.length === initialSequences.length &&
      !finalSequences.some((sequence) => sequence.id === clone!.id);
    if (!cleanupPass) throw new Error('Sandbox cleanup or source fingerprint invariant failed.');

    process.stdout.write(
      JSON.stringify({
        schemaVersion: 1,
        pass: true,
        cloneIsolated: cloneAssessment.pass,
        checkpointCreated: true,
        mutationObserved: roundTrip.mutationObserved,
        structuralInvariant: roundTrip.structuralInvariant,
        rollbackExact: roundTrip.rollbackExact,
        inverseRollbackVerified: !nativeUndoRequested && roundTrip.rollbackExact,
        sourceInvariant: true,
        cloneCleanupVerified: cleanupPass,
        nativeUndoVerified: nativeUndoRequested && roundTrip.rollbackExact,
        productionMutationEnabled: false,
      })
    );
  } finally {
    if (ws.readyState === WebSocket.OPEN) {
      if (renamed && clone && target && originalName !== null) {
        try {
          await call(ws, id++, 'timeline.renameClip', {
            sequenceId: clone.id,
            clipId: target.id,
            newName: originalName,
          });
        } catch {
          // Preserve the clone for manual recovery rather than risking the source.
        }
      }
      if (source) {
        try {
          await call(ws, id++, 'project.setActiveSequence', { sequenceId: source.id });
        } catch {
          // The outer failure remains authoritative.
        }
      }
      if (clone && !cleanupPass) {
        try {
          await call(ws, id++, 'project.deleteSequence', { sequenceId: clone.id });
        } catch {
          // Exact clone may remain for inspection; never delete an unresolved target.
        }
      }
      ws.close();
    }
  }
}

main().catch((error) => {
  process.stderr.write(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
