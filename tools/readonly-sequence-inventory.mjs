/**
 * Capture a read-only Premiere/DirectorAI sequence inventory.
 * No mutation RPC is called by this script.
 *
 * Usage:
 *   node tools/readonly-sequence-inventory.mjs <output-json>
 */
import WebSocket from 'ws';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const URL = 'ws://127.0.0.1:7778';
const outputPath = resolve(process.argv[2] || 'readonly-sequence-inventory.json');
let nextId = 1;

function connect() {
  return new Promise((resolveConnection, reject) => {
    const ws = new WebSocket(URL);
    const timer = setTimeout(() => reject(new Error('WebSocket connect timeout')), 5000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolveConnection(ws);
    });
    ws.once('error', reject);
  });
}

function call(ws, method, params = {}, timeoutMs = 30000) {
  const id = nextId++;
  return new Promise((resolveCall, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', handler);
      reject(new Error(`Timeout at ${method}`));
    }, timeoutMs);
    const handler = (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (message.id !== id) return;
      clearTimeout(timer);
      ws.off('message', handler);
      if (message.error) reject(new Error(message.error.message || JSON.stringify(message.error)));
      else resolveCall(message.result);
    };
    ws.on('message', handler);
    ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  });
}

async function safeCall(ws, method, params = {}) {
  try {
    return { ok: true, value: await call(ws, method, params) };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

function stableClip(clip) {
  return {
    id: clip.id ?? '',
    name: clip.name ?? '',
    path: clip.path ?? '',
    kind: clip.kind ?? '',
    enabled: clip.enabled ?? null,
    inSec: Number(clip.inSec ?? 0),
    outSec: Number(clip.outSec ?? 0),
    startSec: Number(clip.startSec ?? 0),
  };
}

function sha256(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

const ws = await connect();
try {
  const project = await safeCall(ws, 'project.get');
  const sequences = await safeCall(ws, 'project.listSequences');
  const activeSequence = await safeCall(ws, 'project.getActiveSequence');
  const clipsResult = await safeCall(ws, 'context.activeSequenceClips');
  const sequenceId = activeSequence.ok ? activeSequence.value?.id : clipsResult.value?.sequenceId;
  const tracks = sequenceId
    ? await safeCall(ws, 'tracks.list', { sequenceId })
    : { ok: false, error: 'No active sequence id' };
  const markers = sequenceId
    ? await safeCall(ws, 'marker.list', { sequenceId })
    : { ok: false, error: 'No active sequence id' };
  const resolvedMedia = sequenceId
    ? await safeCall(ws, 'context.resolveFromProject', { sequenceId })
    : { ok: false, error: 'No active sequence id' };

  const clips = clipsResult.ok
    ? clipsResult.value.clips.map(stableClip).sort((a, b) =>
        a.kind.localeCompare(b.kind) || a.startSec - b.startSec || a.id.localeCompare(b.id))
    : [];
  const semanticFingerprintInput = {
    projectPath: project.ok ? project.value?.metadata?.path ?? '' : '',
    sequenceId: activeSequence.ok ? activeSequence.value?.id ?? '' : '',
    sequenceName: activeSequence.ok ? activeSequence.value?.name ?? '' : '',
    sequenceDuration: activeSequence.ok ? activeSequence.value?.duration ?? null : null,
    sequenceSettings: activeSequence.ok ? activeSequence.value?.settings ?? null : null,
    clips,
  };
  const uniqueNames = [...new Set(clips.map((clip) => clip.name).filter(Boolean))].sort();
  const uniquePaths = [...new Set(clips.map((clip) => clip.path).filter(Boolean))].sort();
  const snapshot = {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    mode: 'read-only',
    rpcUrl: URL,
    semanticFingerprint: sha256(semanticFingerprintInput),
    observationFingerprint: sha256({
      ...semanticFingerprintInput,
      projectModifiedAt: project.ok ? project.value?.metadata?.modifiedAt ?? '' : '',
    }),
    summary: {
      sequenceId,
      sequenceName: activeSequence.ok ? activeSequence.value?.name : clipsResult.value?.sequenceName,
      durationSec: activeSequence.ok ? activeSequence.value?.duration : null,
      clipCount: clips.length,
      videoClipCount: clips.filter((clip) => clip.kind === 'video').length,
      audioClipCount: clips.filter((clip) => clip.kind === 'audio').length,
      enabledFalseCount: clips.filter((clip) => clip.enabled === false).length,
      clipsWithFullPath: clipsResult.ok ? clipsResult.value.withFullPath : null,
      uniqueClipNameCount: uniqueNames.length,
      uniquePathCount: uniquePaths.length,
      readStatus: {
        project: project.ok,
        sequences: sequences.ok,
        activeSequence: activeSequence.ok,
        clips: clipsResult.ok,
        tracks: tracks.ok,
        markers: markers.ok,
        resolvedMedia: resolvedMedia.ok,
      },
    },
    uniqueNames,
    uniquePaths,
    project,
    sequences,
    activeSequence,
    clips: clipsResult,
    tracks,
    markers,
    resolvedMedia,
  };

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    outputPath,
    semanticFingerprint: snapshot.semanticFingerprint,
    observationFingerprint: snapshot.observationFingerprint,
    ...snapshot.summary,
  }, null, 2));
} finally {
  ws.close();
}
