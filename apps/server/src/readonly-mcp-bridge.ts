import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { WebSocket } from 'ws';

const DEFAULT_WS_URL = 'ws://127.0.0.1:7778';
const DEFAULT_TIMEOUT_MS = 10_000;

export interface ControlStatus {
  readonly ok: boolean;
  readonly panelConnected: boolean;
  readonly adapterMode: 'uxp' | 'mock';
  readonly readOnlyInventoryMutationEnabled: false;
  readonly serverRuntime: {
    readonly channel: string;
    readonly sourceCommit: string;
  };
  readonly panelRuntime: {
    readonly build: number;
    readonly channel: string;
    readonly sourceCommit: string;
  } | null;
}

interface JsonRpcSuccess {
  readonly jsonrpc: '2.0';
  readonly id: number;
  readonly result: unknown;
}

interface JsonRpcFailure {
  readonly jsonrpc: '2.0';
  readonly id: number;
  readonly error: { readonly code: number; readonly message: string };
}

interface ReadonlyToolDef {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Tool['inputSchema'];
  run(args: Record<string, unknown>, client: ReadonlyRpcClient): Promise<unknown>;
}

function validateLoopbackUrl(raw: string): string {
  const url = new URL(raw);
  const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
  if (url.protocol !== 'ws:' || !loopbackHosts.has(url.hostname)) {
    throw new Error('DIRECTORAI_WS_URL must use ws:// on a loopback host.');
  }
  return url.toString();
}

function parseResponse(raw: WebSocket.RawData): JsonRpcSuccess | JsonRpcFailure | null {
  let value: unknown;
  try {
    value = JSON.parse(raw.toString());
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<JsonRpcSuccess & JsonRpcFailure>;
  if (candidate.jsonrpc !== '2.0' || typeof candidate.id !== 'number') return null;
  return value as JsonRpcSuccess | JsonRpcFailure;
}

export class ReadonlyRpcClient {
  readonly url: string;
  readonly timeoutMs: number;

  constructor(url = DEFAULT_WS_URL, timeoutMs = DEFAULT_TIMEOUT_MS) {
    this.url = validateLoopbackUrl(url);
    this.timeoutMs = timeoutMs;
  }

  call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const requiresPanel = method !== '_control.status';
    return new Promise<T>((resolve, reject) => {
      const socket = new WebSocket(this.url);
      let settled = false;
      let requestId = 1;
      const timer = setTimeout(
        () => finish(new Error(`DirectorAI RPC timed out: ${method}`)),
        this.timeoutMs
      );

      const finish = (error?: Error, result?: T): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (socket.readyState === WebSocket.OPEN) socket.close();
        else if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
        if (error) reject(error);
        else resolve(result as T);
      };

      const send = (id: number, rpcMethod: string, rpcParams: Record<string, unknown>): void => {
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, method: rpcMethod, params: rpcParams }));
      };

      socket.once('open', () => send(requestId, '_control.status', {}));
      socket.on('error', (error) => finish(error));
      socket.on('close', () => {
        if (!settled) finish(new Error(`DirectorAI RPC closed before response: ${method}`));
      });
      socket.on('message', (raw) => {
        const response = parseResponse(raw);
        if (!response || response.id !== requestId) return;
        if ('error' in response) {
          finish(new Error(`DirectorAI RPC ${response.error.code}: ${response.error.message}`));
          return;
        }

        if (requestId === 1) {
          const status = response.result as ControlStatus;
          if (!status?.ok) {
            finish(new Error('DirectorAI control status is unhealthy.'));
            return;
          }
          if (!requiresPanel) {
            finish(undefined, status as T);
            return;
          }
          if (!status.panelConnected || status.adapterMode !== 'uxp') {
            finish(new Error('DirectorAI UXP panel is not connected; refusing mock inventory.'));
            return;
          }
          requestId = 2;
          send(requestId, method, params);
          return;
        }

        finish(undefined, response.result as T);
      });
    });
  }
}

const sequenceIdSchema: Tool['inputSchema'] = {
  type: 'object',
  properties: { sequenceId: { type: 'string', minLength: 1 } },
  required: ['sequenceId'],
  additionalProperties: false,
};

const pagedSequenceIdSchema: Tool['inputSchema'] = {
  type: 'object',
  properties: {
    sequenceId: { type: 'string', minLength: 1 },
    offset: { type: 'integer', minimum: 0, default: 0 },
    limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
  },
  required: ['sequenceId'],
  additionalProperties: false,
};

function sequenceId(args: Record<string, unknown>): string {
  if (typeof args.sequenceId !== 'string' || args.sequenceId.trim() === '') {
    throw new Error('sequenceId is required.');
  }
  return args.sequenceId;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function summarizeSequence(value: unknown): Record<string, unknown> {
  const sequence = record(value);
  const tracks = array(sequence.tracks);
  const clipCount = tracks.reduce<number>(
    (sum, rawTrack) => sum + array(record(rawTrack).clips).length,
    0
  );
  return {
    id: sequence.id,
    name: sequence.name,
    duration: sequence.duration,
    settings: sequence.settings,
    trackCount: tracks.length,
    videoTrackCount: tracks.filter((item) => record(item).kind === 'video').length,
    audioTrackCount: tracks.filter((item) => record(item).kind === 'audio').length,
    clipCount,
  };
}

function summarizeProject(value: unknown): Record<string, unknown> {
  const project = record(value);
  const sequences = array(project.sequences).map(summarizeSequence);
  return {
    id: project.id,
    metadata: project.metadata,
    sequenceCount: sequences.length,
    sequences,
  };
}

function summarizeTrack(value: unknown): Record<string, unknown> {
  const track = record(value);
  return {
    id: track.id,
    index: track.index,
    kind: track.kind,
    name: track.name,
    muted: track.muted,
    locked: track.locked,
    clipCount: array(track.clips).length,
  };
}

function pageArgs(args: Record<string, unknown>): { offset: number; limit: number } {
  const offset = typeof args.offset === 'number' && Number.isInteger(args.offset) ? args.offset : 0;
  const limit = typeof args.limit === 'number' && Number.isInteger(args.limit) ? args.limit : 50;
  if (offset < 0 || limit < 1 || limit > 100) {
    throw new Error('offset must be >= 0 and limit must be between 1 and 100.');
  }
  return { offset, limit };
}

function page(itemsValue: unknown, args: Record<string, unknown>): Record<string, unknown> {
  const items = array(itemsValue);
  const { offset, limit } = pageArgs(args);
  return {
    total: items.length,
    offset,
    limit,
    hasMore: offset + limit < items.length,
    items: items.slice(offset, offset + limit),
  };
}

export const readonlyTools: readonly ReadonlyToolDef[] = [
  {
    name: 'director_control_status',
    description:
      'Check the local DirectorAI server and whether the real Premiere UXP panel is connected.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (_args, client) => client.call('_control.status'),
  },
  {
    name: 'director_capabilities_get',
    description:
      'Read the live Premiere/UXP capability matrix and version-specific selection/color-label contracts without mutation.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (_args, client) => client.call('_control.capabilities'),
  },
  {
    name: 'director_utf8_roundtrip',
    description:
      'Round-trip a short Unicode string through MCP, server WebSocket and the UXP panel without changing Premiere.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', maxLength: 256 } },
      required: ['text'],
      additionalProperties: false,
    },
    run: async (args, client) => {
      if (typeof args.text !== 'string' || args.text.length > 256) {
        throw new Error('text must be a string of at most 256 UTF-16 code units.');
      }
      const result = await client.call<{ text?: unknown; mutationPerformed?: unknown }>(
        '_control.echoUtf8',
        { text: args.text }
      );
      if (result.text !== args.text || result.mutationPerformed !== false) {
        throw new Error('UTF-8 round-trip mismatch or mutation guard failure.');
      }
      return result;
    },
  },
  {
    name: 'premiere_project_get',
    description:
      'Read compact active-project metadata and sequence summaries through UXP/RPC; nested clips are omitted.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async (_args, client) => summarizeProject(await client.call('project.get')),
  },
  {
    name: 'premiere_sequences_list',
    description: 'List compact Premiere sequence summaries through UXP/RPC; nested clips are omitted.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async (_args, client) =>
      array(await client.call('project.listSequences')).map(summarizeSequence),
  },
  {
    name: 'premiere_active_sequence_get',
    description:
      'Read a compact active-sequence summary through UXP/RPC; use the paged clip tool for details.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async (_args, client) => summarizeSequence(await client.call('project.getActiveSequence')),
  },
  {
    name: 'premiere_timeline_clips_list',
    description:
      'Read one page of clips (max 100) with total/hasMore through UXP/RPC without changing the timeline.',
    inputSchema: pagedSequenceIdSchema,
    run: async (args, client) =>
      page(await client.call('timeline.listClips', { sequenceId: sequenceId(args) }), args),
  },
  {
    name: 'premiere_tracks_list',
    description: 'List compact video/audio track summaries without nested clips through UXP/RPC.',
    inputSchema: sequenceIdSchema,
    run: async (args, client) =>
      array(await client.call('tracks.list', { sequenceId: sequenceId(args) })).map(summarizeTrack),
  },
  {
    name: 'premiere_markers_list',
    description: 'Read one page of sequence markers (max 100) with total/hasMore through UXP/RPC.',
    inputSchema: pagedSequenceIdSchema,
    run: async (args, client) =>
      page(await client.call('marker.list', { sequenceId: sequenceId(args) }), args),
  },
];

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export const readonlyMcpCatalog: readonly Tool[] = readonlyTools.map((tool) => ({
  name: tool.name,
  description: tool.description,
  inputSchema: tool.inputSchema,
  annotations: readOnlyAnnotations,
}));

export async function startReadonlyMcpBridge(
  options: {
    readonly startStdio?: boolean;
    readonly wsUrl?: string;
    readonly timeoutMs?: number;
  } = {}
): Promise<{ readonly toolCount: number; close(): Promise<void> }> {
  const client = new ReadonlyRpcClient(options.wsUrl, options.timeoutMs);
  const server = new Server(
    { name: 'directorai-readonly', version: '0.1.0' },
    { capabilities: { tools: {} } }
  );
  const tools = readonlyMcpCatalog;

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const tool = readonlyTools.find((candidate) => candidate.name === request.params.name);
    if (!tool) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Unknown tool: ${request.params.name}` }],
      };
    }
    try {
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      const result = await tool.run(args, client);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      return {
        isError: true,
        content: [{ type: 'text', text: error instanceof Error ? error.message : 'Unknown error' }],
      };
    }
  });

  if (options.startStdio ?? true) await server.connect(new StdioServerTransport());
  return { toolCount: tools.length, close: () => server.close() };
}
