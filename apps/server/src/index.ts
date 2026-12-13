#!/usr/bin/env node
import { createLogger } from '@directorai/shared';
import { loadConfig } from '@directorai/config';
import {
  MockPremiereAdapter,
  RemotePremiereAdapter,
  type IPremiereAdapter,
} from '@directorai/premiere-adapter';
import { startWebSocketServer } from './ws-server.js';
import { checkForUpdate, applyUpdate } from './update-check.js';
import { startMcpServer } from './mcp-server.js';
import { createNlRouter } from './nl-router.js';
import { createContextRouter } from './context-router.js';
import { createStyleRouter } from './style-router.js';
import { createCheckpointRouter } from './checkpoint-router.js';
import { CheckpointStore } from './checkpoint-store.js';
import { initSentry } from './sentry.js';
import { createTelemetryRouter } from './telemetry-router.js';
import { createFirstRunRouter } from './first-run-router.js';
import { DirectorRouter } from './director-router.js';
import { CompositeTools } from './director-tools.js';
import { loadAllPlugins, deactivateAll } from './plugin-loader.js';
import path from 'node:path';
import { ConsentStore, InMemorySink, TelemetryClient } from '@directorai/telemetry';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({ name: 'directorai-server', level: config.logLevel });

  logger.info({ env: config.env, server: config.server }, 'DirectorAI server starting');

  const sentry = await initSentry(config.sentry, logger);
  process.on('uncaughtException', (err) => {
    sentry.captureException(err, { scope: 'uncaughtException' });
    logger.fatal({ err }, 'uncaughtException');
  });
  process.on('unhandledRejection', (reason) => {
    sentry.captureException(reason, { scope: 'unhandledRejection' });
    logger.fatal({ reason }, 'unhandledRejection');
  });

  // Local mock — used as fallback when no UXP panel is connected
  const mockAdapter = new MockPremiereAdapter();

  // Build the routed adapter eagerly so we can pass it to the WS server
  // (which needs it to handle `nl.query` calls).
  const routedAdapterRef: { current: IPremiereAdapter | null } = { current: null };

  const contextRouter = createContextRouter({
    baseUrl: config.context.url,
    logger,
  });
  logger.info(
    { baseUrl: config.context.url, methods: contextRouter.listMethods().length },
    'Context router wired'
  );

  const checkpointStore = new CheckpointStore();

  const telemetrySink = new InMemorySink();
  const consentStore = new ConsentStore();
  const initialConsent = await consentStore.read();
  const telemetryClient = new TelemetryClient({
    sink: telemetrySink,
    isEnabled: () => initialConsent.consented === true,
  });
  const telemetryRouter = createTelemetryRouter({
    logger,
    client: telemetryClient,
    sink: telemetrySink,
    consent: consentStore,
  });
  logger.info(
    { methods: telemetryRouter.listMethods().length, consented: initialConsent.consented },
    'Telemetry router wired'
  );

  const firstRunRouter = createFirstRunRouter({ logger });
  logger.info({ methods: firstRunRouter.listMethods().length }, 'First-run router wired');

  const styleRouter = createStyleRouter({
    logger,
    adapter: () => {
      if (!routedAdapterRef.current) throw new Error('Adapter not ready');
      return routedAdapterRef.current;
    },
    checkpoints: checkpointStore,
  });
  logger.info({ methods: styleRouter.listMethods().length }, 'Style router wired');

  const checkpointRouter = createCheckpointRouter({
    logger,
    adapter: () => {
      if (!routedAdapterRef.current) throw new Error('Adapter not ready');
      return routedAdapterRef.current;
    },
    store: checkpointStore,
  });
  logger.info({ methods: checkpointRouter.listMethods().length }, 'Checkpoint router wired');

  const nlRouter = config.llm.apiKey
    ? createNlRouter({
        apiKey: config.llm.apiKey,
        model: config.llm.model,
        logger,
        contextDispatch: (method, params) => contextRouter.dispatch(method, params),
      })
    : null;
  if (!nlRouter) {
    logger.warn('ANTHROPIC_API_KEY not set — nl.query disabled');
  }

  // Sprint H.2 — Director router (LLM-driven plan generation + execution).
  // Loaded from env (GEMINI_API_KEY / ANTHROPIC_API_KEY) — returns null if
  // no key is set, in which case the WS server replies with a friendly
  // METHOD_NOT_FOUND for director.* calls.
  // P1-1/P1-3 — Composite tool layer. Handles `context.scanClips`,
  // `context.scoreQuality`, `context.detectBeats`, `context.detectSilences`,
  // `timeline.cutOnBeats` — high-level operations that compose adapter
  // primitives + Python sidecar HTTP. The director's PlanExecutor probes
  // composites first, then falls through to the primitive RPC dispatcher.
  const compositeTools: { current: CompositeTools | null } = { current: null };

  const directorRouter = DirectorRouter.fromEnv({
    logger,
    toolDispatch: async (step) => {
      if (!routedAdapterRef.current) throw new Error('Adapter not ready');
      // Try composite layer first (returns null on miss → fall through).
      if (compositeTools.current) {
        const composite = await compositeTools.current.maybeHandle(step.tool, step.params);
        if (composite !== null) return composite;
      }
      // Primitive RPC — routed through panel or mock adapter.
      const { dispatchRpc } = await import('./rpc-dispatcher.js');
      return dispatchRpc(step.tool, step.params, routedAdapterRef.current);
    },
  });
  if (directorRouter) {
    logger.info({ methods: directorRouter.listMethods().length }, 'Director router wired');
  }

  const wsServer = await startWebSocketServer({
    host: config.server.host,
    port: config.server.wsPort,
    logger,
    fallbackAdapter: mockAdapter,
    requirePanelForMutation: config.server.requirePanelForMutation,
    onNlQuery: nlRouter
      ? async (input) => {
          if (!routedAdapterRef.current) throw new Error('Adapter not ready');
          return nlRouter(input, routedAdapterRef.current);
        }
      : undefined,
    onContext: (method, params) => contextRouter.dispatch(method, params),
    onStyle: (method, params) => styleRouter.dispatch(method, params),
    onCheckpoint: (method, params) => checkpointRouter.dispatch(method, params),
    onTelemetry: (method, params) => telemetryRouter.dispatch(method, params),
    onFirstRun: (method, params) => firstRunRouter.dispatch(method, params),
    onDirector: directorRouter
      ? (method, params) => directorRouter.dispatch(method, params)
      : undefined,
    // SAFE-1d — cho phép gọi composite (safe.*, context.* composite, …)
    // trực tiếp qua WS. compositeTools.current set sau startWebSocketServer
    // nên đọc lazily trong closure.
    onComposite: (method, params) => {
      // Pha 3 — auto-update: check/apply xu ly truoc composite.
      if (method === 'update.check') return checkForUpdate();
      if (method === 'update.apply') return Promise.resolve(applyUpdate());
      return compositeTools.current
        ? compositeTools.current.maybeHandle(method, params)
        : Promise.resolve(null);
    },
    // B4 — buildEditPlan với tiến độ per-clip (Gemini Vision) + Hủy.
    onBuildPlan: (params, ctx) =>
      compositeTools.current
        ? compositeTools.current.buildEditPlanProgress(params, ctx)
        : Promise.reject(new Error('composite tools chưa sẵn sàng')),
    // Op DÀI (HUD) — route 1 chỗ tới composite method tương ứng kèm ctx (tiến độ + Hủy).
    onProgressOp: (method, params, ctx) => {
      const ct = compositeTools.current;
      if (!ct) return Promise.reject(new Error('composite tools chưa sẵn sàng'));
      const p = (params ?? {}) as Record<string, unknown>;
      switch (method) {
        case 'recut.analyzeTimeline':
          return ct.recutAnalyzeTimeline(
            p as { useAudio?: boolean; useGemini?: boolean; geminiMode?: string },
            ctx
          );
        case 'recut.applyTimelineColors':
          return ct.recutApplyTimelineColors(
            (p.labels as { label: string }[]) ?? [],
            p.opts as Record<string, number> | undefined,
            ctx
          );
        case 'recut.splitInPlace':
          return ct.recutSplitInPlace();
        case 'auto.splitSelection':
          return ct.autoSplitSelection(p as { scope?: 'selection' | 'track' }, ctx);
        case 'recut.separateAudioTracks':
          return ct.recutSeparateAudioTracks(ctx);
        case 'recut.antiDupTimeline':
          return ct.recutAntiDupTimeline(
            p as { color?: boolean; colorIntensity?: number; zoom?: boolean; zoomPct?: number },
            ctx
          );
        case 'auto.buildCut':
          return ct.autoBuildCut(
            p as { filter?: boolean; trim?: boolean; reorder?: boolean; threshold?: number; handleSec?: number; goal?: string },
            ctx
          );
        case 'auto.filterBad':
          return ct.autoFilterBad(p as { threshold?: number }, ctx);
        case 'auto.trimDead':
          return ct.autoTrimDead(p as { handleSec?: number }, ctx);
        case 'auto.reorderByStory':
          return ct.autoReorderByStory(p as { goal?: string }, ctx);
        case 'auto.transitions':
          return ct.autoTransitions(p as { durationScale?: number; labels?: { label: string }[]; preset?: string }, ctx);
        case 'auto.renameByScene':
          return ct.autoRenameByScene(p as { geminiMode?: string }, ctx);
        case 'auto.correctShots':
          return ct.autoCorrectShots(p as { normalize?: 'off' | 'moderate' | 'strong' }, ctx);
        case 'auto.applyLook':
          return ct.autoApplyLook(p as { look?: string; defaultPreset?: string; intensity?: number }, ctx);
        case 'auto.smoothFaces':
          return ct.autoSmoothFaces(
            p as { minFaceAreaPct?: number; smoothing?: number; skinDetail?: number; contrast?: number },
            ctx
          );
        case 'auto.colorByScene':
          return ct.autoColorByScene(
            p as { look?: string; defaultPreset?: string; normalize?: 'off' | 'moderate' | 'strong' },
            ctx
          );
        case 'auto.runRough':
          return ct.autoRunRough(
            p as {
              filter?: boolean;
              trim?: boolean;
              reorder?: boolean;
              rename?: boolean;
              transitions?: boolean;
              color?: boolean;
              threshold?: number;
              handleSec?: number;
              goal?: string;
              geminiMode?: string;
              colorLook?: string;
            },
            ctx
          );
        case 'recut.runPipeline':
          return ct.recutRunPipeline(
            p as {
              split?: boolean;
              analyze?: boolean;
              color?: boolean;
              audio?: boolean;
              antidup?: boolean;
              geminiMode?: string;
              colorIntensity?: number;
              zoomPct?: number;
              labels?: { label: string }[];
            },
            ctx
          );
        default:
          return Promise.reject(new Error(`unknown progress op: ${method}`));
      }
    },
  });
  logger.info({ port: config.server.wsPort }, 'WebSocket server listening');

  routedAdapterRef.current = new RemotePremiereAdapter(
    async <T>(method: string, params?: unknown): Promise<T> => {
      if (wsServer.isPanelConnected()) {
        return wsServer.panelCall<T>(method, params);
      }
      const { dispatchRpc } = await import('./rpc-dispatcher.js');
      return (await dispatchRpc(method, params, mockAdapter)) as T;
    }
  );

  // Now that routedAdapterRef is live, instantiate the composite tools so
  // the director's toolDispatch closure (defined above) can reach them.
  compositeTools.current = new CompositeTools({
    adapter: routedAdapterRef.current,
    logger,
    checkpoints: checkpointStore,
    // Gọi thẳng method panel-only (timeline.insertClips) cho assembleSequence.
    rawPanelCall: <T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> =>
      wsServer.panelCall<T>(method, params, timeoutMs),
  });
  logger.info({ methods: compositeTools.current.listMethods().length }, 'Composite tools wired');

  const mcpServer = await startMcpServer({
    logger,
    adapter: routedAdapterRef.current,
    contextDispatch: (method, params) => contextRouter.dispatch(method, params),
  });
  logger.info({ tools: mcpServer.toolCount }, 'MCP server ready');

  // P5.01d — discover + activate plugins under plugins/<id>/
  const pluginsDir = process.env.DIRECTORAI_PLUGINS_DIR ?? path.resolve(process.cwd(), 'plugins');
  const loadedPlugins = await loadAllPlugins({
    pluginsDir,
    adapter: routedAdapterRef.current,
    logger,
    hooks: {
      onStyleRegistered: (id) => logger.info({ plugin: id }, 'plugin registered a style'),
      onEffectRegistered: (id) => logger.info({ plugin: id }, 'plugin registered an effect'),
      onToolRegistered: (id, def) =>
        logger.info({ plugin: id, tool: def.name }, 'plugin registered a tool'),
      onTelemetryEmit: (id, event) => {
        try {
          telemetryClient.emit(event);
        } catch {
          logger.warn({ plugin: id }, 'plugin telemetry event dropped');
        }
      },
    },
  });
  logger.info({ count: loadedPlugins.length }, 'plugins ready');

  const shutdown = (signal: string): void => {
    logger.info({ signal }, 'Shutting down');
    void deactivateAll(loadedPlugins)
      .then(() => wsServer.close())
      .then(() => process.exit(0));
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err: unknown) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
