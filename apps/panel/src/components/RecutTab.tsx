/**
 * RecutTab — "Tách & Tái dựng" (Lane A + Lane B).
 *
 * Lane A (Premiere): "Phân mảnh cảnh" (analyze adaptive/content + thumbnail + gom
 * cảnh, hoặc Premiere SED) → "Tái dựng" (rename + tỉa) → cut-list FCPXML editable.
 * Lane B (headless FFmpeg/Demucs): flip/crop/màu/grain + tách/bỏ/thay BGM
 * (single-file). Tất cả ĐÃ triển khai.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { wsClient } from '../bridge/ws-client.js';
import { fixHint } from '../bridge/error-hints.js';
// Picker chọn nguồn — gọi THẲNG uxp-api (thao tác panel-thuần, không round-trip server).
import {
  listProjectVideos,
  pickVideoFile,
  seekTo,
  getActiveSequenceName,
} from '../bridge/uxp-api.js';
import { Section, Button, Badge, ErrorBox } from './ui/primitives.js';
import { HelpButton } from './HelpButton.js';
import { LOOKS } from './ColorLookPicker.js';
import './RecutTab.css';

/** Cờ các bước của pipeline "Chạy tất cả" (dùng cho resume). */
type PipeFlag = 'split' | 'analyze' | 'color' | 'audio' | 'antidup';

interface Scene {
  index: number;
  startSec: number;
  durationSec: number;
  endSec?: number;
  thumb?: string | null;
}
interface SceneGroup {
  index: number;
  startSec: number;
  durationSec: number;
  shotCount: number;
  shotIndices: number[];
  label?: string | null;
}
interface DetectResult {
  sequenceId?: string;
  sequenceName?: string;
  sceneCount?: number;
  scenes?: Scene[];
  groups?: SceneGroup[];
  detector?: string;
  fps?: number;
  method?: 'premiere' | 'analyze';
  error?: string;
}
type DetectMethod = 'premiere' | 'analyze';
type Detector = 'content' | 'adaptive';
const THR_DEFAULT: Record<Detector, number> = { content: 27, adaptive: 3 };
interface DedupStep {
  clipId: string;
  op: string;
  ok: boolean;
  error?: string;
}
interface DedupResult {
  applied: number;
  sceneCount: number;
  checkpointId: string | null;
  steps: DedupStep[];
}

// Phân tích cảnh quay (local CLIP+PANNs+motion+quality)
interface ShotResult {
  index: number;
  start_sec: number;
  duration_sec: number;
  label: string;
  confidence: number;
  motion: number;
  quality: number;
  clip_label: string;
  audio_tags: string[];
  timelineStart?: number; // vị trí trên timeline (đường analyzeTimeline) — cho seek
  source?: string; // 'local' | 'gemini' (đoạn được escalate)
}
interface ShotAssessment {
  shotCount: number;
  totalDurationSec?: number;
  distributionPct: Record<string, number>;
  climaxPct: number;
  fillerPct: number;
  avgQuality: number;
  lowQualityShots: number[];
  warnings: string[];
}
interface ShotAnalysisResult {
  shots?: ShotResult[];
  assessment?: ShotAssessment;
}
// Màu theo loại cảnh (HTML — bù việc Premiere không đổ-màu-clip per-đoạn được).
const LABEL_COLOR: Record<string, string> = {
  'bắn nhau': '#c0392b', // đỏ sẫm
  'nổ / cao trào': '#e74c3c', // đỏ tươi
  'cận chiến': '#e67e22', // cam
  'hành động / di chuyển': '#2980b9', // xanh dương
  'giới thiệu vũ khí': '#16a085', // xanh ngọc
  'diễn / tĩnh': '#7f8c8d', // xám
  hài: '#f1c40f', // vàng
};
const mmss = (s: number): string =>
  `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * Collapsible — nhóm gập được (UXP render `<details>` không ổn định → dùng state).
 * Dùng để hạ các khối phụ (xem-trước, chống-trùng re-upload) xuống dưới nút chính.
 */
function Collapsible(props: {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const [open, setOpen] = useState<boolean>(props.defaultOpen ?? false);
  return (
    <section className="ui-section recut-collapsible">
      <div
        className="recut-collapsible-head"
        role="button"
        tabIndex={0}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') setOpen((o) => !o);
        }}
        style={{
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          fontWeight: 600,
        }}
      >
        <span style={{ display: 'inline-block', width: 14 }}>{open ? '▾' : '▸'}</span>
        <span>{props.title}</span>
      </div>
      {open && <div style={{ marginTop: 8 }}>{props.children}</div>}
    </section>
  );
}

/** Bảng kết quả Phân tích cảnh quay (dùng chung cho đường timeline + sidecar). */
function ShotResultsView({ res }: { res: ShotAnalysisResult }): React.ReactElement | null {
  const a = res.assessment;
  const shots = res.shots ?? [];
  if (!a) return null;
  return (
    <div className="recut-result">
      <div className="recut-note" style={{ fontWeight: 600, marginBottom: 4 }}>
        Phân bố loại (theo thời lượng):
      </div>
      {Object.entries(a.distributionPct ?? {})
        .sort((x, y) => y[1] - x[1])
        .map(([lbl, pct]) => (
          <div key={lbl} style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '3px 0' }}>
            <span style={{ width: 92, fontSize: 12 }}>{lbl}</span>
            <div style={{ flex: 1, background: '#222', borderRadius: 3, height: 14 }}>
              <div
                style={{
                  width: `${pct}%`,
                  height: '100%',
                  background: LABEL_COLOR[lbl] ?? '#888',
                  borderRadius: 3,
                }}
              />
            </div>
            <span style={{ width: 42, textAlign: 'right', fontSize: 12 }}>{pct}%</span>
          </div>
        ))}
      <div className="recut-note" style={{ marginTop: 4 }}>
        Cao trào <b>{a.climaxPct}%</b> · Filler <b>{a.fillerPct}%</b> · Chất lượng TB{' '}
        <b>{a.avgQuality}</b>
      </div>
      {(a.warnings ?? []).map((w, i) => (
        <div key={i} className="recut-step bad">
          ⚠️ {w}
        </div>
      ))}
      {shots.length > 0 && (
        <div className="recut-scenes" style={{ marginTop: 6 }}>
          {shots.map((s) => {
            const at = s.timelineStart ?? s.start_sec;
            return (
              <div
                key={s.index}
                className="recut-scene-row"
                role="button"
                tabIndex={0}
                title="Bấm để nhảy playhead tới đoạn này"
                onClick={() => void seekTo(at)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void seekTo(at);
                }}
                style={{
                  borderLeft: `4px solid ${LABEL_COLOR[s.label] ?? '#888'}`,
                  paddingLeft: 6,
                  cursor: 'pointer',
                }}
              >
                <span className="recut-scene-i">
                  #{s.index + 1} · {mmss(at)}
                </span>
                <Badge tone="accent">{s.label}</Badge>
                {s.source === 'gemini' && (
                  <span title="Gemini phán (đoạn khó)" style={{ color: '#9b59b6', fontSize: 11 }}>
                    ⓖ
                  </span>
                )}
                <span className="recut-scene-t">{Math.round(s.confidence * 100)}%</span>
                <span className="recut-scene-at">
                  q{s.quality}
                  {s.audio_tags && s.audio_tags.length ? ` · ${s.audio_tags[0]}` : ''}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function RecutTab(): React.ReactElement {
  const [videoPath, setVideoPath] = useState('');
  // MVP picker — chọn video TỪ bin project thay vì gõ path tay (đóng bug gõ-sai-path).
  const [binVideos, setBinVideos] = useState<{ name: string; path: string }[]>([]);
  const [loadingBin, setLoadingBin] = useState(false);
  const [binFilter, setBinFilter] = useState('');
  const [detecting, setDetecting] = useState(false);
  const [det, setDet] = useState<DetectResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Cắt IN-PLACE — SED razor thẳng clip trong sequence đang mở (không import).
  const [splitting, setSplitting] = useState(false);
  const [splitRes, setSplitRes] = useState<{
    sequenceName?: string | null;
    before?: number;
    after?: number;
    added?: number;
    usedSelection?: boolean;
    error?: string;
  } | null>(null);

  // Phương pháp phân mảnh + độ-nhạy (tùy chỉnh được)
  const [method, setMethod] = useState<DetectMethod>('analyze');
  const [detector, setDetector] = useState<Detector>('adaptive');
  const [threshold, setThreshold] = useState<number>(THR_DEFAULT.adaptive);
  const [minLen, setMinLen] = useState<number>(1.0);
  const [thumbs, setThumbs] = useState<boolean>(true);
  const [groupOn, setGroupOn] = useState<boolean>(false);
  const [semanticOn, setSemanticOn] = useState<boolean>(false); // A3 — nhãn Gemini
  // A4 — hiệu chỉnh: so sánh detector/ngưỡng
  const [cmpBusy, setCmpBusy] = useState(false);
  const [cmpRows, setCmpRows] = useState<
    | { label: string; sceneCount: number; minDur: number; medianDur: number; maxDur: number }[]
    | null
  >(null);

  const changeDetector = (d: Detector): void => {
    setDetector(d);
    setThreshold(THR_DEFAULT[d]); // đổi ngưỡng mặc định theo detector
  };

  const compareDetectors = async (): Promise<void> => {
    const path = videoPath.trim();
    if (!path) {
      setErr('Hãy nhập đường dẫn video.');
      return;
    }
    setErr(null);
    setCmpBusy(true);
    setCmpRows(null);
    try {
      const r = await wsClient.call<{ rows: NonNullable<typeof cmpRows> }>(
        'recut.compareDetectors',
        { videoPath: path }
      );
      setCmpRows(r.rows ?? null);
    } catch (e) {
      setErr(`[So sánh] ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setCmpBusy(false);
    }
  };

  // Checklist tái dựng
  const [optRename, setOptRename] = useState(true);
  const [optTrim, setOptTrim] = useState(false);
  const [trimSec, setTrimSec] = useState(0.15);
  const [applying, setApplying] = useState(false);
  const [dedup, setDedup] = useState<DedupResult | null>(null);

  // R4 — cut-list → FCPXML editable
  const [cutlistBusy, setCutlistBusy] = useState(false);
  const [cutlistRes, setCutlistRes] = useState<{ path?: string; clips?: number } | null>(null);

  // Phân tích cảnh quay
  const [analyzing, setAnalyzing] = useState(false);
  const [shotRes, setShotRes] = useState<ShotAnalysisResult | null>(null);
  const [labeling, setLabeling] = useState(false);
  const [labelRes, setLabelRes] = useState<string | null>(null);
  const [sepTracks, setSepTracks] = useState(false);
  const [sepTracksRes, setSepTracksRes] = useState<string | null>(null);
  const [antiDup, setAntiDup] = useState(false);
  const [antiDupRes, setAntiDupRes] = useState<string | null>(null);
  const [geminiMode, setGeminiMode] = useState<'off' | 'escalate' | 'full'>('full');
  // Chống trùng trên timeline — lever bật/tắt + cường độ (chỉnh được)
  const [adColor, setAdColor] = useState(true);
  const [adColorAmp, setAdColorAmp] = useState(1.0);
  const [adZoom, setAdZoom] = useState(true);
  const [adZoomPct, setAdZoomPct] = useState(5);
  // 🎨 Màu Lumetri (dùng lại auto.* — cùng engine tab Tự động, cùng timeline)
  const [colorLook, setColorLook] = useState('teal_orange');
  const [colorNorm, setColorNorm] = useState<'off' | 'moderate' | 'strong'>('moderate');
  const [colorIntensity, setColorIntensity] = useState(100);
  const [correctBusy, setCorrectBusy] = useState(false);
  const [correctRes, setCorrectRes] = useState<string | null>(null);
  const [lookBusy, setLookBusy] = useState(false);
  const [lookRes, setLookRes] = useState<string | null>(null);
  // 🚀 Pipeline 1-nút — tích chọn bước (mặc định tất cả), chạy lần lượt đúng thứ tự
  const [piping, setPiping] = useState(false);
  const [pipeRes, setPipeRes] = useState<string | null>(null);
  // P1 — RESUME: khi pipeline dừng, lưu bước CÒN LẠI + nhãn đã phân tích để "Tiếp tục".
  const [resumeCtx, setResumeCtx] = useState<{
    flags: Record<PipeFlag, boolean>;
    labels?: { label: string }[];
  } | null>(null);
  const [pSplit, setPSplit] = useState(true);
  const [pAnalyze, setPAnalyze] = useState(true);
  const [pColor, setPColor] = useState(true);
  const [pAudio, setPAudio] = useState(true);
  const [pAntidup, setPAntidup] = useState(true);
  const [activeSeq, setActiveSeq] = useState<string | null>(null);

  // MVP — đọc danh sách video trong project (bin) THẲNG từ uxp-api (panel-side).
  const loadBinVideos = useCallback(async (): Promise<void> => {
    setLoadingBin(true);
    try {
      const r = await listProjectVideos();
      setBinVideos(Array.isArray(r) ? r : []);
    } catch {
      setBinVideos([]); // không-UXP / lỗi → để trống, vẫn gõ/picker được
    } finally {
      setLoadingBin(false);
    }
  }, []);
  useEffect(() => {
    void loadBinVideos();
  }, [loadBinVideos]);

  // Tiến độ + Hủy của phân tích/đổ-màu hiện ở HUD chung <ProgressBar> (App) —
  // RecutTab không tự subscribe nữa (1 nguồn sự thật, chống trùng).

  // Poll tên sequence ĐANG thao tác (~1.5s) → hiện trên nút "Chạy tất cả" để biết
  // chắc đang nhắm sequence nào (mọi op dùng getActiveSequence). Tạm dừng khi đang chạy.
  useEffect(() => {
    let alive = true;
    const tick = async (): Promise<void> => {
      if (piping || analyzing || labeling || sepTracks || antiDup) return; // tránh contend khi op chạy
      const n = await getActiveSequenceName();
      if (alive && n !== null) setActiveSeq(n);
    };
    void tick();
    const idv = setInterval(() => void tick(), 1500);
    return () => {
      alive = false;
      clearInterval(idv);
    };
  }, [piping, analyzing, labeling, sepTracks, antiDup]);

  // Picker file NATIVE cho video CHƯA import vào project.
  const pickExternal = async (): Promise<void> => {
    try {
      const p = await pickVideoFile();
      if (p) setVideoPath(p);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };


  // Tách 3 dòng tiếng (voice/tiếng động/nhạc) → A2/A3/A4 + mute A1. Composite có
  // HUD (tiến độ) + checkpoint. Demucs 4-stem map: vocals→A2, drums→A3, other+bass→A4.
  const separateToTracks = async (): Promise<void> => {
    setErr(null);
    setSepTracks(true);
    setSepTracksRes(null);
    try {
      const r = await wsClient.call<{
        place?: { placed: number; total: number; muted: boolean; errors: string[] };
      }>('recut.separateAudioTracks', {});
      const pl = r.place;
      setSepTracksRes(
        pl
          ? `✓ Đặt ${pl.placed}/${pl.total} dòng: A2 voice · A3 tiếng động · A4 nhạc nền. A1 ${pl.muted ? 'đã mute' : 'CHƯA mute'}.${pl.errors?.length ? ' ⚠ ' + pl.errors.slice(0, 2).join('; ') : ''} (Ctrl+Z hoàn tác)`
          : 'Đã xong.'
      );
    } catch (e) {
      setSepTracksRes(`Lỗi: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSepTracks(false);
    }
  };

  // 🎚️ Cân màu Lumetri (khớp shot per-segment) — dùng lại engine tab Tự động.
  const runCorrect = async (): Promise<void> => {
    setErr(null);
    setCorrectBusy(true);
    setCorrectRes(null);
    try {
      const r = await wsClient.call<{ corrected: number; total: number; analyzed: number; normalize: string; errors?: string[] }>(
        'auto.correctShots',
        { normalize: colorNorm }
      );
      setCorrectRes(
        `✓ Cân ${r.corrected}/${r.total} clip (đo màu ${r.analyzed}/${r.total}, mức ${r.normalize}).${r.errors?.length ? ' ⚠ ' + r.errors[0] : ''} (Ctrl+Z hoàn tác)`
      );
    } catch (e) {
      setCorrectRes(`Lỗi: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setCorrectBusy(false);
    }
  };

  // 🎨 Đổ look — ưu tiên clip ĐANG CHỌN (adjustment layer); không chọn → per-clip.
  const runLook = async (): Promise<void> => {
    setErr(null);
    setLookBusy(true);
    setLookRes(null);
    try {
      const r = await wsClient.call<{ applied: number; total: number; look: string; intensity: number; mode: 'selection' | 'per-clip'; names?: string[]; errors?: string[] }>(
        'auto.applyLook',
        { look: colorLook, intensity: colorIntensity }
      );
      setLookRes(
        r.mode === 'selection'
          ? `✓ Đổ look "${r.look}" ${r.intensity}% lên clip đang chọn: ${(r.names || []).join(', ')}. (Ctrl+Z hoàn tác)`
          : `✓ Đổ look "${r.look}" ${r.intensity}% cho ${r.applied}/${r.total} clip (không chọn gì → toàn bộ).${r.errors?.length ? ' ⚠ ' + r.errors[0] : ''} (Ctrl+Z hoàn tác)`
      );
    } catch (e) {
      setLookRes(`Lỗi: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLookBusy(false);
    }
  };

  // Cắt cảnh NGAY trên sequence đang mở — Premiere SED razor tại chỗ, không
  // import, không tạo sequence mới. Undo = Ctrl+Z (focus timeline).
  // CHỐNG TRÙNG trên timeline (hợp nhất) — màu jitter + crop-zoom per-clip theo
  // lever bật/tắt + cường độ. Composite proven (Lumetri + Motion.Scale) + HUD + checkpoint.
  const runAntiDup = async (): Promise<void> => {
    if (!adColor && !adZoom) {
      setAntiDupRes('Hãy bật ít nhất 1 lever (màu / crop-zoom).');
      return;
    }
    setErr(null);
    setAntiDup(true);
    setAntiDupRes(null);
    try {
      const r = await wsClient.call<{
        colored: number;
        zoomed: number;
        total: number;
        errors: string[];
      }>('recut.antiDupTimeline', {
        color: adColor,
        colorIntensity: adColorAmp,
        zoom: adZoom,
        zoomPct: adZoomPct,
      });
      const parts: string[] = [];
      if (adColor) parts.push(`lệch màu ${r.colored}`);
      if (adZoom) parts.push(`crop-zoom ${r.zoomed}`);
      setAntiDupRes(
        `✓ ${parts.join(' + ')}/${r.total} clip (mỗi clip một kiểu).${r.errors?.length ? ' ⚠ ' + r.errors.slice(0, 2).join('; ') : ''} Kết hợp tách nhạc (A4) để mạnh nhất. Ctrl+Z hoàn tác.`
      );
    } catch (e) {
      setAntiDupRes(`Lỗi: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setAntiDup(false);
    }
  };

  // 🚀 PIPELINE — chạy lần lượt các bước đã tích, đúng thứ tự (server ép). Truyền nhãn
  // sẵn có (shotRes) để khỏi phân-tích lại nếu user bỏ tích "phân tích".
  // map tên bước (server) → cờ pipeline (để tính bước CÒN LẠI khi dừng → resume).
  const STEP_KEY: Record<string, PipeFlag> = {
    'Cắt cảnh': 'split',
    'Phân tích cảnh': 'analyze',
    'Đổ màu + ghi tên': 'color',
    'Tách 3 dòng tiếng': 'audio',
    'Chống trùng': 'antidup',
  };

  // P1 — RESUME: chạy pipeline với BỘ CỜ cho trước + nhãn sẵn (resume không phân
  // tích lại). Khi dừng → tính bước CÒN LẠI + lưu resumeCtx → hiện nút "Tiếp tục".
  const runPipelineWith = async (
    flags: Record<PipeFlag, boolean>,
    presetLabels?: { label: string }[]
  ): Promise<void> => {
    setErr(null);
    setPiping(true);
    setPipeRes(null);
    try {
      const r = await wsClient.call<{
        steps: { step: string; ok: boolean; detail?: string }[];
        stoppedAt: string | null;
        labels?: { label: string }[];
        colorDiag?: string[];
      }>('recut.runPipeline', {
        split: flags.split,
        analyze: flags.analyze,
        color: flags.color,
        audio: flags.audio,
        antidup: flags.antidup,
        geminiMode,
        colorIntensity: adColorAmp,
        zoomPct: adZoomPct,
        labels: presetLabels ?? (shotRes?.shots ?? []).map((s) => ({ label: s.label })),
      });
      const done = r.steps.filter((s) => s.ok).map((s) => s.step);
      if (r.stoppedAt) {
        // bước CÒN LẠI = cờ đã gửi - bước đã xong (ok).
        const doneKeys = new Set(
          r.steps.filter((s) => s.ok).map((s) => STEP_KEY[s.step]).filter(Boolean) as PipeFlag[]
        );
        const remaining: Record<PipeFlag, boolean> = {
          split: flags.split && !doneKeys.has('split'),
          analyze: flags.analyze && !doneKeys.has('analyze'),
          color: flags.color && !doneKeys.has('color'),
          audio: flags.audio && !doneKeys.has('audio'),
          antidup: flags.antidup && !doneKeys.has('antidup'),
        };
        const hasRemaining = (Object.values(remaining) as boolean[]).some(Boolean);
        // nhãn để resume: ưu tiên nhãn server vừa phân tích (khỏi phân tích lại).
        const keepLabels = r.labels && r.labels.length ? r.labels : presetLabels;
        setResumeCtx(hasRemaining ? { flags: remaining, labels: keepLabels } : null);
        const failed = r.steps.find((s) => !s.ok);
        const detail = failed?.detail ?? '';
        const hint = fixHint(detail);
        setPipeRes(
          [
            `⚠ DỪNG ở bước "${r.stoppedAt}".`,
            `✓ Đã xong: ${done.join(' → ') || '(chưa bước nào)'}`,
            detail ? `❌ Lý do: ${detail.slice(0, 200)}` : '',
            hint ? `👉 Cách sửa: ${hint}` : '👉 Mở Log (góc dưới panel) để xem chi tiết.',
            hasRemaining ? `▶ Sửa xong → bấm "Tiếp tục" để chạy tiếp từ bước còn lại (không làm lại).` : '',
            `↩ Hoặc Ctrl+Z trong Premiere để hoàn tác.`,
          ]
            .filter(Boolean)
            .join('\n')
        );
      } else {
        setResumeCtx(null);
        // JOB-LOG đổ màu: hiện luôn để soi (nhãn/overwrite/rename land ở đâu) — copy gửi được.
        const jl = r.colorDiag?.length ? `\n──── JOB-LOG ĐỔ MÀU ────\n${r.colorDiag.join('\n')}` : '';
        setPipeRes(`✓ Hoàn tất pipeline: ${done.join(' → ')}. Ctrl+Z hoàn tác.${jl}`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const hint = fixHint(msg);
      setPipeRes(`❌ Lỗi: ${msg}` + (hint ? `\n👉 Cách sửa: ${hint}` : ''));
    } finally {
      setPiping(false);
    }
  };

  const runPipeline = async (): Promise<void> => {
    if (!pSplit && !pAnalyze && !pColor && !pAudio && !pAntidup) {
      setPipeRes('Hãy tích ít nhất 1 bước.');
      return;
    }
    setResumeCtx(null);
    await runPipelineWith({
      split: pSplit,
      analyze: pAnalyze,
      color: pColor,
      audio: pAudio,
      antidup: pAntidup,
    });
  };

  const resumePipeline = async (): Promise<void> => {
    if (!resumeCtx) return;
    await runPipelineWith(resumeCtx.flags, resumeCtx.labels);
  };

  const splitInPlace = async (): Promise<void> => {
    setErr(null);
    setSplitRes(null);
    setSplitting(true);
    try {
      const r = await wsClient.call<NonNullable<typeof splitRes>>('recut.splitInPlace', {});
      setSplitRes(r);
      if (r?.error) setErr(r.error);
    } catch (e) {
      setErr(`[Cắt tại chỗ] ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSplitting(false);
    }
  };

  const detect = async (): Promise<void> => {
    setErr(null);
    setDedup(null);
    setDet(null);
    setCutlistRes(null); // B7 — bỏ kết quả FCPXML cũ khi phân mảnh lại
    const path = videoPath.trim();
    if (!path) {
      setErr('Hãy nhập đường dẫn video (vd E:\\T11\\tap1.mp4).');
      return;
    }
    setDetecting(true);
    try {
      if (method === 'analyze') {
        // Đường SIDECAR (PySceneDetect) — chọn detector + ngưỡng + xem-trước.
        const r = await wsClient.call<DetectResult>('recut.detectScenesSidecar', {
          videoPath: path,
          detector,
          threshold,
          minSceneLenSec: minLen,
          thumbnails: thumbs,
          group: groupOn,
          semantic: semanticOn,
        });
        setDet({ ...r, method: 'analyze' });
      } else {
        // Đường PREMIERE (native SED) — giữ sequence editable cho "Tái dựng".
        const r = await wsClient.call<DetectResult>('recut.detectScenes', { videoPath: path });
        if (r?.error) setErr(r.error);
        setDet({ ...r, method: 'premiere' });
      }
    } catch (e) {
      setErr(`[Phân mảnh] ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setDetecting(false);
    }
  };

  const rebuild = async (): Promise<void> => {
    if (!det?.sequenceId) return;
    setErr(null);
    setApplying(true);
    try {
      const r = await wsClient.call<DedupResult>('recut.applyDedup', {
        sequenceId: det.sequenceId,
        options: { rename: optRename, trimTailSec: optTrim ? trimSec : 0 },
      });
      setDedup(r);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setApplying(false);
    }
  };

  // ĐỔ MÀU nhãn + GIỮ TÊN từng clip timeline theo loại (frame-exact, audio nguyên). Gọi qua
  // server composite → tự CHIA CỬA SỔ 40 clip chống crash tích lũy + checkpoint. Undo: Ctrl+Z.
  const labelTimeline = async (): Promise<void> => {
    const shots = shotRes?.shots ?? [];
    if (!shots.length) return;
    setLabeling(true);
    setLabelRes(null);
    try {
      const r = await wsClient.call<{
        total: number;
        colored: number;
        named: number;
        maxDriftSec: number;
        errors: string[];
        lastIndex: number;
        diag?: string[];
      }>('recut.applyTimelineColors', { labels: shots.map((s) => ({ label: s.label })) });
      const drift = r.maxDriftSec > 0.04 ? ` ⚠ lệch ${r.maxDriftSec}s` : ' (lệch 0)';
      const done = r.lastIndex + 1;
      const jl = r.diag?.length ? `\n──── JOB-LOG ĐỔ MÀU ────\n${r.diag.join('\n')}` : '';
      setLabelRes(
        (r.errors?.length
          ? `⚠ Đổ màu ${r.colored}/${r.total}, tên ${r.named}, tới clip ${done}${drift}. Lỗi: ${r.errors.slice(0, 2).join('; ')}`
          : `✓ Đổ màu ${r.colored} + ghi tên ${r.named}/${r.total} clip${drift}. Audio nguyên. Ctrl+Z hoàn tác.`) + jl
      );
    } catch (e) {
      setLabelRes(`Lỗi: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLabeling(false);
    }
  };

  // Phân tích cảnh quay THẲNG trên timeline — các đoạn vừa "Cắt cảnh trên sequence".
  const analyzeTimeline = async (): Promise<void> => {
    setErr(null);
    setAnalyzing(true);
    setShotRes(null);
    try {
      const r = await wsClient.call<ShotAnalysisResult>('recut.analyzeTimeline', { geminiMode });
      setShotRes(r);
      if ((r?.assessment?.shotCount ?? 0) === 0)
        setErr('Chưa có đoạn nào trên timeline — hãy "Cắt cảnh trên sequence hiện tại" trước.');
    } catch (e) {
      setErr(`[Phân tích timeline] ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setAnalyzing(false);
    }
  };

  // Phân tích cảnh quay — phân loại + đánh giá các đoạn vừa phân mảnh (sidecar local).
  const analyzeShots = async (): Promise<void> => {
    const path = videoPath.trim();
    const sc = det?.scenes ?? [];
    if (!path || sc.length === 0) return;
    setErr(null);
    setAnalyzing(true);
    setShotRes(null);
    try {
      // call() không timeout client → batch nhiều đoạn (CLIP+PANNs) vẫn chờ OK.
      const r = await wsClient.call<ShotAnalysisResult>('recut.analyzeShots', {
        videoPath: path,
        segments: sc.map((s) => ({ startSec: s.startSec, durationSec: s.durationSec })),
      });
      setShotRes(r);
    } catch (e) {
      setErr(`[Phân tích cảnh quay] ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setAnalyzing(false);
    }
  };

  const buildCutList = async (): Promise<void> => {
    const path = videoPath.trim();
    const sc = det?.scenes ?? [];
    if (!path || sc.length === 0) return;
    setErr(null);
    setCutlistBusy(true);
    setCutlistRes(null);
    try {
      const r = await wsClient.call<{ path?: string; clips?: number }>('recut.buildCutListFcpxml', {
        videoPath: path,
        scenes: sc.map((s) => ({ startSec: s.startSec, durationSec: s.durationSec })),
      });
      setCutlistRes(r);
    } catch (e) {
      setErr(`[FCPXML] ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setCutlistBusy(false);
    }
  };

  const scenes = det?.scenes ?? [];
  // Lọc danh sách bin theo tên (cho bin dài 200+ clip).
  const binShown = binFilter.trim()
    ? binVideos.filter((v) => v.name.toLowerCase().includes(binFilter.trim().toLowerCase()))
    : binVideos;
  const pickBtnStyle: React.CSSProperties = {
    padding: '0 10px',
    cursor: 'pointer',
    background: 'var(--surface-2, #2a2a2a)',
    color: 'inherit',
    border: '1px solid var(--border, #444)',
    borderRadius: 4,
    fontSize: 15,
  };

  return (
    <div className="recut-tab">
      {/* ⓪ PIPELINE 1-NÚT — chạy lần lượt mọi bước đúng thứ tự (server ép thứ tự). */}
      <Section title="🚀 Chạy tất cả (1 nút · đúng thứ tự)" iconName="zap">
        <div className="recut-note">
          Chạy lần lượt các bước đã tích — <b>thứ tự cố định</b>: Cắt → Phân tích → Đổ màu+nhãn →
          Tách 3 dòng tiếng → Chống trùng (đổ-màu luôn TRƯỚC chống-trùng để không bị xoá). Lỗi 1
          bước → dừng + báo. Cường độ màu/zoom lấy ở mục "Chống trùng" dưới. HUD theo dõi · Ctrl+Z.
        </div>
        <label className="recut-opt">
          <input type="checkbox" checked={pSplit} onChange={(e) => setPSplit((e.target as HTMLInputElement).checked)} />
          <span>1 · Cắt cảnh</span>
        </label>
        <label className="recut-opt">
          <input type="checkbox" checked={pAnalyze} onChange={(e) => setPAnalyze((e.target as HTMLInputElement).checked)} />
          <span>2 · Phân tích cảnh ({geminiMode === 'full' ? '~6′, ~500đ' : geminiMode})</span>
        </label>
        <label className="recut-opt">
          <input type="checkbox" checked={pColor} onChange={(e) => setPColor((e.target as HTMLInputElement).checked)} />
          <span>3 · Đổ màu + ghi tên</span>
        </label>
        <label className="recut-opt">
          <input type="checkbox" checked={pAudio} onChange={(e) => setPAudio((e.target as HTMLInputElement).checked)} />
          <span>4 · Tách 3 dòng tiếng (A2/A3/A4)</span>
        </label>
        <label className="recut-opt">
          <input type="checkbox" checked={pAntidup} onChange={(e) => setPAntidup((e.target as HTMLInputElement).checked)} />
          <span>5 · Chống trùng (màu + crop-zoom)</span>
        </label>
        <div className="recut-note" style={{ fontWeight: 600 }}>
          🎬 Đang thao tác trên: <b>{activeSeq ?? '(chưa thấy sequence)'}</b>
          {' — '}đổi tab sequence trong Premiere để chuyển; <b>đừng đổi khi đang chạy</b>.
        </div>
        <Button variant="primary" busy={piping} onClick={runPipeline} iconName="zap" full>
          {piping
            ? 'Đang chạy pipeline…'
            : `🚀 Chạy tất cả${activeSeq ? ' trên: ' + activeSeq : ''}`}
        </Button>
        {pipeRes && <div className="recut-note" style={{ whiteSpace: 'pre-wrap' }}>{pipeRes}</div>}
        {resumeCtx && !piping && (
          <Button variant="secondary" onClick={resumePipeline} iconName="play" full>
            ▶ Tiếp tục từ bước còn lại (không làm lại bước đã xong)
          </Button>
        )}
      </Section>

      {/* ① HERO — phân mảnh lại video đã dựng, cắt THẲNG trên timeline (không import). */}
      <Section title="✂️ Phân mảnh lại video — cắt trên timeline" iconName="scissors">
        <div className="recut-help">
          <span>
            Thả/chọn clip <b>trong sequence hiện tại</b> → bấm 1 nút → Premiere tự cắt thành nhiều
            cảnh để bạn sửa tay. <b>Không cần đường dẫn</b>, không tạo sequence mới, không import.
          </span>
          <HelpButton
            title="Phân mảnh lại (cắt tại chỗ)"
            lines={[
              'Chọn clip trong sequence rồi bấm → Premiere razor clip đó tại điểm chuyển cảnh, ngay trên timeline.',
              'Chưa chọn gì → tự cắt TẤT CẢ clip video trong sequence.',
              'Clip phải online (xem được ở Program). Nếu "Media Offline" → relink trước.',
              'Hoàn tác: click vào timeline rồi Ctrl+Z. Muốn an toàn tuyệt đối: nhân bản sequence trước (Project ▸ chuột phải Sequence ▸ Duplicate).',
              'Dùng Scene Edit Detection gốc của Premiere (không chỉnh ngưỡng được). Muốn xem trước/chỉnh độ nhạy → mở "Xem trước & phân tích" bên dưới.',
            ]}
          />
        </div>
        <Button variant="primary" busy={splitting} onClick={splitInPlace} iconName="scissors" full>
          {splitting
            ? 'Đang cắt cảnh… (clip dài ~1-2 phút, đừng đóng panel)'
            : 'Cắt cảnh trên sequence hiện tại'}
        </Button>
        {splitting && (
          <div className="recut-note">
            Premiere đang phân tích từng frame để tìm điểm chuyển cảnh — clip càng dài càng lâu.
          </div>
        )}
        {splitRes && !splitRes.error && (
          <div className="recut-result">
            ✓ Đã cắt <Badge tone="success">{splitRes.before ?? 0}</Badge> →{' '}
            <Badge tone="accent">{splitRes.after ?? 0}</Badge> đoạn
            {typeof splitRes.added === 'number' ? ` (+${splitRes.added} điểm cắt)` : ''} trên{' '}
            <b>{splitRes.sequenceName ?? 'sequence'}</b>.
            <div className="recut-note">
              {splitRes.usedSelection
                ? 'Cắt theo clip bạn đã chọn.'
                : 'Cắt toàn bộ clip video trong sequence.'}{' '}
              Hoàn tác: click timeline rồi Ctrl+Z.
            </div>
          </div>
        )}
        <div className="recut-note" style={{ marginTop: 10 }}>
          Đã cắt xong? Phân tích nội dung + đánh giá tổng quan các đoạn <b>ngay trên timeline</b>:
        </div>
        <label className="recut-opt" style={{ alignItems: 'center' }}>
          <span style={{ minWidth: 78 }}>Độ chính xác:</span>
          <select
            value={geminiMode}
            onChange={(e) =>
              setGeminiMode((e.target as HTMLSelectElement).value as 'off' | 'escalate' | 'full')
            }
            style={{ flex: 1 }}
          >
            <option value="off">Local (0đ — CLIP+audio, dễ gộp nhầm)</option>
            <option value="escalate">Gemini đoạn khó (~290đ — rẻ, bỏ sót CLIP tự-tin-sai)</option>
            <option value="full">Gemini toàn bộ (~500đ — chuẩn nhất, khuyên dùng)</option>
          </select>
        </label>
        <div className="recut-note" style={{ fontSize: 10, opacity: 0.7, marginTop: -4 }}>
          Full Gemini gửi cả 188 cảnh (khung đỉnh-chuyển-động + ngữ cảnh âm thanh) → sửa gốc bệnh
          gộp nhầm. Cần GEMINI_API_KEY trong .env.
        </div>
        <Button variant="secondary" busy={analyzing} onClick={analyzeTimeline} iconName="list" full>
          {analyzing ? 'Đang phân tích cảnh quay…' : '🎬 Phân tích cảnh quay (đoạn trên timeline)'}
        </Button>
        {/* Tiến độ + Hủy hiện ở HUD chung (ProgressBar) cuối panel — không bar riêng (chống trùng). */}
        <div className="recut-note">
          Phân loại từng đoạn (kịch tính/võ thuật/bắn nhau/hài/diễn cơ bản) bằng AI LOCAL — hình
          (CLIP) + tiếng (súng/cười) + chuyển động, <b>0 token</b> — + đánh giá nhịp/chất lượng/chỗ
          yếu.
        </div>
      </Section>

      <ErrorBox error={err} />

      {shotRes && <ShotResultsView res={shotRes} />}
      {shotRes?.shots && shotRes.shots.length > 0 && (
        <div className="recut-result">
          <div className="recut-note">
            Mẹo: bấm 1 dòng ở bảng trên → playhead nhảy tới đoạn đó. Hoặc ghi nhãn loại lên tên clip
            để thấy ngay trên timeline:
          </div>
          <Button variant="secondary" busy={labeling} onClick={labelTimeline} iconName="check" full>
            {labeling ? 'Đang đổ màu + ghi tên…' : '🎨 Đổ màu + ghi tên loại lên clip timeline'}
          </Button>
          {labelRes && <div className="recut-note" style={{ whiteSpace: 'pre-wrap' }}>{labelRes}</div>}
        </div>
      )}

      <Section title="🎚️ Tách 3 dòng tiếng lên timeline (A2/A3/A4)" iconName="wand">
        <div className="recut-note">
          Tách audio gốc thành <b>voice → A2</b>, <b>tiếng động → A3</b>, <b>nhạc nền → A4</b>{' '}
          (htdemucs), rồi <b>mute A1</b>. Muốn tắt/thay nhạc: mute hoặc xóa A4 rồi kéo nhạc mới vào.
          Chạy 1 lần trên cả video (~1-2 phút) — tiến độ ở HUD cuối panel. Cần torch-CUDA.
        </div>
        <Button variant="secondary" busy={sepTracks} onClick={separateToTracks} iconName="wand" full>
          {sepTracks ? 'Đang tách + đặt…' : '🎚️ Tách 3 dòng tiếng → A2/A3/A4'}
        </Button>
        {sepTracksRes && <div className="recut-note">{sepTracksRes}</div>}
      </Section>

      <Collapsible title="🎨 Màu Lumetri (cân màu + đổ look — KHÁC nhãn-màu phân loại)">
        <div className="recut-note">
          Cùng engine tab <b>Tự động</b>, chạy trên chính sequence đang mở. Đây là <b>grade Lumetri thật</b>
          — không phải nhãn-màu phân loại cảnh. Nên chạy SAU khi đã phân mảnh/tái dựng xong.
        </div>
        <Section title="🎚️ Cân màu chuẩn (khớp shot)" iconName="wand">
          <div className="recut-note">
            Đo <b>từng mảnh thật</b> (sáng · vùng tối/sáng · WB · độ tươi) → kéo về mốc lai (trung vị + trung tính)
            trên 8 trục. Đặc biệt hợp Recut vì 1 file cắt mảnh vẫn đo đúng từng đoạn. Ghi Lumetri lớp dưới.
          </div>
          <label className="recut-opt">
            <span>Mức cân</span>
            <select className="recut-num" value={colorNorm} onChange={(e) => setColorNorm((e.target as HTMLSelectElement).value as 'off' | 'moderate' | 'strong')} disabled={correctBusy || lookBusy} style={{ flex: 1 }}>
              <option value="moderate">Vừa phải (khuyến nghị)</option>
              <option value="strong">Mạnh</option>
              <option value="off">Tắt</option>
            </select>
          </label>
          <Button variant="secondary" busy={correctBusy} onClick={runCorrect} iconName="wand" full>
            {correctBusy ? 'Đang cân màu…' : 'Cân màu chuẩn'}
          </Button>
          {correctRes && <div className="recut-note">{correctRes}</div>}
        </Section>
        <Section title="🎨 Đổ look (chọn clip / adjustment layer)" iconName="wand">
          <div className="recut-note">
            <b>CHỌN 1 clip</b> (vd Adjustment Layer đặt sẵn trên track cao phủ hết phim) rồi ấn → đổ look CHỈ lên
            clip đó = <b>sửa 1 chỗ, đổi cả phim</b>. Không chọn gì → per-clip toàn bộ.
          </div>
          <label className="recut-opt">
            <span>Look chữ-ký</span>
            <select className="recut-num" value={colorLook} onChange={(e) => setColorLook((e.target as HTMLSelectElement).value)} disabled={correctBusy || lookBusy} style={{ flex: 1 }}>
              {LOOKS.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <label className="recut-opt">
            <span>Cường độ %</span>
            <input className="recut-num" type="number" min="0" max="100" step="5" value={colorIntensity} onChange={(e) => setColorIntensity(Math.max(0, Math.min(100, Number((e.target as HTMLInputElement).value) || 0)))} disabled={correctBusy || lookBusy} />
            <span className="recut-unit">0–100 (nhạt→đậm)</span>
          </label>
          <Button variant="secondary" busy={lookBusy} onClick={runLook} iconName="wand" full>
            {lookBusy ? 'Đang đổ look…' : 'Đổ look'}
          </Button>
          {lookRes && <div className="recut-note">{lookRes}</div>}
        </Section>
      </Collapsible>

      <Collapsible title="🔍 Xem trước & phân tích (tùy chọn — để ước lượng/chỉnh độ nhạy)">
        <Section title="Nguồn video (đã dựng)" iconName="film">
          <div className="recut-help">
            <span>Đưa 1 video cũ đã hoàn thiện vào để tách lại các cảnh, tái dựng bản mới.</span>
            <HelpButton
              title="Tách & Tái dựng"
              lines={[
                'Phân mảnh KHÔNG ngẫu nhiên: cắt tại nơi khung hình thay đổi đột ngột (đúng điểm cắt người dựng).',
                '"Phân tích (tùy chỉnh)": chọn Adaptive (bền chuyển động Nerf) / Content, chỉnh độ nhạy, XEM TRƯỚC bằng ảnh.',
                '"Premiere (native)": tạo sequence editable để bấm "Tái dựng" (đổi tên cảnh + tỉa đuôi).',
                'Đòn nặng (tách nhạc/voice, jitter màu, crop-zoom) ở mục "Chống trùng mạnh".',
              ]}
            />
          </div>
          {/* MVP — CHỌN video từ bin project (đỡ gõ path tay). */}
          <div style={{ display: 'flex', gap: 6, marginBottom: 6, alignItems: 'stretch' }}>
            <select
              className="recut-select"
              style={{ flex: 1, minWidth: 0 }}
              value={binVideos.some((v) => v.path === videoPath) ? videoPath : ''}
              onChange={(e) => setVideoPath((e.target as HTMLSelectElement).value)}
            >
              <option value="">
                {loadingBin
                  ? 'Đang đọc project…'
                  : binVideos.length
                    ? `— Chọn video trong project (${binVideos.length}) —`
                    : '— Không thấy video trong project —'}
              </option>
              {binShown.map((v) => (
                <option key={v.path} value={v.path}>
                  {v.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              style={pickBtnStyle}
              title="Tải lại danh sách từ project"
              onClick={() => void loadBinVideos()}
            >
              🔄
            </button>
            <button
              type="button"
              style={pickBtnStyle}
              title="Chọn file video NGOÀI project"
              onClick={() => void pickExternal()}
            >
              📁
            </button>
          </div>
          {binVideos.length > 8 && (
            <input
              className="recut-input"
              style={{ marginBottom: 6 }}
              type="text"
              placeholder="Lọc tên video trong danh sách… (vd Test)"
              value={binFilter}
              onChange={(e) => setBinFilter((e.target as HTMLInputElement).value)}
            />
          )}
          <input
            className="recut-input"
            type="text"
            placeholder="…hoặc dán đường dẫn (vd E:\T11\tap1.mp4)"
            value={videoPath}
            onChange={(e) => setVideoPath((e.target as HTMLInputElement).value)}
          />

          <div className="recut-method">
            <button
              className={method === 'analyze' ? 'on' : ''}
              onClick={() => setMethod('analyze')}
            >
              Phân tích (tùy chỉnh)
              <small>xem trước + chọn độ nhạy</small>
            </button>
            <button
              className={method === 'premiere' ? 'on' : ''}
              onClick={() => setMethod('premiere')}
            >
              Premiere (native)
              <small>tạo sequence để Tái dựng</small>
            </button>
          </div>

          {method === 'analyze' && (
            <div className="recut-tune">
              <label className="recut-opt">
                <span>Thuật toán</span>
                <select
                  className="recut-select"
                  value={detector}
                  onChange={(e) =>
                    changeDetector((e.target as HTMLSelectElement).value as Detector)
                  }
                >
                  <option value="adaptive">Adaptive — bền chuyển động (Nerf)</option>
                  <option value="content">Content — ngưỡng cố định</option>
                </select>
              </label>
              <label className="recut-opt">
                <span>Độ nhạy</span>
                <input
                  className="recut-num"
                  type="number"
                  step={detector === 'adaptive' ? '0.5' : '1'}
                  min="0"
                  value={threshold}
                  onChange={(e) => setThreshold(Number((e.target as HTMLInputElement).value) || 0)}
                />
                <span className="recut-unit">
                  {detector === 'adaptive' ? 'thấp = cắt nhiều' : '27≈chuẩn, thấp = nhạy'}
                </span>
              </label>
              <label className="recut-opt">
                <span>Cảnh tối thiểu</span>
                <input
                  className="recut-num"
                  type="number"
                  step="0.1"
                  min="0"
                  value={minLen}
                  onChange={(e) => setMinLen(Number((e.target as HTMLInputElement).value) || 0)}
                />
                <span className="recut-unit">giây (gộp cảnh ngắn hơn)</span>
              </label>
              <label className="recut-opt">
                <input
                  type="checkbox"
                  checked={thumbs}
                  onChange={(e) => setThumbs((e.target as HTMLInputElement).checked)}
                />
                <span>Kèm ảnh xem-trước điểm cắt</span>
              </label>
              <label className="recut-opt">
                <input
                  type="checkbox"
                  checked={groupOn}
                  onChange={(e) => setGroupOn((e.target as HTMLInputElement).checked)}
                />
                <span>Gom shot → cảnh ngữ-nghĩa (cùng bối cảnh)</span>
              </label>
              <label className="recut-opt">
                <input
                  type="checkbox"
                  checked={semanticOn}
                  disabled={!groupOn}
                  onChange={(e) => setSemanticOn((e.target as HTMLInputElement).checked)}
                />
                <span>Gắn nhãn AI cho mỗi nhóm (Gemini — vd "phục kích", "nạp đạn")</span>
              </label>
              <Button variant="secondary" busy={cmpBusy} onClick={compareDetectors} iconName="list">
                {cmpBusy ? 'Đang so sánh…' : 'So sánh độ nhạy (hiệu chỉnh)'}
              </Button>
              {cmpRows && (
                <div className="recut-scenes">
                  <div className="recut-scene-row" style={{ fontWeight: 600 }}>
                    <span className="recut-scene-i">Cấu hình</span>
                    <span className="recut-scene-t">#cảnh</span>
                    <span className="recut-scene-at">median</span>
                  </div>
                  {cmpRows.map((row) => (
                    <div key={row.label} className="recut-scene-row">
                      <span className="recut-scene-i">{row.label}</span>
                      <span className="recut-scene-t">{row.sceneCount}</span>
                      <span className="recut-scene-at">{row.medianDur}s</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <Button variant="primary" busy={detecting} onClick={detect} iconName="scissors" full>
            {detecting ? 'Đang phân mảnh…' : 'Phân mảnh cảnh (xem trước)'}
          </Button>
        </Section>

        {det && !det.error && (
          <Section
            title={
              <span>
                Cảnh phát hiện <Badge tone="accent">{det.sceneCount ?? scenes.length}</Badge>
              </span>
            }
            iconName="list"
          >
            <div className="recut-seqname">
              {det.method === 'analyze'
                ? `Thuật toán: ${det.detector ?? detector}${det.fps ? ` · ${det.fps.toFixed(2)} fps` : ''} · không ngẫu nhiên — cắt theo thay-đổi khung hình`
                : `Sequence: ${det.sequenceName ?? det.sequenceId}`}
            </div>
            {det.groups && det.groups.length > 0 && (
              <div className="recut-groupwrap">
                <div className="recut-note">
                  Gom <Badge tone="accent">{det.groups.length}</Badge> cảnh ngữ-nghĩa từ{' '}
                  {scenes.length} shot:
                </div>
                <div className="recut-groups">
                  {det.groups.map((g) => (
                    <div key={g.index} className="recut-group-row">
                      <span className="recut-scene-i">
                        Cảnh {g.index + 1} ({g.shotCount} shot)
                      </span>
                      {g.label ? <Badge tone="accent">{g.label}</Badge> : null}
                      <span className="recut-scene-t">{g.durationSec.toFixed(1)}s</span>
                      <span className="recut-scene-at">@{g.startSec.toFixed(1)}s</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {scenes.some((s) => s.thumb) ? (
              <div className="recut-grid">
                {scenes.map((s) => (
                  <div key={s.index} className="recut-card">
                    {s.thumb ? (
                      <img src={s.thumb} alt={`Cảnh ${s.index + 1}`} loading="lazy" />
                    ) : (
                      <div style={{ aspectRatio: '16 / 9', background: '#000' }} />
                    )}
                    <div className="recut-card-meta">
                      <span className="i">#{s.index + 1}</span>
                      <span className="d">{s.durationSec.toFixed(1)}s</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="recut-scenes">
                {scenes.map((s) => (
                  <div key={s.index} className="recut-scene-row">
                    <span className="recut-scene-i">Cảnh {s.index + 1}</span>
                    <span className="recut-scene-t">{s.durationSec.toFixed(1)}s</span>
                    <span className="recut-scene-at">@{s.startSec.toFixed(1)}s</span>
                  </div>
                ))}
              </div>
            )}
            {det.method === 'analyze' && scenes.length > 0 && (
              <div className="recut-cutlist">
                <div className="recut-note">
                  Biến cut-list này thành <b>sequence editable</b> trong Premiere: tạo file FCPXML
                  (1 nguồn tách {scenes.length} đoạn đúng điểm cắt) → <b>File ▸ Import</b> vào
                  Premiere.
                </div>
                <Button
                  variant="secondary"
                  busy={cutlistBusy}
                  onClick={buildCutList}
                  iconName="film"
                  full
                >
                  {cutlistBusy ? 'Đang tạo FCPXML…' : 'Tạo FCPXML editable (import vào Premiere)'}
                </Button>
                {cutlistRes?.path && (
                  <div className="recut-result">
                    ✓ Đã tạo <Badge tone="success">{cutlistRes.clips ?? scenes.length}</Badge> cảnh.
                    <div className="recut-note">
                      File: {cutlistRes.path} — mở Premiere ▸ File ▸ Import file này.
                    </div>
                  </div>
                )}
              </div>
            )}
          </Section>
        )}

        {det?.method === 'analyze' && (det?.scenes?.length ?? 0) > 0 && (
          <Section title="🎬 Phân tích cảnh quay (đánh giá tổng quan)" iconName="list">
            <div className="recut-help">
              <span>
                Phân loại từng đoạn (kịch tính/võ thuật/bắn nhau/hài/diễn cơ bản) bằng AI chạy LOCAL
                — CLIP + tiếng động (súng/cười) + chuyển động, <b>0 token</b> — rồi đánh giá nhịp,
                chất lượng, chỗ yếu của video.
              </span>
              <HelpButton
                title="Phân tích cảnh quay"
                lines={[
                  'Chạy trên các đoạn vừa "Phân mảnh cảnh" ở trên (đường Phân tích sidecar).',
                  'Nhãn = hợp nhất: hình (CLIP) + tiếng (tiếng súng→bắn nhau, cười→hài) + chuyển động (tĩnh→diễn cơ bản).',
                  'Đánh giá tổng quan: phân bố loại theo thời lượng, % cao trào vs filler, chất lượng TB, cảnh báo (thiếu cao trào / nhiều filler / đoạn mờ / mở màn yếu).',
                  'Chạy offline trên GPU máy bạn — không tốn API.',
                ]}
              />
            </div>
            <Button variant="primary" busy={analyzing} onClick={analyzeShots} iconName="zap" full>
              {analyzing
                ? 'Đang phân tích cảnh quay…'
                : `Phân tích ${det?.scenes?.length ?? 0} cảnh`}
            </Button>
            <div className="recut-note">Kết quả hiện ở mục "Phân tích cảnh quay" trên đầu tab.</div>
          </Section>
        )}

        {det?.sequenceId && (
          <Section title="Tái dựng — chống trùng" iconName="wand">
            <label className="recut-opt">
              <input
                type="checkbox"
                checked={optRename}
                onChange={(e) => setOptRename((e.target as HTMLInputElement).checked)}
              />
              <span>Đặt tên cảnh "Cảnh 1…N" (gọn timeline)</span>
            </label>
            <label className="recut-opt">
              <input
                type="checkbox"
                checked={optTrim}
                onChange={(e) => setOptTrim((e.target as HTMLInputElement).checked)}
              />
              <span>Tỉa đuôi mỗi cảnh</span>
              <input
                className="recut-num"
                type="number"
                step="0.05"
                min="0"
                value={trimSec}
                onChange={(e) => setTrimSec(Number((e.target as HTMLInputElement).value) || 0)}
                disabled={!optTrim}
              />
              <span className="recut-unit">giây</span>
            </label>
            <Button variant="primary" busy={applying} onClick={rebuild} iconName="check" full>
              {applying ? 'Đang tái dựng…' : 'Tái dựng'}
            </Button>
          </Section>
        )}
      </Collapsible>

      <Collapsible title="🛡️ Chống trùng để re-upload (việc KHÁC — không cần cho phân mảnh)">
        <Section title="🛡️ Chống trùng trên timeline" iconName="zap">
          <div className="recut-note">
            Mỗi clip một biến đổi NHỎ <b>khác nhau</b> → nhiều fingerprint, phá Content-ID theo đoạn.
            Giữ nguyên timeline (không render phẳng). Kết hợp <b>Tách 3 dòng tiếng (A4)</b> = mạnh
            nhất (audio-first). Chọn lever + ấn 1 nút. Tiến độ ở HUD · Ctrl+Z hoàn tác.
          </div>
          <label className="recut-opt">
            <input
              type="checkbox"
              checked={adColor}
              onChange={(e) => setAdColor((e.target as HTMLInputElement).checked)}
            />
            <span>Lệch màu (Lumetri)</span>
            <input
              className="recut-num"
              type="number"
              step="0.2"
              min="0.2"
              max="3"
              value={adColorAmp}
              onChange={(e) => setAdColorAmp(Number((e.target as HTMLInputElement).value) || 1)}
              disabled={!adColor}
            />
            <span className="recut-unit">cường độ</span>
          </label>
          <label className="recut-opt">
            <input
              type="checkbox"
              checked={adZoom}
              onChange={(e) => setAdZoom((e.target as HTMLInputElement).checked)}
            />
            <span>Crop-zoom IN</span>
            <input
              className="recut-num"
              type="number"
              step="1"
              min="1"
              max="12"
              value={adZoomPct}
              onChange={(e) => setAdZoomPct(Number((e.target as HTMLInputElement).value) || 5)}
              disabled={!adZoom}
            />
            <span className="recut-unit">%</span>
          </label>
          <Button variant="primary" busy={antiDup} onClick={runAntiDup} iconName="zap" full>
            {antiDup ? 'Đang chống trùng…' : '🛡️ Chạy chống trùng toàn bộ'}
          </Button>
          {antiDupRes && <div className="recut-note">{antiDupRes}</div>}
        </Section>
        {dedup && (
          <Section title="Kết quả tái dựng" iconName="check">
            <div className="recut-result">
              Đã áp <Badge tone="success">{dedup.applied}</Badge> thao tác trên {dedup.sceneCount}{' '}
              cảnh.
              {dedup.checkpointId && <div className="recut-note">Mốc hoàn tác (Ctrl-Z để gỡ).</div>}
            </div>
            <div className="recut-steps">
              {dedup.steps.slice(0, 60).map((s, i) => (
                <div key={i} className={`recut-step${s.ok ? '' : ' bad'}`}>
                  {s.ok ? '✓' : '✗'} {s.op}
                  {s.error ? ` — ${s.error}` : ''}
                </div>
              ))}
            </div>
          </Section>
        )}
      </Collapsible>
    </div>
  );
}
