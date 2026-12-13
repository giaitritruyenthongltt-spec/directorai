import React, { useEffect, useState, useCallback } from 'react';
import { Header } from './components/Header.js';
import { ChatLog } from './components/ChatLog.js';
import { CommandBar } from './components/CommandBar.js';
import { StatusBar } from './components/StatusBar.js';
import { ProgressBar } from './components/ProgressBar.js';
import { ConsentDialog } from './components/ConsentDialog.js';
import { FirstRunWizard } from './components/FirstRunWizard.js';
import { OnboardingTour } from './components/OnboardingTour.js';
// L2 — replaced lazy() with static imports. UXP's chunk-loader behaviour
// in Premiere 26 may differ from web browsers; lazy() risked a silent
// chunk 404 that would leave the panel blank with no error visible.
// (StylePicker BỎ — audit: demo dữ liệu giả, lạc khỏi luồng thật.)
import { ContextTab } from './components/ContextTab.js';
import { DirectorTab } from './components/DirectorTab.js';
import { AutoTab } from './components/AutoTab.js';
import { FilmTab } from './components/FilmTab.js';
import { RecutTab } from './components/RecutTab.js';
import { AnalysisTab } from './components/AnalysisTab.js';
import { wsClient, type ConnectionState, type LogEntry } from './bridge/ws-client.js';
import { SessionProvider } from './state/session.js';
import { Icon, type IconName } from './components/Icon.js';
import { LogDrawer } from './components/LogDrawer.js';
import { initLogCapture, pushLog, setLogSink } from './bridge/log-store.js';
import './styles/tokens.css';
import './App.css';

export type ActiveTab = 'film' | 'auto' | 'recut' | 'analysis' | 'director' | 'chat' | 'context';

/** R1 — Nhãn + ICON (SVG, không tofu) cho từng tab. */
const TAB_META: Record<ActiveTab, { label: string; icon: IconName }> = {
  film: { label: 'Phim dài (mẫu)', icon: 'film' },
  auto: { label: 'Tự động', icon: 'zap' },
  recut: { label: 'Tách & Tái dựng', icon: 'scissors' },
  analysis: { label: 'Báo cáo', icon: 'report' },
  director: { label: 'Đạo diễn', icon: 'clapperboard' },
  chat: { label: 'Trò chuyện', icon: 'chat' },
  context: { label: 'Ngữ cảnh', icon: 'sliders' },
};

/**
 * P5a (UX gộp v2) — CHỈ 2 cửa. Mọi cách "tạo phim" về 1 nhóm để hết phân tán/trùng:
 *   • Dựng phim = Tự động (CHÍNH — tự chọn module + màu + tốc độ + Dựng&Xuất closed-loop)
 *     + Đạo diễn (ra lệnh bằng lời, AI quyết hết) + Tách&Tái dựng (re-edit nguồn dài).
 *   • Khác = Báo cáo (phân tích) + Chat + Phim dài (template) + Ngữ cảnh (sidecar thô).
 * 3 surface dựng phim giờ cùng group "Dựng phim" → người mới đi 1 đường rõ folder→phim.
 * Mọi tab vẫn dùng được; chỉ sắp lại. Mặc định = Tự động.
 */
const TAB_GROUPS: { id: string; label: string; icon: IconName; tabs: ActiveTab[] }[] = [
  { id: 'build', label: 'Dựng phim', icon: 'zap', tabs: ['auto', 'director', 'recut'] },
  { id: 'other', label: 'Khác', icon: 'sliders', tabs: ['analysis', 'chat', 'film', 'context'] },
];

/** Restore a checkpoint into the chat log if it was created recently (< 5 min). */
const RECENT_CHECKPOINT_MS = 5 * 60_000;

interface CheckpointPayload {
  id: string;
  label: string;
  createdAt: number;
  project?: { metadata?: { name?: string } };
  activeSequence?: { id: string; name?: string } | null;
}

export function App(): React.ReactElement {
  const [connState, setConnState] = useState<ConnectionState>('disconnected');
  const [logs, setLogs] = useState<LogEntry[]>([]);
  // P1c — cửa mặc định = Tự động (luồng dựng-phim hoàn chỉnh nhất, có closed-loop).
  const [activeTab, setActiveTab] = useState<ActiveTab>('auto');
  // Pha 3 — banner "có bản mới" (server tự fetch latest.json khi mở).
  const [upd, setUpd] = useState<{
    available: boolean;
    webBuild: number;
    version?: string;
    notes?: string;
  } | null>(null);
  const [updBusy, setUpdBusy] = useState(false);
  const [updMsg, setUpdMsg] = useState<string | null>(null);
  // Version badge — hien so build dang chay (localBuild tu update.check).
  const [buildNo, setBuildNo] = useState<number | null>(null);

  // UI8 — Đồng bộ theme với host Premiere (sáng/tối). Đọc 1 lần khi mở.
  useEffect(() => {
    void import('./bridge/uxp-api.js').then(({ getHostTheme }) => {
      const t = getHostTheme();
      if (t && typeof document !== 'undefined') {
        document.documentElement.setAttribute('data-theme', t);
      }
    });
  }, []);

  // Pha 3 — kiểm tra bản mới: khi mở panel + ĐỊNH KỲ 20 phút (để nhân viên ĐANG
  // làm việc cũng tự thấy banner khi admin phát hành bản mới, không cần nạp lại panel).
  useEffect(() => {
    const check = (): void => {
      void wsClient
        .call<{
          available: boolean;
          localBuild: number;
          webBuild: number;
          version?: string;
          notes?: string;
        }>('update.check')
        .then((r) => {
          // Giữ build ĐÃ BIẾT: không lật N->0 khi 1 lần đọc lỗi/đang-ghi (tránh "build 0" chớp).
          if (typeof r?.localBuild === 'number')
            setBuildNo((prev) => (r.localBuild > 0 ? r.localBuild : (prev ?? r.localBuild)));
          if (r?.available) setUpd(r);
        })
        .catch(() => {
          /* host offline / server chưa sẵn → bỏ qua, không chặn việc */
        });
    };
    const t = setTimeout(check, 2500); // chờ WS kết nối xong
    const iv = setInterval(check, 20 * 60 * 1000); // định kỳ 20 phút
    return () => {
      clearTimeout(t);
      clearInterval(iv);
    };
  }, []);

  // Box log trong panel — bắt console/lỗi để check bug không cần UDT.
  useEffect(() => {
    initLogCapture();
    // P3 — đẩy warn/error ra server ops.log (bền sau reload/crash panel).
    setLogSink((it) => {
      try {
        wsClient.notify('_panel.log', it);
      } catch {
        // bỏ qua nếu WS chưa sẵn sàng
      }
    });
    return () => setLogSink(null);
  }, []);

  // L1 — Send mount lifecycle + global error events to server log
  // so we can debug panel render failures without UDT DevTools.
  useEffect(() => {
    // Defer notify by one tick so wsClient WebSocket has a chance to open.
    const sendAlive = (): void => {
      try {
        wsClient.notify('_panel.lifecycle', {
          phase: 'mounted',
          ts: Date.now(),
          ua: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
        });
      } catch {
        // ignore — WS not open yet, the connect handler will eventually fire
      }
    };
    const aliveTimer = setInterval(sendAlive, 5000);
    setTimeout(sendAlive, 500);

    const onErr = (e: ErrorEvent): void => {
      try {
        wsClient.notify('_panel.error', {
          message: e.message,
          filename: e.filename,
          lineno: e.lineno,
          colno: e.colno,
          stack: e.error?.stack,
          ts: Date.now(),
        });
      } catch {
        // ignore
      }
    };
    const onReject = (e: PromiseRejectionEvent): void => {
      try {
        wsClient.notify('_panel.error', {
          message: `unhandledrejection: ${String(e.reason)}`,
          stack: e.reason instanceof Error ? e.reason.stack : undefined,
          ts: Date.now(),
        });
      } catch {
        // ignore
      }
    };
    window.addEventListener('error', onErr);
    window.addEventListener('unhandledrejection', onReject);
    return () => {
      clearInterval(aliveTimer);
      window.removeEventListener('error', onErr);
      window.removeEventListener('unhandledrejection', onReject);
    };
  }, []);

  useEffect(() => {
    const unsubState = wsClient.onStateChange((s) => {
      setConnState(s);
      if (s === 'connected') {
        // P4.07 — ask the server for the most recent checkpoint and, if it
        // looks like a session that was cut short (< 5 min ago), surface a
        // recovery hint instead of starting blank.
        void wsClient
          .call<CheckpointPayload | null>('checkpoint.latest')
          .then((ckpt) => {
            if (!ckpt) return;
            const age = Date.now() - ckpt.createdAt;
            if (age > RECENT_CHECKPOINT_MS) return;
            const seqName = ckpt.activeSequence?.name ?? '(no active sequence)';
            const projName = ckpt.project?.metadata?.name ?? 'project';
            setLogs((prev) => [
              {
                id: `recovery_${ckpt.id}`,
                ts: Date.now(),
                type: 'info',
                result: `Recovered from checkpoint "${ckpt.label}" — ${projName} / ${seqName} (${Math.round(age / 1000)}s ago)`,
              },
              ...prev,
            ]);
          })
          .catch(() => {
            // No checkpoint router or no snapshots — silent.
          });
      }
    });
    const unsubLog = wsClient.onLog((entry) => {
      setLogs((prev) => [entry, ...prev].slice(0, 500)); // keep last 500 entries
      // Đổ vào box Nhật ký vận hành (lọc lỗi/ngữ cảnh nhanh).
      const label = entry.method ? `${entry.type} · ${entry.method}` : entry.type;
      const detail =
        entry.error ?? (entry.result !== undefined ? JSON.stringify(entry.result) : undefined);
      pushLog(
        entry.error ? 'error' : 'info',
        'ws',
        entry.error ? `${label}: ${entry.error}` : label,
        detail
      );
    });
    wsClient.connect();
    return () => {
      unsubState();
      unsubLog();
    };
  }, []);

  const handleCommand = useCallback(async (cmd: string) => {
    const trimmed = cmd.trim();
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();

    // Quick shortcuts for read-only ops, bypass LLM cost
    const shortcuts: Record<string, () => Promise<unknown>> = {
      'get project': () => wsClient.call('project.get'),
      project: () => wsClient.call('project.get'),
      'list sequences': () => wsClient.call('project.listSequences'),
      sequences: () => wsClient.call('project.listSequences'),
      'list transitions': () => wsClient.call('transition.list'),
    };

    try {
      if (shortcuts[lower]) {
        await shortcuts[lower]();
        return;
      }
      if (lower.startsWith('list clips')) {
        const seq = await wsClient.call<{ id: string } | null>('project.getActiveSequence');
        if (seq) await wsClient.call('timeline.listClips', { sequenceId: seq.id });
        return;
      }

      // Everything else → LLM-driven natural-language router on the server
      await wsClient.call('nl.query', { prompt: trimmed });
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      pushLog('error', 'cmd', m);
      setLogs((prev) => [
        { id: String(Date.now()), ts: Date.now(), type: 'error', error: m },
        ...prev,
      ]);
    }
  }, []);

  return (
    <div className="app">
      <Header connState={connState} onReconnect={() => wsClient.connect()} />
      {buildNo != null && (
        <div
          style={{ fontSize: 11, opacity: 0.55, padding: '2px 12px', textAlign: 'right' }}
          title="Phiên bản DirectorAI đang chạy"
        >
          DirectorAI · build {buildNo}
        </div>
      )}
      {upd?.available && (
        <div
          style={{
            background: 'var(--accent, #2d6cdf)',
            color: '#fff',
            padding: '8px 12px',
            fontSize: 13,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              🔔 Có bản mới <b>{upd.version ?? `build ${upd.webBuild}`}</b>
              {upd.notes ? ` — ${upd.notes}` : ''}
            </span>
            <button
              type="button"
              disabled={updBusy}
              onClick={() => {
                setUpdBusy(true);
                setUpdMsg('Đang khởi động trình cập nhật…');
                void wsClient
                  .call<{ spawned: boolean; error?: string }>('update.apply')
                  .then((r) => {
                    setUpdMsg(
                      r?.spawned
                        ? 'Trình cập nhật đang chạy ở cửa sổ riêng. Plugin sẽ tắt & bật lại — sau đó hãy NẠP LẠI panel (hoặc mở lại Premiere).'
                        : `Không khởi động được: ${r?.error ?? '?'}`
                    );
                  })
                  .catch((e) => setUpdMsg(`Lỗi: ${e instanceof Error ? e.message : String(e)}`))
                  .finally(() => setUpdBusy(false));
              }}
              style={{ padding: '3px 12px', cursor: 'pointer', fontWeight: 600 }}
            >
              {updBusy ? 'Đang cập nhật…' : 'Cập nhật'}
            </button>
            <button
              type="button"
              onClick={() => setUpd(null)}
              style={{ padding: '3px 10px', cursor: 'pointer', background: 'transparent', color: '#fff', border: '1px solid rgba(255,255,255,0.5)' }}
            >
              Để sau
            </button>
          </div>
          <div style={{ fontSize: 11, opacity: 0.9 }}>
            ⚠ Lưu dự án Premiere trước khi bấm — dịch vụ sẽ khởi động lại (~1-2 phút), xong nạp lại panel.
          </div>
          {updMsg && <div style={{ fontSize: 12, opacity: 0.95 }}>{updMsg}</div>}
        </div>
      )}
      {(() => {
        const group = TAB_GROUPS.find((g) => g.tabs.includes(activeTab)) ?? TAB_GROUPS[0]!;
        return (
          <>
            {/* Tầng 1 — nhóm. Dùng <div role=button> (KHÔNG <button>) vì UXP
                <button> nuốt icon span; <div> render icon đúng. */}
            <nav className="tab-groups">
              {TAB_GROUPS.map((g) => (
                <div
                  key={g.id}
                  role="button"
                  tabIndex={0}
                  className={`tab-group-btn ${g.id === group.id ? 'active' : ''}`}
                  onClick={() => setActiveTab(g.tabs[0]!)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setActiveTab(g.tabs[0]!);
                  }}
                >
                  <Icon name={g.icon} size={15} />
                  <span>{g.label}</span>
                </div>
              ))}
            </nav>
            {/* Tầng 2 — tab con (ẩn nếu nhóm chỉ 1 tab) */}
            {group.tabs.length > 1 && (
              <nav className="tabs">
                {group.tabs.map((tab) => (
                  <div
                    key={tab}
                    role="button"
                    tabIndex={0}
                    className={`tab-btn ${activeTab === tab ? 'active' : ''}`}
                    onClick={() => setActiveTab(tab)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') setActiveTab(tab);
                    }}
                  >
                    <Icon name={TAB_META[tab].icon} size={14} />
                    <span>{TAB_META[tab].label}</span>
                  </div>
                ))}
              </nav>
            )}
          </>
        );
      })()}
      <SessionProvider>
        <main className="main-content">
          {activeTab === 'film' && <FilmTab />}
          {activeTab === 'auto' && <AutoTab />}
          {activeTab === 'recut' && <RecutTab />}
          {activeTab === 'director' && <DirectorTab />}
          {activeTab === 'analysis' && <AnalysisTab />}
          {activeTab === 'chat' && <ChatLog entries={logs} />}
          {activeTab === 'context' && <ContextTab />}
        </main>
      </SessionProvider>
      <ProgressBar />
      <LogDrawer />
      <CommandBar onSubmit={handleCommand} disabled={connState !== 'connected'} />
      <StatusBar connState={connState} />
      <FirstRunWizard />
      <ConsentDialog />
      <OnboardingTour />
    </div>
  );
}
