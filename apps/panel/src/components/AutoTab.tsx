/**
 * AutoTab — ⚡ Tự động: DỰNG THÔ từ clip RỜI đã thả lên timeline.
 *
 * Paradigm (như tab Tách & Tái dựng): thao tác THẲNG trên clip V1 đang có trên
 * sequence — đọc timeline, ghi timeline. KHÔNG quét bin/folder, KHÔNG kế-hoạch-
 * Gemini trừu tượng. Mỗi VIỆC rõ ràng (composite auto.* đọc-timeline + ghi qua
 * primitive đã verify), + 1 nút PIPELINE chạy lần lượt đúng thứ tự, + HUD + Ctrl+Z.
 *
 * 6 việc (thứ tự dựng): Lọc kém → Tỉa thừa → Xếp cốt truyện → Đổi tên → Chuyển cảnh → Màu.
 */
import React, { useEffect, useRef, useState } from 'react';
import { wsClient } from '../bridge/ws-client.js';
import { fixHint } from '../bridge/error-hints.js';
import { upscaleGather, upscaleOverwrite, hostInfo } from '../bridge/uxp-api.js';
import { Section, Button } from './ui/primitives.js';
import { HelpButton } from './HelpButton.js';
import { LOOKS } from './ColorLookPicker.js';
import './AutoTab.css';

type Busy = string | null;

/**
 * Format kết quả việc dùng repackBoth (Tỉa / Xếp cốt truyện — linked-aware V1+A1).
 * Hiện rõ trạng thái AN TOÀN: aborted (đã dừng để không phá), recovery (kéo clip
 * lệch về), lỗi. Giúp user check quy trình ngay trên panel.
 */
function fmtRepack(ok: (r: any) => string): (r: any) => string {
  return (r) => {
    if (r.aborted)
      return `⚠ ĐÃ DỪNG AN TOÀN (phát hiện nguy cơ mất clip) — KHÔNG clip nào bị phá. Ctrl+Z rồi thử lại.${
        r.errors?.length ? ' Chi tiết: ' + r.errors.slice(0, 2).join(', ') : ''
      }`;
    const tail = r.errors?.length ? ` ⚠ ${r.errors.length} cảnh báo: ${r.errors[0]}` : '';
    return `${ok(r)} Audio bám video (V1+A1).${tail}`;
  };
}

interface SeqGuard {
  name: string | null;
  videoCount: number;
  audioCount: number;
  warning: string | null;
}

export function AutoTab(): React.ReactElement {
  const [seqInfo, setSeqInfo] = useState<SeqGuard | null>(null);
  const [busy, setBusy] = useState<Busy>(null); // tên việc đang chạy (1 lúc 1 việc)
  const [res, setRes] = useState<Record<string, string>>({});
  // "Cắt cảnh" — poll selection để banner + bật/tắt nút; scope = phạm vi cắt (Q1/A).
  const [sel, setSel] = useState<{
    count: number;
    names: string[];
    tracks?: string[];
    trackItemCount?: number;
  }>({ count: 0, names: [] });
  const [splitScope, setSplitScope] = useState<'selection' | 'track'>('selection');
  // 🔍 Upscale — phạm vi + preset + caps GPU (khóa Quality nếu card nhỏ) + cờ hủy.
  const [upScope, setUpScope] = useState<'selection' | 'track'>('selection');
  const [upPreset, setUpPreset] = useState<'fast' | 'quality'>('fast');
  const [upTexture, setUpTexture] = useState(15); // % frame gốc trộn lại (giảm 'bệt')
  const [upDiag, setUpDiag] = useState(''); // báo cáo chẩn đoán tốc độ máy
  const [upCaps, setUpCaps] = useState<{
    engine: boolean;
    total_mb: number;
    free_mb?: number;
    quality_available: boolean;
    quality_fast?: boolean;
    torch_cuda?: boolean;
    torch_device?: string;
    gpu_count?: number;
    gpu_forced?: number;
    gpus?: string[];
  } | null>(null);
  const upCancel = useRef(false);
  const curJobId = useRef(''); // job_id đoạn ĐANG upscale -> Hủy kill đúng job đang chạy

  // chỉnh tham số từng việc
  const [threshold, setThreshold] = useState(0.5); // lọc kém: composite < ngưỡng → tắt
  const [handleFr, setHandleFr] = useState(8); // tỉa: handle (frame, ~30fps)
  const [goal, setGoal] = useState('phim hành động Nerf hài, hấp dẫn');
  const [colorLook, setColorLook] = useState('teal_orange');
  const [txPreset, setTxPreset] = useState<'minimal' | 'dynamic' | 'cinematic' | 'trendy'>('dynamic');
  const [colorNorm, setColorNorm] = useState<'off' | 'moderate' | 'strong'>('moderate');
  const [colorIntensity, setColorIntensity] = useState(100); // 0..100% cường độ look
  const [faceMinArea, setFaceMinArea] = useState(10); // % diện tích mặt tối thiểu để làm mịn (cận mặt)
  const [bbSmoothing, setBbSmoothing] = useState(20); // Beauty Box Smoothing Amount (BB default 30)
  const [bbSkinDetail, setBbSkinDetail] = useState(40); // Skin Detail Smoothing
  const [bbContrast, setBbContrast] = useState(25); // Contrast Enhance
  // 🅰️ Dựng bản cắt — bật/tắt từng phần (mặc định cả 3, vẫn 1 lượt reinsert)
  const [aFilter, setAFilter] = useState(true);
  const [aTrim, setATrim] = useState(true);
  const [aReorder, setAReorder] = useState(true);
  // pipeline — tích chọn bước (mặc định tất cả)
  const [pFilter, setPFilter] = useState(true);
  const [pTrim, setPTrim] = useState(true);
  const [pReorder, setPReorder] = useState(true);
  const [pRename, setPRename] = useState(true);
  const [pTrans, setPTrans] = useState(true);
  const [pColor, setPColor] = useState(true);

  // poll sequence đang thao tác (auto.seqGuard: tên + #clip + CẢNH BÁO trùng tên/trống)
  useEffect(() => {
    let alive = true;
    const tick = async (): Promise<void> => {
      if (busy) return;
      try {
        const g = await wsClient.call<SeqGuard>('auto.seqGuard', {});
        if (alive && g) setSeqInfo(g);
      } catch {
        /* server chưa sẵn → giữ trạng thái cũ */
      }
      try {
        // withTracks chỉ khi scope='track' (poll dò-track nặng hơn → tránh khi không cần).
        const s = await wsClient.call<{
          count: number;
          names: string[];
          tracks?: string[];
          trackItemCount?: number;
        }>('auto.selectionInfo', { withTracks: splitScope === 'track' });
        if (alive && s) setSel(s);
      } catch {
        /* bỏ — giữ selection cũ */
      }
    };
    void tick();
    const idv = setInterval(() => void tick(), 1500);
    return () => {
      alive = false;
      clearInterval(idv);
    };
  }, [busy, splitScope]);
  const activeSeq = seqInfo?.name ?? null;

  const run = async (key: string, method: string, params: Record<string, unknown>, fmt: (r: any) => string): Promise<void> => {
    setBusy(key);
    setRes((p) => ({ ...p, [key]: '' }));
    try {
      const r = await wsClient.call<any>(method, params);
      setRes((p) => ({ ...p, [key]: fmt(r) }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const hint = fixHint(msg);
      setRes((p) => ({ ...p, [key]: `❌ Lỗi: ${msg}${hint ? `\n👉 ${hint}` : ''}` }));
    } finally {
      setBusy(null);
    }
  };

  const handleSec = handleFr / 30;

  const runPipeline = (): Promise<void> =>
    run(
      'pipe',
      'auto.runRough',
      {
        filter: pFilter,
        trim: pTrim,
        reorder: pReorder,
        rename: pRename,
        transitions: pTrans,
        color: pColor,
        threshold,
        handleSec,
        goal,
        geminiMode: 'off',
        colorLook,
      },
      (r) => {
        const done = (r.steps ?? []).filter((s: any) => s.ok).map((s: any) => s.step);
        if (!r.stoppedAt) return `✓ Hoàn tất: ${done.join(' → ')}. Ctrl+Z hoàn tác.`;
        const failed = (r.steps ?? []).find((s: any) => !s.ok);
        const detail: string = failed?.detail ?? '';
        const hint = fixHint(detail);
        return [
          `⚠ DỪNG ở "${r.stoppedAt}".`,
          `✓ Xong: ${done.join(' → ') || '(chưa)'}`,
          detail ? `❌ Lý do: ${detail.slice(0, 200)}` : '',
          hint ? `👉 Cách sửa: ${hint}` : '👉 Mở Log (cuối panel) xem chi tiết.',
          `↩ Ctrl+Z hoàn tác.`,
        ]
          .filter(Boolean)
          .join('\n');
      }
    );

  // ✂️ Cắt cảnh — SED tại chỗ (progress op → HUD + Hủy). scope: clip đã chọn / cả track.
  const runSplit = (): Promise<void> =>
    run('split', 'auto.splitSelection', { scope: splitScope }, (r) => {
      if (r.error) return `⚠ ${r.error}`;
      const before = r.before ?? 0;
      const after = r.after ?? 0;
      const added = typeof r.added === 'number' ? r.added : after - before;
      const re = typeof r.reselected === 'number' ? ` · đã chọn lại ${r.reselected} cảnh mới` : '';
      const where =
        r.scope === 'track' && Array.isArray(r.targetTracks)
          ? `cả track ${r.targetTracks.join(', ')}`
          : 'clip đã chọn';
      return `✓ Cắt ${where}: ${before} → ${after} đoạn (+${added} điểm cắt)${re}. Ctrl+Z hoàn tác.`;
    });

  // 🔍 Upscale — hỏi caps GPU 1 lần (để khóa Quality trên card nhỏ + báo thiếu engine).
  useEffect(() => {
    void wsClient
      .call<NonNullable<typeof upCaps>>('auto.upscaleCaps')
      .then((c) => setUpCaps(c))
      .catch(() => {
        /* sidecar chưa sẵn → để null, nút vẫn thử khi bấm */
      });
  }, []);

  const keyOfSeg = (s: { sourcePath: string; inSec: number; outSec: number }): string =>
    `${s.sourcePath}|${s.inSec.toFixed(3)}|${s.outSec.toFixed(3)}`;

  // Vòng đời upscale (panel điều phối, giữ live-ref clip): caps → gom → dedupe →
  // upscale từng ĐOẠN (server relay sidecar) → OVERWRITE từng clip tại chỗ.
  const runUpscale = async (): Promise<void> => {
    setBusy('upscale');
    setRes((p) => ({ ...p, upscale: '' }));
    upCancel.current = false;
    try {
      const caps = await wsClient.call<{
        engine: boolean;
        total_mb: number;
        free_mb?: number;
        quality_available: boolean;
        quality_fast?: boolean;
      }>('auto.upscaleCaps');
      // engine thiếu (máy cũ) → KHÔNG chặn: sidecar tự tải upscale-engine.zip lần đầu.
      if (caps && !caps.engine)
        setRes((p) => ({ ...p, upscale: '⏳ Lần đầu: đang tải engine upscale (~48MB)…' }));
      if (upPreset === 'quality' && caps && !caps.quality_available)
        throw new Error(
          `Quality chưa chạy được: GPU ${caps.total_mb}MB, VRAM trống ${caps.free_mb ?? '?'}MB không đủ. ` +
          `Đóng app đang chiếm GPU rồi thử lại, hoặc dùng Fast.`);
      if (upPreset === 'quality' && caps && caps.quality_available && caps.quality_fast === false)
        setRes((p) => ({ ...p, upscale: `⏳ Quality trên GPU ${caps.total_mb}MB — chạy tile nhỏ, CHẬM hơn Fast (nét hơn)…` }));

      const g = await upscaleGather(upScope);
      if (g.error) throw new Error(g.error);
      const segs = g.segments;
      if (!segs.length) throw new Error('Không có clip video hợp lệ trong phạm vi đã chọn.');
      const seqFps = g.seqFps ?? 0; // fps sequence -> encode đúng span khi footage khác fps

      // dedupe theo (nguồn, in, out) — Q4=A
      const jobs = new Map<
        string,
        { source_path: string; in_sec: number; out_sec: number; seq_fps: number; target_frames: number }
      >();
      for (const s of segs) {
        const k = keyOfSeg(s);
        if (!jobs.has(k))
          jobs.set(k, {
            source_path: s.sourcePath,
            in_sec: s.inSec,
            out_sec: s.outSec,
            seq_fps: seqFps,
            // số seq-frame clip chiếm THẬT (span timeline) -> encode đúng, khỏi đè/hở clip kế
            target_frames: s.targetFrames ?? 0,
          });
      }
      const outMap = new Map<string, string>();
      const skipMsg = new Map<string, string>(); // đoạn nguồn ≥1080p (bỏ qua sạch)
      const jobErr = new Map<string, string>(); // đoạn upscale lỗi (không chặn run)
      let warn = '';
      let firstInfo = '';
      let i = 0;
      for (const [k, job] of jobs) {
        if (upCancel.current) {
          void wsClient.call('auto.upscaleCancel', { job_id: `ui_${i}` }).catch(() => {});
          throw new Error('Đã hủy.');
        }
        const jobId = `ui_${i}`;
        curJobId.current = jobId;
        setRes((p) => ({ ...p, upscale: `⏳ Upscale đoạn ${i + 1}/${jobs.size}…` }));
        // Poll tiến độ theo FRAME trong lúc engine chạy (sidecar đếm PNG).
        const poll = setInterval(() => {
          void wsClient
            .call<{ pct?: number; done?: number; total?: number; phase?: string }>(
              'auto.upscaleProgress',
              { job_id: jobId }
            )
            .then((pr) => {
              if (pr && typeof pr.pct === 'number' && !upCancel.current) {
                const ph =
                  pr.phase === 'extract' ? 'tách frame' : pr.phase === 'encode' ? 'ghép 1080p' : 'upscale';
                setRes((p) => ({
                  ...p,
                  upscale: `⏳ Đoạn ${i + 1}/${jobs.size} — ${ph} ${pr.pct}%${
                    pr.total ? ` (${pr.done}/${pr.total} frame)` : ''
                  }`,
                }));
              }
            })
            .catch(() => {});
        }, 700);
        let r: {
          ok?: boolean;
          cancelled?: boolean;
          out_path?: string;
          warning?: string;
          src_w?: number;
          src_h?: number;
          out_w?: number;
          out_h?: number;
          model?: string;
          tile?: number;
          free_mb?: number;
          skipped?: boolean;
          message?: string;
        };
        try {
          r = await wsClient.call('auto.upscaleClip', {
            ...job,
            preset: upPreset,
            texture: Math.max(0, Math.min(40, upTexture)) / 100,
            job_id: jobId,
          });
        } catch (e) {
          // 1 đoạn lỗi (vd GPU/Vulkan) KHÔNG chặn cả run — ghi lại, đoạn khác vẫn chạy.
          jobErr.set(k, e instanceof Error ? e.message : String(e));
          i++;
          continue;
        } finally {
          clearInterval(poll);
        }
        if (r?.cancelled) throw new Error('Đã hủy.');
        if (r?.skipped) {
          // nguồn đã ≥1080p -> bỏ qua sạch (không phải lỗi), đoạn khác chạy tiếp.
          skipMsg.set(k, r.message ?? 'đã ≥1080p');
          i++;
          continue;
        }
        if (!r?.ok || !r?.out_path) {
          jobErr.set(k, r?.message ?? `upscale thất bại`);
          i++;
          continue;
        }
        if (r.warning) warn = r.warning;
        if (!firstInfo)
          firstInfo = `${r.src_w}×${r.src_h} → ${r.out_w}×${r.out_h}, ${r.model} (tile ${r.tile}, GPU trống ${r.free_mb}MB)`;
        outMap.set(k, r.out_path);
        i++;
      }

      // overwrite từng clip tại chỗ — Q2=A
      let applied = 0;
      let skipped = 0;
      const errs: string[] = [];
      let j = 0;
      for (const s of segs) {
        if (upCancel.current) throw new Error('Đã hủy (đã upscale xong, chưa thay hết).');
        const k = keyOfSeg(s);
        const out = outMap.get(k);
        if (!out) {
          // phân biệt: nguồn ≥1080p (bỏ qua, KHÔNG tính lỗi) vs upscale lỗi thật.
          if (skipMsg.has(k)) skipped++;
          else errs.push(`${s.name}: ${jobErr.get(k) ?? 'thiếu file upscaled'}`);
          j++;
          continue;
        }
        setRes((p) => ({ ...p, upscale: `⏳ Thay clip ${j + 1}/${segs.length}…` }));
        const a = await upscaleOverwrite({ track: s.track, timelineStart: s.timelineStart, outPath: out });
        if (a.ok) applied++;
        else errs.push(`${s.name}: ${a.error ?? '?'}`);
        j++;
      }
      const parts: string[] = [];
      if (applied > 0) {
        parts.push(`✓ Đã thay ${applied}/${segs.length} clip → 1080p`);
        if (firstInfo) parts.push(firstInfo);
      } else if (skipped > 0 && errs.length === 0) {
        // KHÔNG có clip nào thực sự đổi -> không gợi ý Ctrl+Z (không có gì để hoàn tác).
        parts.push(`ℹ️ Không clip nào cần upscale — ${skipped} clip đã ≥1080p`);
      } else {
        parts.push(`❌ Không thay được clip nào`);
      }
      if (skipped && applied > 0) parts.push(`${skipped} clip đã ≥1080p (bỏ qua)`);
      if (warn) parts.push('⚠ ' + warn);
      if (errs.length) parts.push(`❌ ${errs.length} lỗi: ${errs.slice(0, 2).join(' | ')}`);
      if (applied > 0) parts.push('Ctrl+Z hoàn tác.');
      setRes((p) => ({ ...p, upscale: parts.join(' · ') }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setRes((p) => ({ ...p, upscale: `❌ ${msg}` }));
    } finally {
      setBusy(null);
    }
  };

  const num = (v: number, set: (n: number) => void, step: string, min: string, max: string): React.ReactElement => (
    <input
      className="recut-num"
      type="number"
      step={step}
      min={min}
      max={max}
      value={v}
      onChange={(e) => set(Number((e.target as HTMLInputElement).value) || 0)}
      disabled={!!busy}
    />
  );

  return (
    <div className="auto-tab">
      <div className="auto-intro">
        <h2>
          <Icon /> Tự động — Dựng thô từ clip trên timeline
          <HelpButton
            title="Tự động hoạt động thế nào?"
            lines={[
              'Kéo các clip THÔ vào 1 sequence (V1) trong Premiere.',
              'Bấm 1 việc (hoặc "Chạy tất cả") — plugin xử lý THẲNG trên clip timeline.',
              'Mọi việc có checkpoint + Ctrl+Z hoàn tác. Tiến độ ở HUD cuối panel.',
            ]}
          />
        </h2>
      </div>

      <div className="recut-note" style={{ fontWeight: 600 }}>
        🎬 Đang thao tác trên: <b>{activeSeq ?? '(chưa thấy sequence)'}</b>
        {seqInfo && (
          <span style={{ fontWeight: 400 }}>
            {' '}
            — {seqInfo.videoCount} video / {seqInfo.audioCount} audio
          </span>
        )}{' '}
        — <b>đừng đổi sequence khi đang chạy</b>.
      </div>
      {seqInfo?.warning && (
        <div
          className="recut-note"
          style={{ fontWeight: 700, color: '#ff6b6b', border: '1px solid #ff6b6b', borderRadius: 4, padding: '6px 8px' }}
        >
          {seqInfo.warning}
        </div>
      )}

      {/* PIPELINE 1 NÚT */}
      <Section title="🚀 Dựng thô tự động (1 nút)" iconName="zap">
        <div className="recut-note">
          2 nhóm đúng thứ tự: <b>🅰️ DỰNG</b> (lọc + tỉa + xếp — gộp 1 lượt) → <b>🅱️ TRANG TRÍ</b>{' '}
          (đổi tên → chuyển cảnh → màu). Tích bước muốn chạy. Lỗi 1 bước → dừng + báo.
        </div>
        {[
          ['🅰️ Lọc clip kém', pFilter, setPFilter],
          ['🅰️ Tỉa phần thừa', pTrim, setPTrim],
          ['🅰️ Xếp cốt truyện (AI)', pReorder, setPReorder],
          ['🅱️ Đổi tên + màu cảnh', pRename, setPRename],
          ['🅱️ Thêm chuyển cảnh', pTrans, setPTrans],
          ['🅱️ Sửa màu theo mood', pColor, setPColor],
        ].map(([label, val, set]) => (
          <label className="recut-opt" key={label as string}>
            <input
              type="checkbox"
              checked={val as boolean}
              onChange={(e) => (set as (b: boolean) => void)((e.target as HTMLInputElement).checked)}
            />
            <span>{label as string}</span>
          </label>
        ))}
        <Button variant="primary" busy={busy === 'pipe'} onClick={() => void runPipeline()} iconName="zap" full>
          {busy === 'pipe' ? 'Đang dựng…' : `🚀 Chạy tất cả${activeSeq ? ' trên: ' + activeSeq : ''}`}
        </Button>
        {res.pipe && <div className="recut-note">{res.pipe}</div>}
      </Section>

      {/* ✂️ CẮT CẢNH — dưới "Chạy tất cả", NGOÀI pipeline (tiền xử lý). 2 phạm vi (Q1/A). */}
      <Section title="✂️ Cắt cảnh trên clip đang chọn" iconName="scissors">
        <div className="recut-note">
          Chọn clip trong sequence → chọn <b>phạm vi</b> → bấm → Premiere tự cắt tại điểm chuyển
          (Scene Edit Detection) ngay trên timeline. Cắt xong tự <b>chọn lại các cảnh mới</b> để bạn
          làm tiếp (đổi tên/đổ màu…). Ctrl+Z hoàn tác.
          <HelpButton
            title="Cắt cảnh trên clip đang chọn"
            lines={[
              'Phạm vi "Chỉ clip đã chọn": cắt đúng clip bạn chọn.',
              'Phạm vi "Cả track chứa clip": cắt MỌI clip trên (các) thanh V/A chứa clip đã chọn — gồm cả audio.',
              'Chưa chọn gì → báo lỗi (không đụng clip khác). Track khóa → báo lỗi, mở khóa rồi cắt lại.',
              'SED gốc Premiere bắt điểm cắt cứng rất tốt — hợp clip nhiều short nối tiếp. KHÔNG chỉnh được độ nhạy (giới hạn UXP); cần cắt gắt có ngưỡng → dùng tab Tách & Tái dựng.',
              'Clip phải online (xem được ở Program). Nếu "Media Offline" → relink trước.',
            ]}
          />
        </div>
        {/* Phạm vi cắt (Q1 — phương án A: 1 nút + bộ chọn) */}
        <div className="recut-note" style={{ fontWeight: 600 }}>
          Phạm vi cắt:
        </div>
        <label className="recut-opt">
          <input
            type="radio"
            name="splitScope"
            checked={splitScope === 'selection'}
            onChange={() => setSplitScope('selection')}
            disabled={!!busy}
          />
          <span>Chỉ clip đã chọn</span>
        </label>
        <label className="recut-opt">
          <input
            type="radio"
            name="splitScope"
            checked={splitScope === 'track'}
            onChange={() => setSplitScope('track')}
            disabled={!!busy}
          />
          <span>Cả track V/A chứa clip (mọi clip cùng thanh, gồm audio)</span>
        </label>
        <div
          className="recut-note"
          style={{ fontWeight: 600, color: sel.count > 0 ? undefined : '#ff6b6b' }}
        >
          🔵 Đang chọn: <b>{sel.count}</b> clip
          {sel.count > 0 && sel.names.length
            ? ` (${sel.names.slice(0, 3).join(', ')}${sel.names.length > 3 ? '…' : ''})`
            : ' — hãy chọn clip trong sequence trước'}
          {splitScope === 'track' && sel.count > 0 && sel.tracks?.length
            ? ` → sẽ cắt cả ${sel.tracks.join(', ')} (${sel.trackItemCount} clip)`
            : ''}
        </div>
        <Button
          variant="primary"
          busy={busy === 'split'}
          disabled={sel.count === 0 || !!busy}
          onClick={() => void runSplit()}
          iconName="scissors"
          full
        >
          {busy === 'split'
            ? 'Đang cắt cảnh…'
            : splitScope === 'track'
              ? `Cắt cả track${sel.tracks?.length ? ' ' + sel.tracks.join('+') : ''}`
              : 'Cắt clip đã chọn'}
        </Button>
        {res.split && <div className="recut-note">{res.split}</div>}
      </Section>

      <Section title="🔍 Upscale clip → 1080p (AI)" iconName="sparkles">
        <div className="recut-note">
          Chọn clip 480p/720p → chọn <b>phạm vi</b> + <b>chất lượng</b> → bấm. Plugin upscale AI
          (Real-ESRGAN) đúng đoạn clip rồi <b>thay tại chỗ</b> lên 1080p (giữ vị trí, độ dài,
          audio, tỉ lệ). Ctrl+Z hoàn tác.
          <HelpButton
            title="Upscale hoạt động thế nào?"
            lines={[
              'Fast (general): nhanh, ~1GB VRAM — mặc định, hợp mọi máy.',
              'Quality (x4plus): nét hơn nhưng cần GPU ≥ ~12GB — tự khóa nếu máy không đủ.',
              'Chỉ upscale ĐÚNG đoạn in/out của clip; nhiều clip trùng đoạn chỉ chạy 1 lần.',
              'File _1080p.mp4 lưu cạnh file gốc; clip thay tại chỗ (chỉ video, audio nguyên).',
              'GPU không Vulkan / VRAM quá thấp → báo lỗi rõ (không chạy CPU vì rất chậm).',
            ]}
          />
        </div>
        <div className="recut-note" style={{ fontWeight: 600 }}>Phạm vi:</div>
        <label className="recut-opt">
          <input type="radio" name="upScope" checked={upScope === 'selection'} onChange={() => setUpScope('selection')} disabled={!!busy} />
          <span>Chỉ clip đã chọn</span>
        </label>
        <label className="recut-opt">
          <input type="radio" name="upScope" checked={upScope === 'track'} onChange={() => setUpScope('track')} disabled={!!busy} />
          <span>Cả track chứa clip (mọi clip cùng thanh video)</span>
        </label>
        <div className="recut-note" style={{ fontWeight: 600 }}>Chất lượng:</div>
        <label className="recut-opt">
          <input type="radio" name="upPreset" checked={upPreset === 'fast'} onChange={() => setUpPreset('fast')} disabled={!!busy} />
          <span>Fast — nhanh, nhẹ (khuyến nghị)</span>
        </label>
        <label className="recut-opt">
          <input
            type="radio"
            name="upPreset"
            checked={upPreset === 'quality'}
            onChange={() => setUpPreset('quality')}
            disabled={!!busy || (upCaps ? !upCaps.quality_available : false)}
          />
          <span>
            Quality — nét hơn (GPU ≥ ~4GB; ≥12GB mới nhanh)
            {upCaps && !upCaps.quality_available
              ? ` — ${upCaps.total_mb}MB/trống ${upCaps.free_mb ?? '?'}MB chưa đủ (dùng Fast)`
              : upCaps && upCaps.quality_available && upCaps.quality_fast === false
                ? ` — ${upCaps.total_mb}MB: chạy được nhưng CHẬM (tile nhỏ)`
                : ''}
          </span>
        </label>
        <div className="recut-note" style={{ fontWeight: 600, marginTop: 6 }}>
          Giữ texture: <b>{upTexture}%</b>
          <span style={{ fontWeight: 400 }}>
            {' '}— trộn lại frame gốc để bớt “bệt/mịn da” (0 = nét AI tối đa, cao = tự nhiên hơn)
          </span>
        </div>
        <input
          type="range"
          min="0"
          max="40"
          step="5"
          value={upTexture}
          onChange={(e) => setUpTexture(Number(e.target.value))}
          disabled={!!busy}
          style={{ width: '100%' }}
        />
        <div
          className="recut-note"
          style={{ fontWeight: 600, color: sel.count > 0 ? undefined : '#ff6b6b' }}
        >
          🔵 Đang chọn: <b>{sel.count}</b> clip
          {sel.count === 0 ? ' — hãy chọn clip trong sequence trước' : ''}
          {upCaps && !upCaps.engine ? ' · ℹ️ engine sẽ tải lần đầu (~48MB)' : ''}
        </div>
        {upCaps && (upCaps.torch_cuda === false || (upCaps.gpu_count ?? 0) > 1) && (
          <div className="recut-note" style={{ color: '#ffb020', fontSize: 11 }}>
            {upCaps.torch_cuda === false
              ? '⚠️ torch đang chạy CPU (không dùng GPU) → các tính năng AI RẤT chậm. Cần cài lại torch bản CUDA (chạy CAI-DAT / setup-dist lại).'
              : `⚙️ Phát hiện ${upCaps.gpu_count} GPU (${(upCaps.gpus ?? []).join(', ')}) → đã ${
                  (upCaps.gpu_forced ?? -1) >= 0 ? 'ÉP dùng card rời (né iGPU chậm)' : 'auto'
                }. GPU dùng: ${upCaps.torch_device ?? '?'}`}
          </div>
        )}
        <Button
          variant="secondary"
          disabled={!!busy}
          onClick={() => {
            setUpDiag('⏳ Đang kiểm tra máy…');
            void wsClient
              .call<Record<string, unknown>>('auto.upscaleDiag')
              .then((d) => {
                const cuda = d.torch_cuda ? '✓ GPU' : '❌ CPU (RẤT CHẬM — cài lại torch CUDA)';
                setUpDiag(
                  `torch: ${cuda} · ${d.torch_device ?? '?'} (${d.torch_version ?? '?'})\n` +
                    `GPU Vulkan: ${((d.vulkan_gpus as string[]) ?? []).join(' , ') || '?'}\n` +
                    `Ép card rời: ${(d.gpu_forced as number) >= 0 ? 'device ' + d.gpu_forced : 'auto (1 GPU)'} · ` +
                    `VRAM trống ${d.vram_free_mb}/${d.vram_total_mb}MB\n` +
                    `NVENC: ${d.nvenc_ok ? '✓ GPU encode' : '❌ dùng CPU (chậm)'} · ${d.power_plan ?? ''}`
                );
              })
              .catch((e) => setUpDiag('❌ ' + (e instanceof Error ? e.message : String(e))));
          }}
          iconName="zap"
          full
        >
          🔍 Kiểm tra tốc độ máy (vì sao chậm?)
        </Button>
        <Button
          variant="secondary"
          disabled={!!busy}
          onClick={() => {
            setUpDiag('⏳ Đang dò API Premiere…');
            void Promise.all([
              hostInfo(),
              wsClient
                .call<{ localBuild?: number }>('update.check')
                .catch(() => ({ localBuild: 0 })),
            ])
              .then(([h, u]) => {
                const miss = (h.missing as string[]) ?? [];
                const bb = Number(h.bundleBuild ?? 0);
                const disk = Number(u?.localBuild ?? 0);
                const stale = bb > 0 && disk > 0 && bb < disk;
                setUpDiag(
                  (stale
                    ? `🚨 BUNDLE CŨ: code panel = build ${bb} nhưng đĩa = build ${disk} → KHỞI ĐỘNG LẠI PREMIERE để nạp bản mới!\n`
                    : `✓ Bundle build ${bb}${disk ? ' (đĩa ' + disk + ')' : ''}\n`) +
                  `Premiere: ${h.hostVersion ?? '?'} · UXP ${h.uxpVersion ?? '?'} · seqFps ${h.seqFps ?? '?'}\n` +
                    `Project: ${h.hasProject ? '✓' : '✗'} · Sequence: ${h.hasSequence ? '✓' : '✗'} · clip trên V1: ${h.trackItemCount ?? '?'}\n` +
                    `🔒 V1 khóa: ${h.v1Locked ?? '?'}\n` +
                    `✍️ GHI THỬ: ${h.writeTest ?? '?'}\n` +
                    (miss.length
                      ? `❌ API THIẾU/LỖI (${miss.length}):\n  ` + miss.join('\n  ')
                      : '✓ Đủ toàn bộ API plugin cần (không thiếu gì)')
                );
              })
              .catch((e) => setUpDiag('❌ ' + (e instanceof Error ? e.message : String(e))));
          }}
          iconName="target"
          full
        >
          🧩 Kiểm tra tương thích Premiere (API)
        </Button>
        {upDiag && (
          <div className="recut-note" style={{ fontSize: 11, whiteSpace: 'pre-wrap' }}>
            {upDiag}
          </div>
        )}
        <Button
          variant="primary"
          busy={busy === 'upscale'}
          disabled={sel.count === 0 || !!busy}
          onClick={() => void runUpscale()}
          iconName="sparkles"
          full
        >
          {busy === 'upscale'
            ? 'Đang upscale…'
            : upScope === 'track'
              ? 'Upscale cả track → 1080p'
              : 'Upscale clip đã chọn → 1080p'}
        </Button>
        {busy === 'upscale' && (
          <Button
            variant="secondary"
            onClick={() => {
              // HỦY NGAY job sidecar đang chạy (kill NCNN/ffmpeg) — không chỉ đặt cờ (cờ
              // chỉ được kiểm giữa các đoạn nên đoạn đang chạy sẽ chạy tới hết -> UI kẹt
              // "Đang upscale"). Gọi cancel với job_id ĐANG chạy để dừng tức thì.
              upCancel.current = true;
              if (curJobId.current)
                void wsClient.call('auto.upscaleCancel', { job_id: curJobId.current }).catch(() => {});
              setRes((p) => ({ ...p, upscale: '⏳ Đang hủy…' }));
            }}
            iconName="x"
            full
          >
            Hủy
          </Button>
        )}
        {res.upscale && <div className="recut-note">{res.upscale}</div>}
      </Section>

      {/* 🅰️ NHÓM DỰNG BẢN CẮT — 1 lượt reinsert (lọc + tỉa + xếp) */}
      <Section title="🅰️ Dựng bản cắt (1 lượt)" iconName="scissors">
        <div className="recut-note">
          Gộp 1 lần: bỏ clip kém + tỉa đầu/đuôi chết + xếp cốt truyện → dựng lại bản cắt sạch (khít,
          audio khớp). <b>Chạy nhóm này TRƯỚC khi trang trí</b> — dựng lại sẽ xoá màu/tên/chuyển cảnh đã làm.
        </div>
        {[
          ['Lọc clip kém', aFilter, setAFilter],
          ['Tỉa phần thừa', aTrim, setATrim],
          ['Xếp cốt truyện (AI)', aReorder, setAReorder],
        ].map(([label, val, set]) => (
          <label className="recut-opt" key={label as string}>
            <input
              type="checkbox"
              checked={val as boolean}
              onChange={(e) => (set as (b: boolean) => void)((e.target as HTMLInputElement).checked)}
            />
            <span>{label as string}</span>
          </label>
        ))}
        <label className="recut-opt">
          <span>Ngưỡng lọc</span>
          {num(threshold, setThreshold, '0.05', '0.1', '0.9')}
          <span className="recut-unit">bỏ nếu &lt; (cao = gắt)</span>
        </label>
        <label className="recut-opt">
          <span>Handle tỉa</span>
          {num(handleFr, setHandleFr, '1', '0', '20')}
          <span className="recut-unit">frame</span>
        </label>
        <input className="recut-input" type="text" value={goal} placeholder="Mục tiêu xếp (vd: phim hành động hài)" onChange={(e) => setGoal((e.target as HTMLInputElement).value)} disabled={!!busy} />
        <Button
          variant="primary"
          busy={busy === 'build'}
          onClick={() =>
            void run('build', 'auto.buildCut', { filter: aFilter, trim: aTrim, reorder: aReorder, threshold, handleSec, goal }, (r) =>
              r.errors?.length && r.kept === 0
                ? `⚠ ${r.errors[0]}`
                : `✓ Dựng: giữ ${r.kept}/${r.total} (bỏ ${r.dropped}) · tỉa ${r.trimmed} · xếp ${r.reordered ? 'CÓ' : '—'}.${r.errors?.length ? ' ⚠ ' + r.errors[0] : ''}`
            )
          }
          iconName="scissors"
          full
        >
          {busy === 'build' ? 'Đang dựng bản cắt…' : 'Dựng bản cắt'}
        </Button>
        {res.build && <div className="recut-note">{res.build}</div>}
      </Section>

      {/* 🅱️ NHÓM TRANG TRÍ — chạy SAU khi dựng */}
      <div className="recut-note" style={{ fontWeight: 600, marginTop: 8 }}>
        🅱️ Trang trí — chạy <b>SAU</b> khi đã dựng bản cắt (an toàn, không bị xoá):
      </div>

      <Section title="🏷️ Đổi tên + đổ màu theo cảnh" iconName="check">
        <div className="recut-note">
          Phân loại nội dung (CLIP + audio) → mỗi clip nhận <b>tên "i·loại"</b> + <b>nhãn-màu</b> theo
          loại cảnh (hành động/tĩnh/…) — như tab Tách & Tái dựng. Giữ nguyên đoạn cắt + sync.
        </div>
        <Button
          variant="secondary"
          busy={busy === 'rename'}
          onClick={() =>
            void run('rename', 'auto.renameByScene', { geminiMode: 'off' }, (r) =>
              `✓ Đổi tên ${r.renamed} + nhãn-màu ${r.colored}/${r.total} clip.${r.errors?.length ? ' ⚠ ' + r.errors[0] : ''}`
            )
          }
          iconName="check"
          full
        >
          {busy === 'rename' ? 'Đang phân loại + đổ màu…' : 'Đổi tên + đổ màu theo cảnh'}
        </Button>
        {res.rename && <div className="recut-note">{res.rename}</div>}
      </Section>

      <Section title="🎞️ Thêm chuyển cảnh" iconName="film">
        <div className="recut-note">
          Đặt transition <b>thông minh theo tín hiệu</b> (loại cảnh + năng lượng chuyển động + độ dài
          shot + audio nổ/súng): THƯA, có lý do, tự chống đặt-bừa (veto montage) &amp; đặt-quá-nhiều
          (giãn cách + trần mật độ). Dùng transition <b>hiện đại</b> (Zoom Blur / Flash / Light Leaks…),
          fallback cổ điển nếu máy chưa cài pack Impact.
        </div>
        <label className="recut-opt">
          <span>Gu chuyển cảnh</span>
          <select className="recut-num" value={txPreset} onChange={(e) => setTxPreset((e.target as HTMLSelectElement).value as typeof txPreset)} disabled={!!busy} style={{ flex: 1 }}>
            <option value="minimal">Tối giản (rất thưa, cắt thẳng là chính)</option>
            <option value="dynamic">Năng động (động: zoom/spin/flash) — khuyên dùng</option>
            <option value="cinematic">Điện ảnh (nhẹ: mờ/light-leak, dài hơi)</option>
            <option value="trendy">Trendy (dày hơn, nhiều điểm nhấn)</option>
          </select>
        </label>
        <Button variant="secondary" busy={busy === 'trans'} onClick={() => void run('trans', 'auto.transitions', { preset: txPreset }, (r) => `✓ ${r.added} chuyển cảnh + ${r.hardCuts} cắt thẳng (${r.pairs} ranh giới) — gu ${r.preset}, ${r.perMinute}/phút, bộ ${r.mode === 'modern' ? 'HIỆN ĐẠI' : 'cổ điển (fallback)'}.${r.errors?.length ? ' ⚠ ' + r.errors[0] : ''}`)} iconName="film" full>
          {busy === 'trans' ? 'Đang thêm…' : 'Thêm chuyển cảnh'}
        </Button>
        {res.trans && <div className="recut-note">{res.trans}</div>}
      </Section>

      <Section title="🎚️ Cân màu chuẩn (khớp shot)" iconName="wand">
        <div className="recut-note">
          <b>Bước 1 (kỹ thuật):</b> đo <b>từng mảnh thật</b> trên timeline (sáng · vùng tối/sáng ·
          cân-bằng-trắng vùng trung tính · độ tươi) → kéo về <b>mốc lai</b> (trung vị batch + nhích
          về trung tính/sạch) trên nhiều trục. Đồng tông + khử ám + trong trẻo; cảnh lệch xa (đêm/ngày)
          tự cân nhẹ để không cháy. Ghi <b>Lumetri lớp dưới</b> — độc lập look, chạy lại không đè.
        </div>
        <label className="recut-opt">
          <span>Mức cân</span>
          <select className="recut-num" value={colorNorm} onChange={(e) => setColorNorm((e.target as HTMLSelectElement).value as 'off' | 'moderate' | 'strong')} disabled={!!busy} style={{ flex: 1 }}>
            <option value="moderate">Vừa phải (khuyến nghị)</option>
            <option value="strong">Mạnh</option>
            <option value="off">Tắt</option>
          </select>
        </label>
        <Button variant="secondary" busy={busy === 'correct'} onClick={() => void run('correct', 'auto.correctShots', { normalize: colorNorm }, (r) => `✓ Cân ${r.corrected}/${r.total} clip (đo màu ${r.analyzed}/${r.total}, mức ${r.normalize}).${r.errors?.length ? ' ⚠ ' + r.errors[0] : ''}${r.reportPath ? '\n📄 Báo cáo màu (đối chiếu 127 clip): ' + r.reportPath : ''}`)} iconName="wand" full>
          {busy === 'correct' ? 'Đang cân màu…' : 'Cân màu chuẩn'}
        </Button>
        {res.correct && <div className="recut-note">{res.correct}</div>}
      </Section>

      <Section title="🎨 Đổ look (style)" iconName="wand">
        <div className="recut-note">
          <b>Bước 2 (sáng tạo):</b> <b>CHỌN 1 clip</b> trên timeline (vd <b>Adjustment Layer</b> bạn đặt sẵn
          trên track cao phủ hết phim) rồi ấn → đổ look CHỈ lên clip đó = <b>sửa 1 chỗ, đổi cả phim</b>.
          <b>Không chọn gì</b> → đổ per-clip lên toàn bộ. Đổi look bao nhiêu lần cũng được.
        </div>
        <label className="recut-opt">
          <span>Look chữ-ký</span>
          <select className="recut-num" value={colorLook} onChange={(e) => setColorLook((e.target as HTMLSelectElement).value)} disabled={!!busy} style={{ flex: 1 }}>
            {LOOKS.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        <label className="recut-opt">
          <span>Cường độ %</span>
          <input className="recut-num" type="number" min="0" max="100" step="5" value={colorIntensity} onChange={(e) => setColorIntensity(Math.max(0, Math.min(100, Number((e.target as HTMLInputElement).value) || 0)))} disabled={!!busy} />
          <span className="recut-unit">0–100 (nhạt→đậm)</span>
        </label>
        <Button variant="secondary" busy={busy === 'color'} onClick={() => void run('color', 'auto.applyLook', { look: colorLook, intensity: colorIntensity }, (r) => r.mode === 'selection' ? `✓ Đổ look "${r.look}" ${r.intensity}% lên clip đang chọn: ${(r.names || []).join(', ')}.` : `✓ Đổ look "${r.look}" ${r.intensity}% cho ${r.applied}/${r.total} clip (không chọn gì → toàn bộ).${r.errors?.length ? ' ⚠ ' + r.errors[0] : ''}`)} iconName="wand" full>
          {busy === 'color' ? 'Đang đổ look…' : 'Đổ look'}
        </Button>
        {res.color && <div className="recut-note">{res.color}</div>}
      </Section>

      <Section title="✨ Làm mịn da (Beauty Box)" iconName="wand">
        <div className="recut-note">
          Dò <b>mặt người</b> từng mảnh (AI). Clip có <b>mặt cận cảnh</b> (diện tích mặt ≥ ngưỡng)
          → áp plugin <b>Beauty Box</b> làm mịn da. Bỏ qua cảnh xa/mặt nhỏ + clip đã có Beauty Box.
          Cần đã cài Beauty Box (Digital Anarchy). Ctrl+Z hoàn tác.
        </div>
        <label className="recut-opt">
          <span>Ngưỡng mặt %</span>
          <input className="recut-num" type="number" min="1" max="60" step="1" value={faceMinArea} onChange={(e) => setFaceMinArea(Math.max(1, Math.min(60, Number((e.target as HTMLInputElement).value) || 1)))} disabled={!!busy} />
          <span className="recut-unit">mặt ≥ % khung mới mịn (thấp = mịn cả cảnh xa)</span>
        </label>
        <label className="recut-opt">
          <span>Độ mịn (Smoothing)</span>
          <input className="recut-num" type="number" min="0" max="100" step="1" value={bbSmoothing} onChange={(e) => setBbSmoothing(Math.max(0, Math.min(100, Number((e.target as HTMLInputElement).value) || 0)))} disabled={!!busy} />
          <span className="recut-unit">Beauty Box Smoothing Amount (mặc định 20; BB gốc 30)</span>
        </label>
        <label className="recut-opt">
          <span>Giữ chi tiết da</span>
          <input className="recut-num" type="number" min="0" max="100" step="1" value={bbSkinDetail} onChange={(e) => setBbSkinDetail(Math.max(0, Math.min(100, Number((e.target as HTMLInputElement).value) || 0)))} disabled={!!busy} />
          <span className="recut-unit">Skin Detail Smoothing (40)</span>
        </label>
        <label className="recut-opt">
          <span>Tăng tương phản</span>
          <input className="recut-num" type="number" min="0" max="100" step="1" value={bbContrast} onChange={(e) => setBbContrast(Math.max(0, Math.min(100, Number((e.target as HTMLInputElement).value) || 0)))} disabled={!!busy} />
          <span className="recut-unit">Contrast Enhance (25)</span>
        </label>
        <Button variant="secondary" busy={busy === 'smooth'} onClick={() => void run('smooth', 'auto.smoothFaces', { minFaceAreaPct: faceMinArea, smoothing: bbSmoothing, skinDetail: bbSkinDetail, contrast: bbContrast }, (r) => `✓ Mịn ${r.smoothed} clip cận-mặt (độ mịn ${r.smoothing}; dò thấy mặt ${r.facesFound}/${r.total}, đủ cận ${r.closeups}, bỏ qua đã-có ${r.skipped}).${r.decodeFailed ? ` ⚠ ${r.decodeFailed} clip KHÔNG đọc được media (codec/offline) — không phải "không có mặt".` : ''}${r.errors?.length ? ' ⚠ ' + r.errors[0] : ''}`)} iconName="wand" full>
          {busy === 'smooth' ? 'Đang dò mặt + làm mịn…' : 'Làm mịn da theo mặt'}
        </Button>
        {res.smooth && <div className="recut-note">{res.smooth}</div>}
      </Section>
    </div>
  );
}

// Icon nhỏ inline (tránh phụ thuộc — header dùng emoji ⚡).
function Icon(): React.ReactElement {
  return <span aria-hidden>⚡</span>;
}
