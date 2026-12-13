import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MockPremiereAdapter } from '@directorai/premiere-adapter';
import { startWebSocketServer, type RunningWsServer } from '../ws-server.js';
import { ReadonlyRpcClient, readonlyMcpCatalog, readonlyTools } from '../readonly-mcp-bridge.js';
import { WebSocket } from 'ws';

const noop = (..._args: unknown[]): void => void _args;
const silent = {
  debug: noop,
  info: noop,
  warn: noop,
  error: noop,
  fatal: noop,
  child: () => silent,
};

describe('DirectorAI read-only MCP catalog', () => {
  it('exposes only the explicit inventory allow-list with read-only annotations', () => {
    expect(readonlyMcpCatalog).toHaveLength(9);
    expect(readonlyMcpCatalog.map((tool) => tool.name)).toEqual(
      readonlyTools.map((tool) => tool.name)
    );
    for (const tool of readonlyMcpCatalog) {
      expect(tool.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      expect(tool.name).not.toMatch(/set|cut|trim|move|delete|apply|import|export|add|mute|undo/i);
    }
  });

  it('rejects non-loopback RPC endpoints', () => {
    expect(() => new ReadonlyRpcClient('ws://192.0.2.1:7778')).toThrow(/loopback/i);
    expect(() => new ReadonlyRpcClient('wss://127.0.0.1:7778')).toThrow(/ws:\/\//i);
  });

  it('compacts nested inventory and paginates large clip payloads', async () => {
    const track = {
      id: 'video-0',
      index: 0,
      kind: 'video',
      name: 'Video 1',
      muted: false,
      locked: false,
      clips: [{ id: 'clip-1' }, { id: 'clip-2' }, { id: 'clip-3' }],
    };
    const sequence = {
      id: 'seq-1',
      name: 'Sequence',
      duration: 10,
      settings: { width: 1920, height: 1080 },
      tracks: [track],
    };
    const call = vi.fn(async (method: string) => {
      if (method === 'project.get') return { id: 'project-1', metadata: {}, sequences: [sequence] };
      if (method === 'timeline.listClips') return track.clips;
      if (method === 'tracks.list') return [track];
      throw new Error(`Unexpected method: ${method}`);
    });
    const client = { call } as unknown as ReadonlyRpcClient;
    const run = (name: string, args: Record<string, unknown>) =>
      readonlyTools.find((tool) => tool.name === name)?.run(args, client);

    await expect(run('premiere_project_get', {})).resolves.toMatchObject({
      sequenceCount: 1,
      sequences: [{ id: 'seq-1', trackCount: 1, clipCount: 3 }],
    });
    const project = (await run('premiere_project_get', {})) as {
      sequences: Record<string, unknown>[];
    };
    expect(project.sequences[0]).not.toHaveProperty('tracks');

    await expect(
      run('premiere_timeline_clips_list', { sequenceId: 'seq-1', offset: 1, limit: 1 })
    ).resolves.toEqual({ total: 3, offset: 1, limit: 1, hasMore: true, items: [{ id: 'clip-2' }] });
    await expect(run('premiere_tracks_list', { sequenceId: 'seq-1' })).resolves.toEqual([
      expect.objectContaining({ id: 'video-0', clipCount: 3 }),
    ]);
    const tracks = (await run('premiere_tracks_list', { sequenceId: 'seq-1' })) as Record<
      string,
      unknown
    >[];
    expect(tracks[0]).not.toHaveProperty('clips');
  });
});

describe('DirectorAI read-only MCP fail-closed routing', () => {
  let server: RunningWsServer;

  beforeAll(async () => {
    server = await startWebSocketServer({
      host: '127.0.0.1',
      port: 17822,
      logger: silent as never,
      fallbackAdapter: new MockPremiereAdapter(),
    });
  });

  afterAll(async () => server.close());

  it('reports mock mode and refuses to return mock project data without UXP', async () => {
    const client = new ReadonlyRpcClient('ws://127.0.0.1:17822');
    await expect(client.call('_control.status')).resolves.toMatchObject({
      ok: true,
      panelConnected: false,
      adapterMode: 'mock',
      readOnlyInventoryMutationEnabled: false,
    });
    await expect(client.call('project.get')).rejects.toThrow(/refusing mock inventory/i);
  });

  it('reports the registered UXP runtime fingerprint', async () => {
    const panel = new WebSocket('ws://127.0.0.1:17822');
    await new Promise<void>((resolve, reject) => {
      panel.once('error', reject);
      panel.once('open', () => {
        panel.send(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 91,
            method: '_panel.register',
            params: {
              kind: 'uxp',
              runtime: { build: 28, channel: 'dev-d', sourceCommit: 'abc123' },
            },
          })
        );
      });
      panel.on('message', (raw) => {
        const value = JSON.parse(raw.toString()) as { id?: number };
        if (value.id === 91) resolve();
      });
    });

    const client = new ReadonlyRpcClient('ws://127.0.0.1:17822');
    await expect(client.call('_control.status')).resolves.toMatchObject({
      panelConnected: true,
      adapterMode: 'uxp',
      panelRuntime: { build: 28, channel: 'dev-d', sourceCommit: 'abc123' },
    });
    await new Promise<void>((resolve) => {
      panel.once('close', () => resolve());
      panel.close();
    });
  });

  it('round-trips Vietnamese text through the read-only UXP bridge', async () => {
    const text = 'Cảnh bắn súng — nhân vật nói: “Tiến lên!” 🎬';
    const panel = new WebSocket('ws://127.0.0.1:17822');
    await new Promise<void>((resolve, reject) => {
      panel.once('error', reject);
      panel.once('open', () => {
        panel.send(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 92,
            method: '_panel.register',
            params: {
              kind: 'uxp',
              runtime: { build: 28, channel: 'dev-d', sourceCommit: 'utf8-test' },
            },
          })
        );
      });
      panel.on('message', (raw) => {
        const value = JSON.parse(raw.toString()) as {
          id?: number;
          method?: string;
          params?: { text?: unknown };
        };
        if (value.id === 92 && !value.method) {
          resolve();
          return;
        }
        if (value.method === '_control.echoUtf8' && typeof value.id === 'number') {
          panel.send(
            JSON.stringify({
              jsonrpc: '2.0',
              id: value.id,
              result: {
                text: value.params?.text,
                codePointCount: Array.from(String(value.params?.text ?? '')).length,
                mutationPerformed: false,
              },
            })
          );
        }
      });
    });

    const client = new ReadonlyRpcClient('ws://127.0.0.1:17822');
    const tool = readonlyTools.find((candidate) => candidate.name === 'director_utf8_roundtrip');
    await expect(tool?.run({ text }, client)).resolves.toMatchObject({
      text,
      mutationPerformed: false,
    });
    await new Promise<void>((resolve) => {
      panel.once('close', () => resolve());
      panel.close();
    });
  });
});
