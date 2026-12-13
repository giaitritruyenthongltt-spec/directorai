/**
 * WebSocket client for the UXP panel.
 *
 * - Connects to the DirectorAI server (ws://127.0.0.1:7778)
 * - Sends `_panel.register` handshake on open so the server routes
 *   tool calls here instead of the mock fallback
 * - Handles INBOUND RPC requests by dispatching to the local
 *   UXPPremiereAdapter (real Premiere) and replying with a JSON-RPC response
 * - Exposes outbound `.call(method, params)` for the UI
 * - Reconnects with exponential backoff + heartbeat ping
 */

import {
  type JsonRpcRequest,
  type JsonRpcSuccess,
  type JsonRpcErrorResponse,
  isRequest,
  isResponse,
  RpcErrorCode,
  PROGRESS_NOTIFICATION_METHOD,
  PROGRESS_CANCEL_METHOD,
  isProgressEvent,
  type ProgressEvent,
} from '@directorai/shared';
import { dispatchRpc } from '@directorai/premiere-adapter';
import { getPanelAdapter, adapterKind } from './panel-adapter.js';
import {
  hostInfo,
  readCompatibilityMatrix,
  echoUtf8,
  introspectPremiereApi,
  markerAddProbe,
  audioProbe,
  importProbe,
  sedProbe,
  spikeProbe,
  autoToneProbe,
  adjLayerProbe,
  adjLayerPlaceProbe,
  colorWheelsProbe,
  lutProbe,
  beautyBoxProbe,
  beautyBoxParamProbe,
  reloadPanel,
  applyLookToSelection,
  insertProbe,
  removeLastClip,
  importInsertProbe,
  insertClipsByPath,
  fcpxmlImportProbe,
  recutDetectScenes,
  upscaleGather,
  upscaleOverwrite,
  recutSplitInPlace,
  selectionInfo,
  makeTestSeq,
  markerColorProbe,
  recutTimelineSegments,
  createCleanProjectFromMedia,
  saveVerifiedActiveProject,
  seekTo,
  applyTimelineLabels,
  applyTimelineColors,
  colorProbe,
  colorPlaceProbe,
  colorReplaceProbe,
  audioPlaceProbe,
  placeAudioStems,
  geomProbe,
  applyZoomJitter,
  reorderReinsert,
  trimReinsert,
} from './uxp-api.js';
import { ReconnectMachine, DEFAULT_RECONNECT_CONFIG } from './reconnect-machine.js';
import {
  executeReinsertPairedPlanV2InUXP,
} from './reinsert-v2-uxp-host.js';
import type { ExecuteReinsertPairedPlanV2Request } from './reinsert-v2-executor.js';

declare const __BUNDLE_BUILD__: number;
declare const __BUNDLE_CHANNEL__: string;
declare const __BUNDLE_SOURCE_COMMIT__: string;

interface RpcHandler {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
}

export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

type StateListener = (state: ConnectionState) => void;
type LogListener = (entry: LogEntry) => void;
type ProgressListener = (evt: ProgressEvent) => void;

export interface LogEntry {
  id: string;
  ts: number;
  type: 'tool_call' | 'tool_result' | 'error' | 'info' | 'inbound';
  method?: string;
  result?: unknown;
  error?: string;
}

let _idSeq = 1;

const HEARTBEAT_INTERVAL_MS = DEFAULT_RECONNECT_CONFIG.pingIntervalMs;

class WsClient {
  private ws: WebSocket | null = null;
  private pending = new Map<number, RpcHandler>();
  private stateListeners: StateListener[] = [];
  private logListeners: LogListener[] = [];
  private progressListeners: ProgressListener[] = [];
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private machine = new ReconnectMachine();
  private _state: ConnectionState = 'disconnected';
  private url: string;

  constructor(url: string) {
    this.url = url;
  }

  private setState(s: ConnectionState): void {
    this._state = s;
    this.stateListeners.forEach((l) => l(s));
  }

  private emit(entry: LogEntry): void {
    this.logListeners.forEach((l) => l(entry));
  }

  connect(): void {
    if (this._state === 'connected' || this._state === 'connecting') return;
    this.machine.beginConnect();
    this.setState('connecting');
    try {
      this.ws = new WebSocket(this.url);
    } catch (err) {
      console.error('[DirectorAI] WebSocket constructor threw:', err);
      this.emit({
        id: String(_idSeq++),
        ts: Date.now(),
        type: 'error',
        error: `WebSocket constructor: ${err instanceof Error ? err.message : String(err)}`,
      });
      this.setState('error');
      this.machine.onClose();
      this.scheduleReconnect();
      return;
    }

    this.ws.onopen = () => {
      this.machine.onOpen();
      this.setState('connected');
      this.emit({
        id: String(_idSeq++),
        ts: Date.now(),
        type: 'info',
        result: `Connected to DirectorAI server (adapter: ${adapterKind()})`,
      });
      this.sendRegistration();
      this.startHeartbeat();
    };

    this.ws.onclose = () => {
      this.setState('disconnected');
      this.stopHeartbeat();
      this.failAllPending('WebSocket closed');
      this.machine.onClose();
      if (this.machine.shouldReconnect()) this.scheduleReconnect();
    };

    this.ws.onerror = (ev) => {
      console.error('[DirectorAI] WebSocket onerror:', ev);
      this.emit({
        id: String(_idSeq++),
        ts: Date.now(),
        type: 'error',
        error: `WebSocket error: ${(ev as Event & { message?: string }).message ?? 'unknown'}`,
      });
      this.setState('error');
    };

    console.info('[DirectorAI] Connecting WebSocket to', this.url);

    this.ws.onmessage = (ev) => {
      this.machine.onMessage(); // reset "last inbound" → mọi traffic vào = link còn sống
      let msg: unknown;
      try {
        msg = JSON.parse(ev.data as string);
      } catch {
        return;
      }
      // Progress notification (no id) — route to progress listeners
      if (
        typeof msg === 'object' &&
        msg !== null &&
        !('id' in msg) &&
        (msg as { method?: string }).method === PROGRESS_NOTIFICATION_METHOD
      ) {
        const params = (msg as { params?: unknown }).params;
        if (isProgressEvent(params)) {
          this.progressListeners.forEach((l) => l(params));
        }
        return;
      }
      if (isRequest(msg)) {
        void this.handleInbound(msg);
      } else if (isResponse(msg)) {
        this.handleResponse(msg);
      }
    };
  }

  /** Send a cancel request for a server-tracked op. */
  cancelOp(opId: string): Promise<{ ok: boolean }> {
    return this.call<{ ok: boolean }>(PROGRESS_CANCEL_METHOD, { opId });
  }

  private async handleInbound(req: JsonRpcRequest): Promise<void> {
    this.emit({
      id: String(req.id),
      ts: Date.now(),
      type: 'inbound',
      method: req.method,
      result: req.params,
    });
    try {
      // A1 — đặc biệt: dump API surface thật của Premiere 26 để khám phá
      // action factories. Không qua dispatchRpc.
      const result =
        req.method === '_control.capabilities'
          ? await readCompatibilityMatrix()
          : req.method === '_control.echoUtf8'
            ? echoUtf8((req.params as { text?: unknown } | undefined)?.text)
            : req.method === '_debug.introspect'
          ? await introspectPremiereApi()
          : req.method === '_debug.markerProbe'
            ? await markerAddProbe()
            : req.method === '_debug.audioProbe'
              ? await audioProbe()
              : req.method === '_debug.importProbe'
                ? await importProbe((req.params as { path?: string } | undefined)?.path)
                : req.method === '_debug.sedProbe'
                  ? await sedProbe((req.params as { path?: string } | undefined)?.path)
                  : req.method === '_debug.spikeProbe'
                    ? await spikeProbe()
                    : req.method === '_debug.autoToneProbe'
                      ? await autoToneProbe()
                    : req.method === '_debug.hostInfo'
                      ? await hostInfo()
                    : req.method === '_debug.adjLayerProbe'
                      ? await adjLayerProbe()
                    : req.method === '_debug.adjLayerPlaceProbe'
                      ? await adjLayerPlaceProbe()
                    : req.method === '_debug.colorWheelsProbe'
                      ? await colorWheelsProbe()
                    : req.method === '_debug.lutProbe'
                      ? await lutProbe((req.params as { path?: string } | undefined)?.path)
                    : req.method === '_debug.beautyBoxProbe'
                      ? await beautyBoxProbe((req.params as { query?: string } | undefined)?.query)
                    : req.method === '_debug.beautyBoxParamProbe'
                      ? await beautyBoxParamProbe()
                    : req.method === '_debug.reloadPanel'
                      ? await reloadPanel()
                      : req.method === '_debug.insertProbe'
                        ? await insertProbe()
                        : req.method === '_debug.removeLastClip'
                          ? await removeLastClip()
                          : req.method === '_debug.importInsertProbe'
                            ? await importInsertProbe()
                            : req.method === 'timeline.insertClips'
                              ? await insertClipsByPath(
                                  (req.params as { paths?: string[] } | undefined)?.paths ?? [],
                                  {
                                    dryResolve: (req.params as { dryResolve?: boolean } | undefined)
                                      ?.dryResolve,
                                  }
                                )
                              : req.method === '_debug.fcpxmlImport'
                                ? await fcpxmlImportProbe(
                                    (req.params as { path?: string } | undefined)?.path
                                  )
                                : req.method === 'recut.detectScenes'
                                  ? await recutDetectScenes(
                                      (req.params as { videoPath?: string } | undefined)?.videoPath
                                    )
                                  : req.method === 'recut.splitInPlace'
                                    ? await recutSplitInPlace(
                                        req.params as
                                          | { requireSelection?: boolean; reselect?: boolean }
                                          | undefined
                                      )
                                    : req.method === 'auto.selectionInfo'
                                      ? await selectionInfo(
                                          req.params as { withTracks?: boolean } | undefined
                                        )
                                    : req.method === 'upscale.gather'
                                      ? await upscaleGather(
                                          (req.params as { scope?: 'selection' | 'track' } | undefined)
                                            ?.scope ?? 'selection'
                                        )
                                    : req.method === 'upscale.overwrite'
                                      ? await upscaleOverwrite(
                                          req.params as {
                                            track: number;
                                            timelineStart: number;
                                            outPath: string;
                                          }
                                        )
                                    : req.method === '_debug.markerColorProbe'
                                      ? await markerColorProbe()
                                      : req.method === '_debug.geomProbe'
                                        ? await geomProbe()
                                        : req.method === '_debug.audioPlaceProbe'
                                        ? await audioPlaceProbe(
                                            (req.params as { wavPath?: string } | undefined)
                                              ?.wavPath ?? ''
                                          )
                                        : req.method === '_debug.colorReplaceProbe'
                                          ? await colorReplaceProbe()
                                        : req.method === '_debug.colorPlaceProbe'
                                          ? await colorPlaceProbe()
                                        : req.method === '_debug.colorProbe'
                                          ? await colorProbe()
                                        : req.method === '_debug.makeTestSeq'
                                          ? await makeTestSeq()
                                : req.method === 'safety.createCleanProjectFromMedia'
                                  ? await createCleanProjectFromMedia(
                                      req.params as {
                                        projectPath: string;
                                        sourcePath: string;
                                        sequenceName?: string;
                                      }
                                    )
                                : req.method === 'safety.saveVerifiedActiveProject'
                                  ? await saveVerifiedActiveProject(
                                      req.params as {
                                        expectedProjectPath: string;
                                        expectedSequenceId: string;
                                        reason?: string;
                                      }
                                    )
                                : req.method === 'recut.timelineSegments'
                                          ? await recutTimelineSegments()
                                        : req.method === 'recut.seekTo'
                                          ? await seekTo(
                                              (req.params as { sec?: number } | undefined)?.sec ?? 0
                                            )
                                          : req.method === 'recut.applyTimelineLabels'
                                            ? await applyTimelineLabels(
                                                (
                                                  req.params as
                                                    | { labels?: { label: string }[] }
                                                    | undefined
                                                )?.labels ?? []
                                              )
                                            : req.method === 'recut.applyTimelineColors'
                                              ? await applyTimelineColors(
                                                  (
                                                    req.params as
                                                      | { labels?: { label: string }[] }
                                                      | undefined
                                                  )?.labels ?? [],
                                                  (
                                                    req.params as
                                                      | {
                                                          opts?: {
                                                            startIndex?: number;
                                                            batchSize?: number;
                                                            delayMs?: number;
                                                            batchPauseMs?: number;
                                                          };
                                                        }
                                                      | undefined
                                                  )?.opts
                                                )
                                              : req.method === 'recut.applyZoomJitter'
                                                ? await applyZoomJitter(
                                                    req.params as
                                                      | {
                                                          startIndex?: number;
                                                          endIndex?: number;
                                                          zoom?: boolean;
                                                          zoomPct?: number;
                                                          flip?: boolean;
                                                          flipRatio?: number;
                                                        }
                                                      | undefined
                                                  )
                                                : req.method === 'recut.placeAudioStems'
                                                ? await placeAudioStems(
                                                    (
                                                      req.params as
                                                        | { stems?: { path: string; track: number }[] }
                                                        | undefined
                                                    )?.stems ?? [],
                                                    (req.params as { muteTrack0?: boolean } | undefined)
                                                      ?.muteTrack0 ?? true
                                                  )
                                                : req.method === 'recut.reinsertV2'
                                                ? await executeReinsertPairedPlanV2InUXP(
                                                    req.params as ExecuteReinsertPairedPlanV2Request
                                                  )
                                                : req.method === 'recut.reorderReinsert'
                                                ? await reorderReinsert(
                                                    (req.params as { newOrder?: number[] } | undefined)
                                                      ?.newOrder ?? []
                                                  )
                                                : req.method === 'recut.trimReinsert'
                                                ? await trimReinsert(
                                                    (req.params as { plan?: { name: string; inSec: number; outSec: number }[] } | undefined)
                                                      ?.plan ?? []
                                                  )
                                                : req.method === 'color.applyLookToSelection'
                                                ? await applyLookToSelection(
                                                    (req.params as { recipe?: Record<string, number> } | undefined)
                                                      ?.recipe ?? {}
                                                  )
                                                : await dispatchRpc(
                                                  req.method,
                                                  req.params,
                                                  getPanelAdapter()
                                                );
      // A4 — JSON-RPC success PHẢI có field `result`. Method trả void
      // sẽ cho `undefined`, và JSON.stringify bỏ key undefined → response
      // không có result → server không nhận ra → treo. Ép null.
      this.sendRaw({
        jsonrpc: '2.0',
        id: req.id,
        result: result === undefined ? null : result,
      } satisfies JsonRpcSuccess);
    } catch (err) {
      // P2 — gửi kèm ngữ cảnh: stack + method + params để server/log hiểu
      // ĐÚNG bug (không chỉ message trơ "Connection to object lost").
      const stack = err instanceof Error ? err.stack?.slice(0, 1200) : undefined;
      this.sendRaw({
        jsonrpc: '2.0',
        id: req.id,
        error: {
          code: RpcErrorCode.ADAPTER_ERROR,
          message: err instanceof Error ? err.message : String(err),
          data: { method: req.method, stack, params: req.params },
        },
      } satisfies JsonRpcErrorResponse);
      this.emit({
        id: String(req.id),
        ts: Date.now(),
        type: 'error',
        method: req.method,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private handleResponse(msg: JsonRpcSuccess | JsonRpcErrorResponse): void {
    if (msg.id === null || msg.id === undefined) return;
    const id = typeof msg.id === 'number' ? msg.id : Number(msg.id);
    const h = this.pending.get(id);
    if (!h) return;
    this.pending.delete(id);
    if ('result' in msg) {
      h.resolve(msg.result);
      this.emit({
        id: String(id),
        ts: Date.now(),
        type: 'tool_result',
        result: msg.result,
      });
    } else {
      h.reject(new Error(msg.error.message));
      this.emit({
        id: String(id),
        ts: Date.now(),
        type: 'error',
        error: msg.error.message,
      });
    }
  }

  private sendRegistration(): void {
    const id = _idSeq++;
    const req: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method: '_panel.register',
      params: {
        kind: adapterKind(),
        runtime: {
          build: typeof __BUNDLE_BUILD__ === 'undefined' ? 0 : __BUNDLE_BUILD__,
          channel: typeof __BUNDLE_CHANNEL__ === 'undefined' ? 'unknown' : __BUNDLE_CHANNEL__,
          sourceCommit:
            typeof __BUNDLE_SOURCE_COMMIT__ === 'undefined'
              ? 'unknown'
              : __BUNDLE_SOURCE_COMMIT__,
        },
      },
    };
    this.pending.set(id, {
      resolve: () => {
        this.emit({
          id: String(id),
          ts: Date.now(),
          type: 'info',
          result: 'Registered with server as active panel',
        });
      },
      reject: (e) =>
        this.emit({
          id: String(id),
          ts: Date.now(),
          type: 'error',
          error: `Registration failed: ${e.message}`,
        }),
    });
    this.sendRaw(req);
  }

  /**
   * Heartbeat DUNG SAI (chống reconnect-flap):
   *  - Mỗi nhịp gửi `_panel.ping` (server đáp `_panel.pong`) để giữ link sống.
   *  - CHỈ ép reconnect khi link IM HOÀN TOÀN ≥ maxMissedPongs nhịp (~85s) —
   *    mọi message vào (pong/progress/RPC response) reset đồng hồ (machine.onMessage).
   *  - KHÔNG ép reconnect khi đang có RPC chờ (pending>0): op đang chạy, để timeout
   *    của chính RPC xử lý nếu thật sự treo → tránh giết op nặng giữa chừng.
   * (Bản cũ: watchdog 10s/1-lần-miss → false-disconnect khi op nặng/GC/thread bận.)
   */
  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.ws?.readyState !== WebSocket.OPEN) return;
      this.sendRaw({ jsonrpc: '2.0', method: '_panel.ping' });
      if (this.pending.size === 0 && this.machine.pongOverdue()) {
        this.emit({
          id: String(_idSeq++),
          ts: Date.now(),
          type: 'info',
          result: 'Link im quá lâu — buộc kết nối lại',
        });
        try {
          this.ws?.close();
        } catch {
          // ignore — onclose chạy đường reconnect
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private failAllPending(reason: string): void {
    for (const [, h] of this.pending) h.reject(new Error(reason));
    this.pending.clear();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delay = this.machine.nextDelay();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private sendRaw(msg: unknown): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify(msg));
  }

  /**
   * L1 — Send a one-way JSON-RPC notification (no response expected).
   * Used by App.tsx to report mount + error events to server log so
   * we can debug panel render issues without DevTools access.
   */
  notify(method: string, params?: unknown): void {
    this.sendRaw({ jsonrpc: '2.0', method, params });
  }

  call<T = unknown>(method: string, params?: unknown): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('Not connected'));
        return;
      }
      const id = _idSeq++;
      const req: JsonRpcRequest = { jsonrpc: '2.0', id, method, params };
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.sendRaw(req);
      this.emit({ id: String(id), ts: Date.now(), type: 'tool_call', method, result: params });
    });
  }

  get state(): ConnectionState {
    return this._state;
  }

  onStateChange(l: StateListener): () => void {
    this.stateListeners.push(l);
    return () => {
      this.stateListeners = this.stateListeners.filter((x) => x !== l);
    };
  }

  onLog(l: LogListener): () => void {
    this.logListeners.push(l);
    return () => {
      this.logListeners = this.logListeners.filter((x) => x !== l);
    };
  }

  onProgress(l: ProgressListener): () => void {
    this.progressListeners.push(l);
    return () => {
      this.progressListeners = this.progressListeners.filter((x) => x !== l);
    };
  }
}

export const wsClient = new WsClient('ws://127.0.0.1:7778');
