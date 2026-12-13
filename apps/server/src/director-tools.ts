/**
 * Sprint H.2-fix — Composite Director tools.
 *
 * The LLM's Director prompt promises a few high-level operations (analyze
 * all clips for quality, cut on the music beat, etc.) that aren't single
 * adapter calls — they compose primitives + sidecar HTTP. This module
 * exposes those composites as RPC tools so the PlanExecutor can call
 * them like any other tool.
 *
 *   context.scoreQuality   → POST sidecar /vision/analyze_clip per clip
 *   context.detectBeats    → POST sidecar /beats for the music file
 *   timeline.cutOnBeats    → fetch beats + iterate adapter.cutClip
 *   context.scanClips      → listClips + persist metadata to SQLite
 */

import { promises as fs, type Dirent } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Logger } from '@directorai/shared';
import type { IPremiereAdapter } from '@directorai/premiere-adapter';
import type { Clip, Seconds } from '@directorai/core';
import {
  EFFECT_PRESETS,
  pickColorPresetForMood,
  getScaledLook,
  getColorLook,
  COLOR_LOOKS,
  getLumetriRecipe,
  scaleRecipe,
  type LumetriRecipe,
} from '@directorai/effect-library';
import { listModuleInfos } from '@directorai/modules';
import { buildFcpxml, type FcpClip, type FcpTimeline } from '@directorai/fcpxml';
import { resolvePlan, type PlanPreview } from './plan-resolver.js';
import { applyResolvedPlan, type ApplyResult } from './plan-executor.js';
import { readPrprojMedia } from './prproj-reader.js';
import type { CheckpointStore } from './checkpoint-store.js';
import {
  assertReinsertOperationSafe,
  assessReinsertPairedPlanV2,
  REINSERT_V2_COPY_CONFIRM_TOKEN,
  type ReinsertPairedSegmentV2,
  type ReinsertPlanContextV2,
} from './reinsert-safety.js';

const SIDECAR_URL = process.env.CONTEXT_ENGINE_URL ?? 'http://127.0.0.1:8000';

interface SidecarAnalyzeClip {
  path: string;
  duration_sec: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  sample_count: number;
  elapsed_ms: number;
  quality: {
    blur: number;
    exposure: number;
    focus: number;
    framing: number;
    composite: number;
  };
}

interface SidecarBeats {
  tempo_bpm: number;
  beats_sec: number[];
}

/** Thao tác đã verify ghi được trên Premiere 26 (Track A). Kế hoạch edit
 *  (AI-3) chỉ được chứa các action này — guard phía server ép buộc. */
export const SAFE_PLAN_ACTIONS = [
  'disable',
  'enable',
  'trim',
  'move',
  'rename',
  'transition',
] as const;
export type SafePlanAction = (typeof SAFE_PLAN_ACTIONS)[number];

export interface EditPlanStep {
  order: number;
  action: SafePlanAction;
  target_path: string;
  params: Record<string, unknown>;
  reason: string;
  reversible: boolean;
}

export interface EditPlanOutOfScope {
  want: string;
  needs: string;
  why: string;
}

/** LF3 — Lớp tự sự: một CHƯƠNG của phim dài (mô tả, không thực thi). */
export interface EditPlanChapter {
  name: string;
  purpose: string;
  pacing: string;
  target_duration_sec: number;
  clip_paths: string[];
}

/** LF1 — Tham số định hướng phim dài cho planner (tất cả optional). */
export interface LongformOptions {
  targetDurationSec?: number;
  keepRatio?: number;
  pacingProfile?: string;
  structure?: 'three_act' | '3act' | 'chapters' | 'recap';
}

export interface EditPlan {
  goal_understanding: string;
  strategy: string;
  steps: EditPlanStep[];
  out_of_scope: EditPlanOutOfScope[];
  /** LF3 — chương tự sự (phim dài); rỗng cho short-form. */
  chapters?: EditPlanChapter[];
  total_target_duration_sec?: number;
  estimated_kept_clips?: number;
  estimated_impact: string;
  requires_preview: boolean;
  rejected_unsafe_steps?: number;
  confidence: number;
}

export interface EditPlanResult {
  edit_plan: EditPlan;
  video_map: unknown;
  clips_understood: number;
  clips_failed: number;
  errors: { clip_path: string; error: string }[];
}

async function sidecarPost<T>(path: string, payload: object): Promise<T> {
  const res = await fetch(`${SIDECAR_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`sidecar ${path} HTTP ${res.status}: ${txt.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

/**
 * POST cho op CHẠY LÂU (/upscale nhiều phút trên GPU chậm, /separate demucs). Dùng
 * `node:http` vì `fetch` (undici) có `headersTimeout` ngầm ~5 PHÚT -> op dài bị abort ->
 * panel báo "fetch failed" OAN dù sidecar vẫn đang chạy và thực ra làm xong (đúng ca máy
 * nhân viên chậm hơn máy chính). node:http chờ vô hạn; Hủy vẫn dừng qua /upscale/cancel;
 * sidecar chết -> 'error' bắt được. (Op NGẮN vẫn dùng `sidecarPost`/fetch ở trên.)
 */
function sidecarPostLong<T>(reqPath: string, payload: object): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload));
    const u = new URL(`${SIDECAR_URL}${reqPath}`);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port || 80,
        path: u.pathname + u.search,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': body.length },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const txt = Buffer.concat(chunks).toString('utf8');
          const code = res.statusCode ?? 0;
          if (code >= 200 && code < 300) {
            try {
              resolve(JSON.parse(txt) as T);
            } catch (e) {
              reject(new Error(`sidecar ${reqPath} JSON parse: ${(e as Error).message}`));
            }
          } else {
            reject(new Error(`sidecar ${reqPath} HTTP ${code}: ${txt.slice(0, 200)}`));
          }
        });
      }
    );
    req.on('error', (e: Error) => reject(new Error(`sidecar ${reqPath}: ${e.message}`)));
    req.write(body);
    req.end();
  });
}

/**
 * TIỀN-KIỂM sidecar: GET /docs timeout ngắn → true nếu sidecar :8000 SỐNG.
 * Dùng để fail-fast TRƯỚC khi pipeline động vào timeline (tránh "cắt xong rồi
 * dừng" khi sidecar chưa chạy). Không ném — chỉ trả boolean.
 */
async function sidecarReachable(timeoutMs = 3500): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch(`${SIDECAR_URL}/docs`, { signal: ctrl.signal });
    clearTimeout(t);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * R4 — Dựng FcpTimeline từ cut-list (N sub-đoạn của 1 NGUỒN, nối tiếp nhau trên
 * spine). Mỗi cảnh → 1 clip editable tại đúng in-point gốc. Người dùng Import
 * FCPXML → sequence editable khớp y cut-list adaptive (hợp nhất preview↔editable;
 * UXP không có razor nên đi đường FCPXML). Hàm THUẦN → test không cần sidecar.
 */
export function scenesToRecutTimeline(
  videoPath: string,
  scenes: { startSec: number; durationSec: number }[],
  probe: { width: number; height: number; fps: number; duration: number; hasAudio: boolean },
  name?: string
): FcpTimeline {
  let t = 0;
  const clips = scenes.map((s, i) => {
    const clip = {
      assetPath: videoPath,
      name: `Cảnh ${i + 1}`,
      timelineStartSec: t,
      sourceInSec: s.startSec,
      durationSec: s.durationSec,
      assetDurationSec: probe.duration || undefined,
      hasAudio: probe.hasAudio,
    };
    t += s.durationSec;
    return clip;
  });
  return {
    name: name ?? 'Recut cut-list',
    fps: probe.fps > 0 ? probe.fps : 30,
    width: probe.width || 1920,
    height: probe.height || 1080,
    clips,
  };
}

/**
 * FB2 — Khử TRÙNG đường dẫn clip (giữ thứ tự xuất hiện đầu). 1 file dùng nhiều
 * lần trên timeline → clipPaths lặp → planner Vision phân tích lặp, ăn hết cap
 * 150, tốn cost/thời gian Gemini; dead-air phân tích lặp. Dedupe trước khi gửi.
 */
export function dedupePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    const key = String(p ?? '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/** P0 ASM — Đường ra phim mặc định: cạnh clip nguồn, tên DirectorAI_film.mp4. */
export function defaultFilmOut(firstClipPath: string): string {
  const norm = String(firstClipPath ?? '').replace(/\\/g, '/');
  const dir = norm.includes('/') ? norm.slice(0, norm.lastIndexOf('/')) : '.';
  return `${dir}/DirectorAI_film.mp4`;
}

// ─── Chuyển cảnh THEO NGỮ CẢNH (editorial rule-engine) ────────────────────
// matchName ĐÃ VERIFY áp được live trên Premiere 26 (transitionProbe 10/10).
const TX_DISSOLVE = 'ADBE Additive Dissolve';
const TX_DIP_BLACK = 'AE.ADBE Dip To Black';
const TX_DIP_WHITE = 'AE.ADBE Dip To White';

/**
 * PALETTE chuyển cảnh theo Ý ĐỒ (intent) — mỗi ý đồ có ≥1 matchName + thời lượng:
 *   flash    — vào cao trào/đấu súng (impact)
 *   action   — nối mạch hành động (chuyển động; nhiều tên → LUÂN PHIÊN cho đỡ nhàm)
 *   chapter  — ngắt hồi cuối mạch hành động dài
 *   dissolve — trôi thời gian đoạn tĩnh
 * action = [] nghĩa là KHÔNG đặt transition cho action→action (giữ hard-cut).
 */
export interface TxPalette {
  flash: string[];
  action: string[];
  chapter: string[];
  dissolve: string[];
  dur: { flash: number; action: number; chapter: number; dissolve: number };
}

/** Bộ NATIVE (mặc định, luôn có trên mọi máy) — dùng khi thiếu pack hiện đại. */
const NATIVE_PALETTE: TxPalette = {
  flash: [TX_DIP_WHITE],
  action: [], // native không có transition action đẹp → giữ hard-cut ("cắt là vua")
  chapter: [TX_DIP_BLACK],
  dissolve: [TX_DISSOLVE],
  dur: { flash: 0.15, action: 0.35, chapter: 0.6, dissolve: 0.4 },
};

/**
 * Bộ HIỆN ĐẠI "Năng động" (pack Impact) — matchName ĐÃ VERIFY áp live PPro 26
 * (curate: mỗi cái test trên 1 ranh giới sạch → +1 transition). Whip LOẠI (lỗi C2).
 */
const IMPACT_DYNAMIC_NAMES = {
  flash: ['AE.AE_Impact_Flash'],
  action: ['AE.AE_Impact_Zoom_Blur', 'AE.AE_Impact_Directional_Blur', 'AE.AE_Impact_Spin'],
  chapter: ['AE.AE_Impact_Light_Leaks'],
  dissolve: ['AE.AE_Impact_Blur_dissolve'],
};

/**
 * Dựng palette "Năng động" từ danh sách transition CÓ THẬT trên máy
 * (getAvailableTransitions). Có Impact → dùng; thiếu → fallback native PER-INTENT
 * (giữ chạy được trên máy chưa cài pack). action fallback = [] (hard-cut).
 */
export function buildDynamicPalette(available: readonly string[]): TxPalette {
  const set = new Set(available);
  const pref = (impact: string[], native: string[]): string[] => {
    const ok = impact.filter((n) => set.has(n));
    return ok.length ? ok : native;
  };
  return {
    flash: pref(IMPACT_DYNAMIC_NAMES.flash, [TX_DIP_WHITE]),
    action: pref(IMPACT_DYNAMIC_NAMES.action, []),
    chapter: pref(IMPACT_DYNAMIC_NAMES.chapter, [TX_DIP_BLACK]),
    dissolve: pref(IMPACT_DYNAMIC_NAMES.dissolve, [TX_DISSOLVE]),
    dur: { flash: 0.2, action: 0.35, chapter: 0.6, dissolve: 0.4 },
  };
}

/** Máy có cài pack Impact hiện đại không (mốc: Zoom Blur — cái đặc trưng nhất). */
export function hasModernTransitions(available: readonly string[]): boolean {
  return available.includes('AE.AE_Impact_Zoom_Blur');
}

export type SceneKind = 'calm' | 'climax' | 'intro' | 'combat' | 'motion' | 'other';

/** Quy loại cảnh từ nhãn taxonomy (substring — bền với cách diễn đạt/typo). */
export function sceneKind(label: string): SceneKind {
  const m = (label ?? '').toLowerCase();
  if (/nổ|cao trào|climax|explos/.test(m)) return 'climax';
  if (/giới thiệu|mở màn|intro|setup|khởi/.test(m)) return 'intro';
  if (/tĩnh|diễn|lắng|calm|static|dialog|nghỉ/.test(m)) return 'calm';
  if (/bắn|cận chiến|combat|fight|shoot|đấu/.test(m)) return 'combat';
  if (/di chuyển|hành động|action|move|run|chạy/.test(m)) return 'motion';
  return 'other';
}

export interface TxDecision {
  matchName: string;
  durationSec: number;
  reason: string;
}

const isPeak = (k: SceneKind): boolean => k === 'combat' || k === 'climax';
const isAction = (k: SceneKind): boolean => k === 'combat' || k === 'climax' || k === 'motion';

/**
 * Quyết transition 1 ranh giới ĐỘC LẬP (per-pair) — gu tinh tế:
 *  - vào cao trào/đấu súng (chưa ở peak) → Dip to White nhẹ (flash impact)
 *  - tĩnh → tĩnh (trôi thời gian)         → Additive Dissolve (mờ)
 * KHÔNG xử dip-black ở đây (dip-black cần ngữ cảnh KHỐI — xem planTransitions).
 */
export function decideTransition(
  labelA: string,
  labelB: string,
  durScale = 1,
  palette: TxPalette = NATIVE_PALETTE
): TxDecision | null {
  const a = sceneKind(labelA);
  const b = sceneKind(labelB);
  const d = (s: number): number => Math.max(0.1, Math.round(s * durScale * 1000) / 1000);
  if (isPeak(b) && !isPeak(a) && palette.flash.length)
    return { matchName: palette.flash[0]!, durationSec: d(palette.dur.flash), reason: 'vào cao trào/đấu súng → flash' };
  if (a === 'calm' && b === 'calm' && palette.dissolve.length)
    return { matchName: palette.dissolve[0]!, durationSec: d(palette.dur.dissolve), reason: 'tĩnh→tĩnh → mờ chồng' };
  if (isAction(a) && isAction(b) && palette.action.length)
    return { matchName: palette.action[0]!, durationSec: d(palette.dur.action), reason: 'nối mạch hành động → chuyển động' };
  return null;
}

/**
 * KẾ HOẠCH transition CẢ DÒNG (block-aware) — gu "tinh tế / điện ảnh".
 * Nguyên tắc "cắt là vua": mặc định hard-cut; transition là dấu câu hiếm + có chủ đích.
 *
 *  - Dip to Black (ngắt hồi): CHỈ khi KẾT THÚC một MẠCH hành động dài (≥ actionRun
 *    clip combat/đấu/di-chuyển liên tiếp) rồi rẽ sang cảnh không-hành-động. Cap
 *    maxDipBlack (ưu tiên mạch dài nhất). → KHÔNG fire theo nhãn "giới thiệu" lẻ.
 *  - Flash (Dip to White): vào cao trào/đấu súng từ ngoài peak. Cap maxFlash.
 *  - Dissolve: đoạn tĩnh→tĩnh.
 *
 * Trả mảng quyết định dài (labels.length - 1), phần tử null = HARD CUT.
 */
export function planTransitions(
  labels: string[],
  opts: {
    durScale?: number;
    maxDipBlack?: number;
    maxFlash?: number;
    actionRun?: number;
    palette?: TxPalette;
    actionSpacing?: number;
  } = {}
): (TxDecision | null)[] {
  const durScale = opts.durScale ?? 1;
  const palette = opts.palette ?? NATIVE_PALETTE;
  const maxDip = opts.maxDipBlack ?? 2;
  const maxFlash = opts.maxFlash ?? 3;
  const minRun = opts.actionRun ?? 3;
  // action transition thưa (cách ≥ actionSpacing ranh giới) → động mà KHÔNG spam.
  const actionSpacing = opts.actionSpacing ?? 5;
  const d = (s: number): number => Math.max(0.1, Math.round(s * durScale * 1000) / 1000);
  const kinds = labels.map(sceneKind);
  const n = kinds.length;
  const out: (TxDecision | null)[] = [];
  if (n < 2) return out;

  // Ứng viên chapter (ngắt hồi): ranh giới i nơi mạch-hành-động kết thúc (≥ minRun) → non-action.
  const dipCands: { i: number; run: number }[] = [];
  for (let i = 0; i < n - 1; i++) {
    if (isAction(kinds[i]!) && !isAction(kinds[i + 1]!)) {
      let run = 0;
      for (let j = i; j >= 0 && isAction(kinds[j]!); j--) run++;
      if (run >= minRun) dipCands.push({ i, run });
    }
  }
  const dipSet = new Set(
    dipCands
      .sort((a, b) => b.run - a.run)
      .slice(0, maxDip)
      .map((c) => c.i)
  );

  let flashes = 0;
  let actionIdx = 0; // xoay vòng palette.action cho đa dạng
  let lastActionAt = -Infinity;
  for (let i = 0; i < n - 1; i++) {
    const a = kinds[i]!;
    const b = kinds[i + 1]!;
    // 1) chapter — kết mạch hành động dài
    if (dipSet.has(i) && palette.chapter.length) {
      out.push({ matchName: palette.chapter[0]!, durationSec: d(palette.dur.chapter), reason: 'kết thúc mạch hành động dài → ngắt hồi' });
      lastActionAt = i;
      continue;
    }
    // 2) flash — vào cao trào/đấu súng (cap maxFlash)
    if (isPeak(b) && !isPeak(a) && palette.flash.length) {
      if (flashes < maxFlash) {
        flashes++;
        out.push({ matchName: palette.flash[0]!, durationSec: d(palette.dur.flash), reason: 'vào cao trào/đấu súng → flash' });
        continue;
      }
      out.push(null);
      continue;
    }
    // 3) dissolve — tĩnh→tĩnh
    if (a === 'calm' && b === 'calm' && palette.dissolve.length) {
      out.push({ matchName: palette.dissolve[0]!, durationSec: d(palette.dur.dissolve), reason: 'tĩnh→tĩnh → mờ chồng' });
      continue;
    }
    // 4) action — nối mạch hành động (THƯA + luân phiên tên cho đỡ nhàm)
    if (isAction(a) && isAction(b) && palette.action.length && i - lastActionAt >= actionSpacing) {
      const name = palette.action[actionIdx % palette.action.length]!;
      actionIdx++;
      lastActionAt = i;
      out.push({ matchName: name, durationSec: d(palette.dur.action), reason: 'nối mạch hành động → chuyển động (luân phiên)' });
      continue;
    }
    out.push(null);
  }
  return out;
}

// ─── PHASE 2 — ĐẶT transition THÔNG MINH (placement model theo tín hiệu) ────
/**
 * Tín hiệu 1 shot phục vụ ĐẶT transition (từ /shots/analyze):
 *   label (loại cảnh) · motion (0-1 optical-flow = NĂNG LƯỢNG) ·
 *   durationSec (độ dài — bảo vệ montage) · audioTags (nổ/súng = điểm nhấn).
 */
export interface ShotSig {
  label: string;
  motion: number;
  durationSec: number;
  audioTags?: string[];
}

/** Tham số ĐẶT transition (mật độ + veto) — điều bởi preset gu. */
export interface TxPlacementParams {
  maxPerMinute: number; // TRẦN mật độ toàn timeline → không bao giờ quá nhiều
  minGapSec: number; // 2 transition cách nhau tối thiểu (không dồn cục)
  minShotSec: number; // shot ngắn hơn = montage → CẤM transition "mượt"
  durScale: number;
  actionRun: number; // mạch hành động dài ≥ → ứng viên ngắt hồi (chapter)
  dynamicTypes: boolean; // action dùng zoom/spin (true) hay chỉ mờ nhẹ (false)
}

export interface TxPreset extends TxPlacementParams {
  key: 'minimal' | 'dynamic' | 'cinematic' | 'trendy';
  name: string;
}

/**
 * 4 PRESET GU (Phase 3) — mỗi gu là 1 bộ tham số MẬT ĐỘ + kiểu:
 *  - Tối giản: rất thưa, chỉ mốc cấu trúc, kiểu nhẹ.
 *  - Năng động: động (zoom/spin) theo năng lượng, mật độ vừa.
 *  - Điện ảnh: nhẹ (mờ/light-leak), dài hơi, thưa-vừa.
 *  - Trendy: dày hơn, nhiều flash/động.
 */
export const TX_PRESETS: Record<string, TxPreset> = {
  minimal: { key: 'minimal', name: 'Tối giản', maxPerMinute: 1.5, minGapSec: 8, minShotSec: 1.5, durScale: 1.1, actionRun: 3, dynamicTypes: false },
  dynamic: { key: 'dynamic', name: 'Năng động', maxPerMinute: 4, minGapSec: 4, minShotSec: 1.2, durScale: 1, actionRun: 3, dynamicTypes: true },
  cinematic: { key: 'cinematic', name: 'Điện ảnh', maxPerMinute: 2.5, minGapSec: 6, minShotSec: 1.4, durScale: 1.3, actionRun: 3, dynamicTypes: false },
  trendy: { key: 'trendy', name: 'Trendy', maxPerMinute: 5, minGapSec: 3, minShotSec: 1, durScale: 0.9, actionRun: 3, dynamicTypes: true },
};

const IMPACT_AUDIO = /explos|gun|shot|boom|bang|blast|nổ|súng|đạn/i;
const hasImpactAudio = (tags?: string[]): boolean => (tags ?? []).some((t) => IMPACT_AUDIO.test(t));

interface TxCand {
  i: number;
  startSec: number;
  intent: 'flash' | 'action' | 'chapter' | 'dissolve';
  score: number;
  name: string;
  dur: number;
}

/**
 * ĐẶT transition THÔNG MINH — chấm điểm từng ranh giới theo TÍN HIỆU THẬT
 * (đổi loại cảnh, năng lượng motion, chênh năng lượng, điểm nhấn audio, "thở"),
 * rồi lọc bằng 3 CƠ CHẾ chống-đặt-bừa/đặt-nhiều:
 *   1) VETO montage — 2 shot đều ngắn (< minShotSec) → cấm transition mượt
 *      (thêm vào chuỗi cắt nhanh sẽ phá nhịp — lỗi nghiệp dư số 1).
 *   2) GIÃN CÁCH — 2 transition phải cách ≥ minGapSec giây (không dồn cục).
 *   3) NGÂN SÁCH MẬT ĐỘ — tổng ≤ maxPerMinute × phút; xếp theo điểm, tham lam
 *      lấy cái điểm cao nhất còn thoả giãn-cách cho tới khi hết ngân sách.
 * → transition THƯA, CÓ LÝ DO, không phá cảm giác xem phim.
 */
export function planTransitionsSmart(
  shots: ShotSig[],
  palette: TxPalette,
  preset: TxPlacementParams
): (TxDecision | null)[] {
  const n = shots.length;
  const out: (TxDecision | null)[] = new Array(Math.max(0, n - 1)).fill(null);
  if (n < 2) return out;

  const kinds = shots.map((s) => sceneKind(s.label));
  const d = (s: number): number => Math.max(0.1, Math.round(s * preset.durScale * 1000) / 1000);
  // Độ dài HIỆU DỤNG (thiếu dữ liệu → mặc định 2s) để giãn-cách/ngân-sách vẫn đúng.
  const eff = (s: ShotSig): number => (s.durationSec > 0 ? s.durationSec : 2);
  const totalDur = shots.reduce((a, s) => a + eff(s), 0);
  const boundaryTime: number[] = [];
  {
    let t = 0;
    for (let i = 0; i < n; i++) {
      t += eff(shots[i]!);
      boundaryTime[i] = t;
    }
  }

  // Ứng viên chapter (ngắt hồi): kết mạch hành động dài (≥ actionRun) → non-action.
  const dipRun = new Map<number, number>();
  for (let i = 0; i < n - 1; i++) {
    if (isAction(kinds[i]!) && !isAction(kinds[i + 1]!)) {
      let run = 0;
      for (let j = i; j >= 0 && isAction(kinds[j]!); j--) run++;
      if (run >= preset.actionRun) dipRun.set(i, run);
    }
  }

  // 1 ứng viên / ranh giới (intent + điểm). Ranh giới không đạt = bỏ (hard cut).
  const cands: TxCand[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = shots[i]!;
    const b = shots[i + 1]!;
    const ka = kinds[i]!;
    const kb = kinds[i + 1]!;
    const mMax = Math.max(a.motion, b.motion);
    const mDelta = Math.abs(a.motion - b.motion);
    const sceneChange = ka !== kb;
    const shortPair =
      a.durationSec > 0 && b.durationSec > 0 && a.durationSec < preset.minShotSec && b.durationSec < preset.minShotSec;
    const startSec = boundaryTime[i]!;

    // 1) chapter — mốc CẤU TRÚC, điểm cao nhất (ưu tiên giữ qua ngân sách)
    if (dipRun.has(i) && palette.chapter.length) {
      cands.push({ i, startSec, intent: 'chapter', score: 0.9 + Math.min(0.09, (dipRun.get(i)! - 3) * 0.02), name: palette.chapter[0]!, dur: d(palette.dur.chapter) });
      continue;
    }
    // 2) flash — vào cao trào/đấu súng HOẶC audio nổ/súng (điểm nhấn)
    if (palette.flash.length && ((isPeak(kb) && !isPeak(ka)) || hasImpactAudio(b.audioTags))) {
      const score = 0.55 + mMax * 0.25 + mDelta * 0.2 + (hasImpactAudio(b.audioTags) ? 0.15 : 0);
      cands.push({ i, startSec, intent: 'flash', score, name: palette.flash[0]!, dur: d(palette.dur.flash) });
      continue;
    }
    // 3) action — hai shot hành động + NĂNG LƯỢNG CAO + KHÔNG montage vụn
    if (preset.dynamicTypes && palette.action.length && isAction(ka) && isAction(kb) && mMax >= 0.45 && !shortPair) {
      const score = 0.3 + mMax * 0.35 + (sceneChange ? 0.1 : 0);
      cands.push({ i, startSec, intent: 'action', score, name: '', dur: d(palette.dur.action) });
      continue;
    }
    // 4) dissolve — tĩnh/năng-lượng-thấp + đổi cảnh HOẶC "thở" (shot dài sau chuỗi ngắn)
    const breath = b.durationSec >= 2.5 && a.durationSec > 0 && a.durationSec < 1.5;
    const lowEnergy = mMax < 0.3;
    if (palette.dissolve.length && !shortPair && ((ka === 'calm' && kb === 'calm') || (lowEnergy && (sceneChange || breath)))) {
      const score = 0.35 + (sceneChange ? 0.2 : 0) + (breath ? 0.2 : 0) + Math.max(0, 0.3 - mMax);
      cands.push({ i, startSec, intent: 'dissolve', score, name: palette.dissolve[0]!, dur: d(palette.dur.dissolve) });
      continue;
    }
  }

  // NGÂN SÁCH + GIÃN CÁCH: xếp điểm giảm dần, tham lam chọn.
  const budget = Math.max(1, Math.round((preset.maxPerMinute * totalDur) / 60));
  cands.sort((x, y) => y.score - x.score);
  const placedTimes: number[] = [];
  let actionIdx = 0;
  const reason: Record<TxCand['intent'], string> = {
    flash: 'vào cao trào/đấu súng → flash',
    action: 'nối mạch hành động (năng lượng cao) → chuyển động',
    chapter: 'kết mạch hành động dài → ngắt hồi',
    dissolve: 'đổi cảnh nhẹ / điểm thở → mờ chồng',
  };
  for (const c of cands) {
    if (placedTimes.length >= budget) break;
    if (placedTimes.some((t) => Math.abs(t - c.startSec) < preset.minGapSec)) continue;
    let name = c.name;
    if (c.intent === 'action') {
      name = palette.action[actionIdx % palette.action.length]!;
      actionIdx++;
    }
    out[c.i] = { matchName: name, durationSec: c.dur, reason: reason[c.intent] };
    placedTimes.push(c.startSec);
  }
  return out;
}

// ─── CÂN MÀU CHUẨN (correction / shot-matching) — MVP đo thông minh + đa trục ───
/** Tín hiệu màu 1 clip (từ /color/analyze), đo THEO ĐOẠN in/out. */
export interface ColorSignal {
  brightness: number; // 0..1 mid (mean V) — cho exposure
  shadow: number; // 0..1 percentile 10 V — cho vùng tối (shadows)
  highlight: number; // 0..1 percentile 90 V — cho vùng sáng (highlights)
  black: number; // 0..1 percentile 2 V — điểm đen (blacks, căng dải)
  white: number; // 0..1 percentile 98 V — điểm trắng (whites, căng dải)
  warmth: number; // -1..1 — WB đo từ vùng trung tính
  tint: number; // -1..1 — trục ám xanh-lá/hồng
  saturation: number; // 0..1 mean S — cho độ tươi
}

const clampN = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * Gamma xấp xỉ của tín hiệu V (sRGB-ish) — dùng đổi giữa "độ sáng encoded" và STOP.
 * TODO(HM-7): chốt lại bằng đo thực nghiệm phản hồi Lumetri (dry-run + /color/analyze).
 */
const V_GAMMA = 2.2;

/**
 * CÂN MÀU (v2 — chống cộng dồn). Kéo 1 clip về `target` bằng MỘT đường luminance
 * phân vai KHÔNG chồng lấn, để cân MẠNH mà không vọt lố (nguyên nhân cũ: exposure +
 * shadows + highlights + blacks + whites đều lấy từ CÙNG kênh V nên cộng dồn → cháy/bệt).
 *
 *   • exposure  → khớp MID (mean V), tính theo STOP thật: e = γ·log2(target.mid / sig.mid)
 *   • blacks    → khớp ĐIỂM ĐEN nhưng CHỈ phần DƯ sau khi đã áp exposure (residual)
 *   • whites    → khớp ĐIỂM TRẮNG, cũng chỉ phần dư
 *   • temperature/tint → khử ám (WB) về trung tính
 *   • saturation → khớp độ tươi theo DELTA (không còn tỉ lệ → nhất quán giữa clip)
 *   • shadows/highlights: KHÔNG đụng ở lớp 'correct' (giao cho lớp look) — đây là điểm
 *     mấu chốt diệt cộng dồn; chúng tương quan gần hoàn toàn với exposure.
 *
 * `strength` 0..1: giảm cho outlier CỰC ĐOAN (đêm/ngày) để không cháy. mode 'off' → rỗng.
 */
export function computeCorrection(
  sig: ColorSignal,
  target: ColorSignal,
  mode: 'off' | 'moderate' | 'strong' = 'moderate',
  strength = 1
): LumetriRecipe {
  if (mode === 'off') return {};
  // ─── Hằng số CALIBRATE (HM-3/HM-7) — chỉ còn 3 trục sáng (exposure + 2 điểm dải) ───
  // ends: gain trên phần DƯ điểm đen/trắng (đơn vị: slider Lumetri / đơn-vị-V).
  const g =
    mode === 'strong'
      ? { expCap: 2.5, ends: 220, endCap: 50, wb: 140, tempCap: 55, tintCap: 50, sat: 130, satCap: 55 }
      : { expCap: 1.5, ends: 160, endCap: 35, wb: 90, tempCap: 35, tintCap: 30, sat: 100, satCap: 30 };
  // fin(): chặn NaN/Infinity (clip thiếu trục → coi như 0, không đẩy NaN xuống Lumetri).
  const fin = (x: number): number => (Number.isFinite(x) ? x : 0);
  const k = clampN(strength, 0, 1);

  // 1) EXPOSURE theo stop thật. Guard chia 0 (clip đen thui → ratio lớn → clamp trần).
  const mid = sig.brightness > 1e-4 ? sig.brightness : 1e-4;
  const eRaw = V_GAMMA * Math.log2(target.brightness > 1e-4 ? target.brightness / mid : 1e-4 / mid);
  const exposure = clampN(fin(eRaw * k), -g.expCap, g.expCap);

  // 2) BLACKS/WHITES = phần DƯ sau exposure (đã capped). me = hệ số exposure áp lên V encoded.
  //    → blacks/whites KHÔNG lặp lại việc exposure đã làm (chống cộng dồn).
  const me = Math.pow(2, exposure / V_GAMMA);
  // Dự đoán điểm đen/trắng SAU exposure, kẹp về dải V hợp lệ [0,1] (V vật lý không vượt 1).
  const blackPred = clampN(fin(sig.black * me), 0, 1);
  const whitePred = clampN(fin(sig.white * me), 0, 1);
  const blacks = clampN(fin((target.black - blackPred) * g.ends * k), -g.endCap, g.endCap);
  const whites = clampN(fin((target.white - whitePred) * g.ends * k), -g.endCap, g.endCap);

  // 3) WB khử ám + 4) saturation theo DELTA (nhất quán giữa clip, không còn tỉ lệ nổ).
  const temperature = clampN(fin((target.warmth - sig.warmth) * g.wb * k), -g.tempCap, g.tempCap);
  const tint = clampN(fin((target.tint - sig.tint) * g.wb * k), -g.tintCap, g.tintCap);
  const saturation = clampN(fin(100 + (target.saturation - sig.saturation) * g.sat * k), 100 - g.satCap, 100 + g.satCap);

  // shadows/highlights = 0 (identity) ở lớp 'correct': KHÔNG cộng dồn, nhưng vẫn GHI để
  // chạy-lại ghi đè sạch giá trị buggy cũ (idempotent). Tông vùng tối/sáng để cho lớp look.
  return { exposure, blacks, whites, shadows: 0, highlights: 0, temperature, tint, saturation };
}

/** Trung vị (median) — bền với outlier hơn mean cho mục tiêu khớp shot. */
export function median(arr: number[]): number {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** P0 ASM — Kết quả ghép phim (khớp assemble_film/assemble_auto sidecar). */
export interface AssembleResult {
  ok: boolean;
  out_path: string;
  duration_sec?: number;
  expected_duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  clips?: number;
  encoder?: string;
  dropped?: string[];
  notes?: string[];
  segments?: { path: string; in_sec?: number; out_sec?: number }[];
  error?: string;
}

export interface CompositeToolDeps {
  readonly adapter: IPremiereAdapter;
  readonly logger: Logger;
  /** SAFE-2 — kho checkpoint (P4.06). Nếu có, applyPlan tự snapshot trước
   *  khi ghi thật để hoàn tác/khôi phục. */
  readonly checkpoints?: CheckpointStore;
  /** Gọi THẲNG 1 method trên panel (vd `timeline.insertClips` — method panel-only,
   *  không nằm trong IPremiereAdapter). Bằng `wsServer.panelCall`. */
  readonly rawPanelCall?: <T = unknown>(
    method: string,
    params?: unknown,
    timeoutMs?: number
  ) => Promise<T>;
}

interface ReinsertV2CopyRouteParams {
  readonly confirmToken: string;
  readonly copyOnly: true;
  readonly sourceSequenceId: string;
  readonly cloneSequenceId: string;
  readonly request: {
    readonly expectedProjectPath: string;
    readonly approvedPlanHash: string;
    readonly copyOnly: true;
    readonly expectedInitialTargetClipCounts: { readonly video: number; readonly audio: number };
    readonly context: ReinsertPlanContextV2;
    readonly segments: readonly ReinsertPairedSegmentV2[];
  };
}

/** PATH-FIX phương án 3 — index tên file 2 mức: khớp ĐÚNG basename, và
 *  khớp KHÔNG phân biệt đuôi (clip "0530" ↔ file "0530.mp4"). */
function buildNameIndex(items: readonly { name: string; fullPath: string }[]): {
  exact: Map<string, string>;
  noext: Map<string, string>;
} {
  const exact = new Map<string, string>();
  const noext = new Map<string, string>();
  for (const it of items) {
    const b = it.name.toLowerCase();
    if (!exact.has(b)) exact.set(b, it.fullPath);
    const ne = b.replace(/\.[^.]+$/, '');
    if (ne && !noext.has(ne)) noext.set(ne, it.fullPath);
  }
  return { exact, noext };
}

/** Khớp tên clip → path: thử ĐÚNG basename trước, rồi bỏ-đuôi. */
function matchClipNames(
  clipNames: readonly string[],
  idx: { exact: Map<string, string>; noext: Map<string, string> }
): { resolved: { name: string; fullPath: string }[]; unresolved: string[] } {
  const resolved: { name: string; fullPath: string }[] = [];
  const unresolved: string[] = [];
  const seen = new Set<string>();
  for (const name of clipNames) {
    const base = (name.split(/[\\/]/).pop() ?? name).toLowerCase();
    if (seen.has(base)) continue;
    seen.add(base);
    const hit = idx.exact.get(base) ?? idx.noext.get(base.replace(/\.[^.]+$/, ''));
    if (hit) resolved.push({ name, fullPath: hit });
    else unresolved.push(name);
  }
  return { resolved, unresolved };
}

/**
 * Đánh giá tổng quan từ danh sách shot đã phân loại (mirror sidecar `_assess` để
 * ghép được nhiều source theo thứ tự timeline): phân bố theo thời lượng, % cao trào
 * vs filler, chất lượng TB, đoạn kém, cảnh báo (thiếu cao trào / nhiều filler / mờ / mở màn yếu).
 */
export function assessShots(shots: Record<string, unknown>[]): Record<string, unknown> {
  const n = shots.length;
  if (n === 0) return { shotCount: 0, warnings: ['Không có đoạn nào để phân tích.'] };
  const lbl = (s: Record<string, unknown>): string => String(s.label ?? '');
  const dur = (s: Record<string, unknown>): number => Number(s.duration_sec ?? 0);
  const qual = (s: Record<string, unknown>): number => Number(s.quality ?? 0);
  const totalDur = shots.reduce((a, s) => a + dur(s), 0) || 1;
  const durByLabel: Record<string, number> = {};
  for (const s of shots) durByLabel[lbl(s)] = (durByLabel[lbl(s)] ?? 0) + dur(s);
  const pct: Record<string, number> = {};
  for (const k of Object.keys(durByLabel))
    pct[k] = Math.round(((durByLabel[k] ?? 0) / totalDur) * 1000) / 10;
  const avgQ = Math.round((shots.reduce((a, s) => a + qual(s), 0) / n) * 1000) / 1000;
  const lowQ = shots.filter((s) => qual(s) < 0.4).map((s) => Number(s.index));
  // Taxonomy 7-loại: cao-trào (action) vs filler.
  const CLIMAX = ['bắn nhau', 'nổ / cao trào', 'cận chiến', 'hành động / di chuyển'];
  const FILLER = ['diễn / tĩnh', 'giới thiệu vũ khí'];
  const fillerPct = FILLER.reduce((a, k) => a + (pct[k] ?? 0), 0);
  const climaxPct = CLIMAX.reduce((a, k) => a + (pct[k] ?? 0), 0);
  const warnings: string[] = [];
  if (fillerPct > 55)
    warnings.push(
      `Nhiều đoạn tĩnh/giới-thiệu (${fillerPct.toFixed(0)}% thời lượng) — thiếu cao trào, dễ lê thê.`
    );
  if (climaxPct < 25)
    warnings.push(`Cao trào ít (${climaxPct.toFixed(0)}%) — phim thiếu điểm nhấn hành động.`);
  if (lowQ.length)
    warnings.push(
      `${lowQ.length} đoạn chất lượng thấp (mờ/tối/rung): #${lowQ.slice(0, 8).join(', #')}.`
    );
  const opener = shots.slice(0, 3).map(lbl);
  if (!opener.some((l) => CLIMAX.includes(l)))
    warnings.push('Mở màn yếu — 3 đoạn đầu không có hành động/cao trào để hút người xem.');
  return {
    shotCount: n,
    totalDurationSec: Math.round(totalDur * 10) / 10,
    distributionPct: pct,
    avgQuality: avgQ,
    climaxPct: Math.round(climaxPct * 10) / 10,
    fillerPct: Math.round(fillerPct * 10) / 10,
    lowQualityShots: lowQ,
    warnings: warnings.length
      ? warnings
      : ['Nhịp và chất lượng ở mức ổn — không phát hiện vấn đề lớn.'],
  };
}

export class CompositeTools {
  constructor(private readonly deps: CompositeToolDeps) {}

  /** Dispatch entry point — accepts the same `method, params` shape as the
   *  primitive RPC dispatcher. Returns null when the method isn't a
   *  composite (caller falls back to the primitive dispatcher). */
  async maybeHandle(method: string, params: unknown): Promise<unknown | null> {
    switch (method) {
      case 'context.scanClips':
        return this.scanClips(params as { sequenceId?: string });
      case 'context.scoreQuality':
        return this.scoreQuality(params as { sequenceId?: string; clipId?: string });
      case 'context.detectBeats':
        return this.detectBeats(params as { audioPath: string });
      case 'context.detectSilences':
        return this.detectSilences(params as { audioPath: string });
      case 'context.planDeadAir':
        return this.planDeadAir(
          params as {
            clipPaths: string[];
            minSilenceSec?: number;
            keepPaddingSec?: number;
            thresholdDb?: number;
          }
        );
      case 'context.listEffects':
        return this.listEffects(params as { category?: string });
      case 'context.analyzeColor':
        return this.analyzeColor(params as { clipPath: string });
      case 'context.classifyScene':
        return this.classifyScene(params as { clipPath: string });
      case 'context.understandClip':
        return this.understandClip(params as { clipPath: string; frames?: number });
      case 'context.buildVideoMap':
        return this.buildVideoMap(
          params as { clipPaths: string[]; goal?: string; frames?: number }
        );
      case 'context.filterBad':
        return this.filterBad(
          params as { clipPaths: string[]; threshold?: number; frames?: number }
        );
      case 'context.clusterClips':
        return this.clusterClips(params as { clipPaths: string[]; maxDistance?: number });
      case 'context.qualityReport':
        return this.qualityReport(params as { clipPaths: string[]; threshold?: number });
      case 'context.buildEditPlan':
        return this.buildEditPlan(
          params as { clipPaths: string[]; goal: string; frames?: number } & LongformOptions
        );
      case 'context.suggestOrder':
        return this.suggestOrder(params as { clipPaths: string[]; goal?: string });
      case 'assemble.auto':
        return this.assembleAuto(
          params as {
            clipPaths: string[];
            outPath?: string;
            withDeadAir?: boolean;
            useNvenc?: boolean;
          }
        );
      case 'assemble.render':
        return this.assembleRender(
          params as {
            segments: { path: string; in_sec?: number; out_sec?: number }[];
            outPath?: string;
            width?: number;
            height?: number;
            fps?: number;
            useNvenc?: boolean;
          }
        );
      case 'assemble.fcpxml':
        return this.assembleFcpxml(
          params as {
            clipPaths: string[];
            withDeadAir?: boolean;
            fileName?: string;
          }
        );
      case 'timeline.assembleSequence':
        return this.assembleSequence(
          params as { clipPaths: string[]; order?: 'as-is' | 'filename' }
        );
      case 'module.list':
        return { modules: listModuleInfos() };
      case 'context.activeSequenceClips':
        return this.activeSequenceClips(params as { sequenceId?: string });
      case 'context.resolveFromFolders':
        return this.resolveFromFolders(params as { folders: string[]; sequenceId?: string });
      case 'context.resolveFromProject':
        return this.resolveFromProject(params as { sequenceId?: string });
      case 'fcpxml.export':
        return this.exportFcpxml(params as { timeline: FcpTimeline; fileName?: string });
      case 'safe.previewPlan':
        return this.previewPlan(
          params as {
            sequenceId?: string;
            editPlan?: EditPlan;
            clipPaths?: string[];
            goal?: string;
            frames?: number;
          } & LongformOptions
        );
      case 'safe.applyPlan':
        return this.applyPlan(
          params as {
            sequenceId?: string;
            editPlan?: EditPlan;
            clipPaths?: string[];
            goal?: string;
            frames?: number;
            dryRun?: boolean;
            approved?: boolean;
            reportOnly?: boolean;
          } & LongformOptions
        );
      case 'timeline.cutOnBeats':
        return this.cutOnBeats(params as { sequenceId: string; beats: number[]; clipId?: string });
      case 'color.applyLook':
        return this.applyLook(
          params as {
            sequenceId?: string;
            look?: string;
            intensity?: number;
            dryRun?: boolean;
            verify?: boolean;
          }
        );
      case 'color.applyLookByScene':
        return this.applyLookByScene(
          params as { sequenceId?: string; defaultPreset?: string; sampleCount?: number }
        );
      case 'recut.applyDedup':
        return this.recutApplyDedup(
          params as {
            sequenceId: string;
            options?: { rename?: boolean; trimTailSec?: number; trimHeadSec?: number };
          }
        );
      case 'recut.detectScenesSidecar':
        return this.recutDetectScenesSidecar(
          params as {
            videoPath: string;
            detector?: string;
            threshold?: number;
            minSceneLenSec?: number;
            thumbnails?: boolean;
            group?: boolean;
            groupThreshold?: number;
            semantic?: boolean;
          }
        );
      case 'recut.buildCutListFcpxml':
        return this.recutBuildCutListFcpxml(
          params as {
            videoPath: string;
            scenes?: { startSec: number; durationSec: number }[];
            detector?: string;
            fileName?: string;
          }
        );
      case 'recut.compareDetectors':
        return this.recutCompareDetectors(params as { videoPath: string });
      case 'recut.analyzeShots':
        return this.recutAnalyzeShots(
          params as {
            videoPath: string;
            segments?: { startSec: number; durationSec: number }[];
            sample?: number;
            useAudio?: boolean;
            useGemini?: boolean;
          }
        );
      case 'recut.splitInPlace':
        return this.recutSplitInPlace();
      case 'recut.reinsertV2':
        throw new Error('recut.reinsertV2 is internal-only; use the guarded sandbox route.');
      case 'sandbox.reinsertV2':
        return this.sandboxReinsertV2(params as ReinsertV2CopyRouteParams);
      case 'auto.selectionInfo':
        // Đọc selection hiện tại (Tab Tự động poll banner "đang chọn N clip" + target
        // track khi withTracks). Forward tới panel; chưa nối panel → rỗng (poll êm).
        return this.deps.rawPanelCall
          ? this.deps.rawPanelCall('auto.selectionInfo', params ?? {}, 15_000)
          : { count: 0, names: [] };
      case 'auto.linkProbe':
        return this.autoLinkProbe();
      case 'auto.seqGuard':
        return this.autoSeqGuard();
      case 'recut.applyTimelineColors':
        return this.recutApplyTimelineColors(
          (params as { labels?: { label: string }[]; opts?: Record<string, number> } | undefined)
            ?.labels ?? [],
          (params as { opts?: Record<string, number> } | undefined)?.opts
        );
      // ── Upscale (relay mỏng tới sidecar; component AutoTab điều phối vòng lặp) ──
      case 'auto.upscaleCaps':
        return sidecarPost('/upscale/caps', {});
      case 'auto.upscaleDiag':
        return sidecarPost('/upscale/diag', {});
      case 'auto.upscaleClip':
        // OP DÀI (nhiều phút trên GPU chậm) -> transport KHÔNG timeout, tránh "fetch failed".
        return sidecarPostLong('/upscale', params ?? {});
      case 'auto.upscaleCancel':
        return sidecarPost('/upscale/cancel', params ?? {});
      case 'auto.upscaleProgress':
        return sidecarPost('/upscale/progress', params ?? {});
      case 'auto.upscaleGatherLive':
        return this.deps.rawPanelCall
          ? this.deps.rawPanelCall('upscale.gather', params ?? {}, 30_000)
          : { segments: [], error: 'chưa nối panel' };
      case 'auto.upscaleApply':
        return this.deps.rawPanelCall
          ? this.deps.rawPanelCall('upscale.overwrite', params ?? {}, 60_000)
          : { ok: false, error: 'chưa nối panel' };
      default:
        return null;
    }
  }

  listMethods(): readonly string[] {
    return [
      'context.scanClips',
      'context.scoreQuality',
      'context.detectBeats',
      'context.detectSilences',
      'context.planDeadAir',
      'context.listEffects',
      'context.analyzeColor',
      'context.classifyScene',
      'context.understandClip',
      'context.buildVideoMap',
      'context.buildEditPlan',
      'context.suggestOrder',
      'assemble.auto',
      'assemble.render',
      'assemble.fcpxml',
      'timeline.assembleSequence',
      'context.filterBad',
      'context.clusterClips',
      'context.qualityReport',
      'context.activeSequenceClips',
      'context.resolveFromFolders',
      'context.resolveFromProject',
      'module.list',
      'fcpxml.export',
      'safe.previewPlan',
      'safe.applyPlan',
      'timeline.cutOnBeats',
      'color.applyLook',
      'color.applyLookByScene',
      'recut.applyDedup',
      'recut.detectScenesSidecar',
      'recut.buildCutListFcpxml',
      'recut.compareDetectors',
      'recut.splitInPlace',
      'sandbox.reinsertV2',
      'auto.selectionInfo',
      'auto.splitSelection',
      'auto.linkProbe',
      'auto.seqGuard',
      'recut.applyTimelineColors',
      'recut.analyzeShots',
      'auto.upscaleCaps',
      'auto.upscaleDiag',
      'auto.upscaleClip',
      'auto.upscaleCancel',
      'auto.upscaleProgress',
      'auto.upscaleGatherLive',
      'auto.upscaleApply',
    ];
  }

  /**
   * DEV-D only bridge for the first Reinsert V2 live proof. It accepts only an
   * explicitly identified active clone, revalidates the immutable plan, creates
   * a mandatory checkpoint, and then forwards to the panel-only UXP executor.
   * This route is intentionally absent from the read-only MCP surface.
   */
  async sandboxReinsertV2(params: ReinsertV2CopyRouteParams): Promise<Record<string, unknown>> {
    if (process.env.DIRECTORAI_RUNTIME_CHANNEL !== 'dev-d') {
      throw new Error('Reinsert V2 sandbox is available only on the dev-d runtime.');
    }
    if (params?.confirmToken !== REINSERT_V2_COPY_CONFIRM_TOKEN) {
      throw new Error('Reinsert V2 sandbox confirmation token is missing or invalid.');
    }
    if (params.copyOnly !== true || params.request?.copyOnly !== true) {
      throw new Error('Reinsert V2 sandbox is copy-only.');
    }
    if (!this.deps.rawPanelCall) {
      throw new Error('Reinsert V2 sandbox requires a connected UXP panel.');
    }
    if (!this.deps.checkpoints) {
      throw new Error('Reinsert V2 sandbox requires a checkpoint store.');
    }

    const sourceSequenceId = String(params.sourceSequenceId ?? '').trim();
    const cloneSequenceId = String(params.cloneSequenceId ?? '').trim();
    if (!sourceSequenceId || !cloneSequenceId || sourceSequenceId === cloneSequenceId) {
      throw new Error('Reinsert V2 sandbox requires distinct source and clone sequence IDs.');
    }
    const active = await this.deps.adapter.getActiveSequence();
    if (!active || active.id !== cloneSequenceId || params.request.context.sequenceId !== cloneSequenceId) {
      throw new Error('The exact approved clone is not the active sequence.');
    }
    const sequences = await this.deps.adapter.listSequences();
    if (!sequences.some((sequence) => sequence.id === sourceSequenceId)) {
      throw new Error('The protected source sequence no longer exists.');
    }
    if (!sequences.some((sequence) => sequence.id === cloneSequenceId)) {
      throw new Error('The approved clone sequence no longer exists.');
    }

    const project = await this.deps.adapter.getProject();
    const normalizePath = (value: string): string =>
      value.trim().replace(/^\\\\\?\\/, '').replace(/\\/g, '/').toLowerCase();
    if (
      !params.request.expectedProjectPath ||
      normalizePath(project.metadata.path) !== normalizePath(params.request.expectedProjectPath)
    ) {
      throw new Error('The active project path differs from the approved sandbox project.');
    }

    const assessment = assessReinsertPairedPlanV2(params.request.segments, params.request.context);
    if (!assessment.pass || assessment.planHash !== params.request.approvedPlanHash) {
      throw new Error(`Reinsert V2 server preflight failed: ${assessment.reasons.join(' ') || 'plan hash mismatch.'}`);
    }

    const targetVideo = new Set(params.request.segments.map((segment) => segment.videoTrack));
    const targetAudio = new Set(params.request.segments.map((segment) => segment.audioTrack));
    const videoCount = active.tracks
      .filter((track) => track.kind === 'video' && targetVideo.has(track.index))
      .reduce((count, track) => count + track.clips.length, 0);
    const audioCount = active.tracks
      .filter((track) => track.kind === 'audio' && targetAudio.has(track.index))
      .reduce((count, track) => count + track.clips.length, 0);
    if (
      videoCount !== params.request.expectedInitialTargetClipCounts.video ||
      audioCount !== params.request.expectedInitialTargetClipCounts.audio
    ) {
      throw new Error('Server target clip counts differ from the approved snapshot.');
    }
    if (
      active.tracks.some(
        (track) =>
          track.locked &&
          ((track.kind === 'video' && targetVideo.has(track.index)) ||
            (track.kind === 'audio' && targetAudio.has(track.index)))
      )
    ) {
      throw new Error('A target track is locked.');
    }
    const secondaryAudioClipCount = active.tracks
      .filter((track) => track.kind === 'audio' && track.index > 0)
      .reduce((count, track) => count + track.clips.length, 0);
    if (
      secondaryAudioClipCount !== params.request.context.secondaryAudioClipCount ||
      secondaryAudioClipCount > 0
    ) {
      throw new Error('Secondary audio is present or differs from the approved snapshot.');
    }

    const checkpoint = await this.deps.checkpoints.snapshot(
      this.deps.adapter,
      `reinsert-v2-copy-${cloneSequenceId}`
    );
    const result = await this.deps.rawPanelCall<Record<string, unknown>>(
      'recut.reinsertV2',
      params.request,
      240_000
    );
    return { ...(result ?? {}), checkpointId: checkpoint.id };
  }

  /**
   * RECUT IN-PLACE (composite) — cắt cảnh (Premiere SED) THẲNG trên sequence đang
   * mở, qua panel method `recut.splitInPlace`. PHẢI là composite (không chỉ
   * forward trực tiếp) để chạy được khi PANEL UI tự gọi: server KHÔNG forward
   * request panel→chính-panel (activePanel === requester) → phải dùng
   * `rawPanelCall` (= wsServer.panelCall) gọi lại panel. Checkpoint trước ghi
   * (hoàn tác thật = Ctrl+Z native).
   */
  async recutSplitInPlace(
    opts?: { requireSelection?: boolean; reselect?: boolean; scope?: 'selection' | 'track' }
  ): Promise<Record<string, unknown>> {
    if (!this.deps.rawPanelCall) {
      throw new Error('rawPanelCall không khả dụng (server chưa nối panel)');
    }
    let checkpointId: string | null = null;
    if (this.deps.checkpoints) {
      try {
        const snap = await this.deps.checkpoints.snapshot(this.deps.adapter, 'recut splitInPlace');
        checkpointId = (snap as { id?: string })?.id ?? null;
      } catch (e) {
        this.deps.logger.warn({ err: String(e) }, 'recutSplitInPlace: checkpoint lỗi (bỏ qua)');
      }
    }
    // SED clip dài chạy lâu (phân tích từng frame) → timeout rộng 10 phút.
    // opts (Tab Tự động): requireSelection = bắt buộc chọn clip; reselect = chọn
    // lại clip mới sau cắt. Không opts (Recut) → {} → hành vi cũ giữ nguyên.
    const res = await this.deps.rawPanelCall<Record<string, unknown>>(
      'recut.splitInPlace',
      opts ?? {},
      600_000
    );
    return { ...(res ?? {}), checkpointId };
  }

  /**
   * TAB TỰ ĐỘNG — CẮT CẢNH trên clip ĐANG CHỌN (SED tại chỗ). Bắt buộc có selection
   * (không fallback cắt cả sequence — đó là việc của Recut), chọn lại clip mới sau
   * khi cắt để làm tiếp. Premiere UXP không có "dao cắt tại thời điểm T" nên KHÔNG
   * chỉnh được độ nhạy (SED là hộp đen) — hợp hard-cut montage. Checkpoint + Ctrl+Z.
   */
  async autoSplitSelection(
    params?: { scope?: 'selection' | 'track' },
    ctx?: {
      signal?: AbortSignal;
      onProgress?: (done: number, total: number, label?: string) => void;
    }
  ): Promise<Record<string, unknown>> {
    const scope = params?.scope === 'track' ? 'track' : 'selection';
    ctx?.onProgress?.(
      0,
      0,
      scope === 'track'
        ? 'Cắt cả track chứa clip đang chọn (Premiere SED)…'
        : 'Cắt cảnh trên clip đang chọn (Premiere SED)…'
    );
    return this.recutSplitInPlace({ requireSelection: true, reselect: true, scope });
  }

  /**
   * ĐỔ MÀU + GIỮ TÊN cảnh lên timeline (composite). Panel `recut.applyTimelineColors`
   * làm per-clip: set in/out+màu (cast) → overwrite video-only → rename. Checkpoint
   * trước (Ctrl+Z native vẫn dùng được).
   *
   * CHỐNG CRASH TÍCH LŨY: chạy 1 mạch ~170 clip từng làm Premiere sập (UXP ngốn bộ nhớ
   * dồn). Nên server gọi panel theo CỬA SỔ `WINDOW` clip/lần — mỗi call panel TRẢ VỀ →
   * giải phóng object UXP → cửa sổ sau bắt đầu sạch. Tự gộp báo cáo + dừng-an-toàn nếu
   * 1 cửa sổ lỗi (trả lastIndex để resume). Nếu caller TỰ chỉ định startIndex/endIndex
   * (resume tay/harness) → gọi thẳng 1 lần, không tự chia.
   */
  async recutApplyTimelineColors(
    labels: { label: string }[],
    opts?: Record<string, number>,
    ctx?: {
      signal?: AbortSignal;
      onProgress?: (done: number, total: number, label?: string) => void;
    }
  ): Promise<Record<string, unknown>> {
    if (!this.deps.rawPanelCall) {
      throw new Error('rawPanelCall không khả dụng (server chưa nối panel)');
    }
    let checkpointId: string | null = null;
    if (this.deps.checkpoints) {
      try {
        const snap = await this.deps.checkpoints.snapshot(this.deps.adapter, 'recut applyTimelineColors');
        checkpointId = (snap as { id?: string })?.id ?? null;
      } catch (e) {
        this.deps.logger.warn({ err: String(e) }, 'recutApplyTimelineColors: checkpoint lỗi (bỏ qua)');
      }
    }
    const pacing = { delayMs: 50, batchSize: 12, batchPauseMs: 250 };
    // Caller tự chỉ định cửa sổ (resume tay) → gọi thẳng, không tự chia.
    if (opts && (opts.startIndex != null || opts.endIndex != null)) {
      const res = await this.deps.rawPanelCall<Record<string, unknown>>(
        'recut.applyTimelineColors',
        { labels, opts: { ...pacing, ...opts } },
        600_000
      );
      return { ...(res ?? {}), checkpointId };
    }
    // FULL RUN: tự chia cửa sổ WINDOW clip/lần.
    const WINDOW = 40;
    const n = labels.length;
    let colored = 0;
    let named = 0;
    let maxDriftSec = 0;
    let total = n;
    let lastIndex = -1;
    const errors: string[] = [];
    const allDiag: string[] = []; // JOB-LOG gộp từ mọi cửa sổ (để soi chính xác lỗi ở đâu)
    ctx?.onProgress?.(0, n, `Đổ màu 0/${n} clip…`);
    for (let w = 0; w < n; w += WINDOW) {
      if (ctx?.signal?.aborted) break;
      const end = Math.min(n, w + WINDOW);
      try {
        const r = await this.deps.rawPanelCall<{
          total: number;
          colored: number;
          named: number;
          maxDriftSec: number;
          errors: string[];
          lastIndex: number;
          diag?: string[];
        }>('recut.applyTimelineColors', { labels, opts: { ...pacing, startIndex: w, endIndex: end } }, 600_000);
        if (r?.diag?.length) allDiag.push(...r.diag);
        colored += r?.colored ?? 0;
        named += r?.named ?? 0;
        total = r?.total ?? total;
        maxDriftSec = Math.max(maxDriftSec, r?.maxDriftSec ?? 0);
        lastIndex = r?.lastIndex ?? lastIndex;
        if (r?.errors?.length) errors.push(...r.errors);
        // GUARD: panel cũ (chưa reload) BỎ QUA endIndex → xử lý vượt cửa sổ. Phát hiện
        // (lastIndex ≥ end mà còn clip phía sau) → dừng ngay, tránh re-color chồng/crash.
        if (end < n && (r?.lastIndex ?? -1) >= end) {
          errors.push('panel chưa nạp code windowed (bỏ qua endIndex) — hãy RELOAD panel rồi chạy lại');
          this.deps.logger.error({ lastIndex, end }, 'recutApplyTimelineColors: panel chưa reload — dừng');
          break;
        }
        ctx?.onProgress?.(lastIndex + 1, n, `Đổ màu ${lastIndex + 1}/${n} clip…`);
        this.deps.logger.info(
          { window: `${w}-${end}`, colored, named, lastIndex },
          'recutApplyTimelineColors: cửa sổ xong'
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        errors.push(`cửa sổ ${w}-${end}: ${msg.slice(0, 100)}`);
        this.deps.logger.error({ window: `${w}-${end}`, err: msg }, 'recutApplyTimelineColors: cửa sổ LỖI — dừng an toàn');
        break; // panel/Premiere có thể đã chết → dừng, trả lastIndex để resume
      }
    }
    if (allDiag.length) this.deps.logger.info({ diag: allDiag }, 'recutApplyTimelineColors: JOB-LOG');
    // FAIL-LOUD: nếu có clip cần xử lý (total>0) mà KHÔNG áp được gì (màu 0 + tên 0)
    // → THROW để caller (pipeline `run` + nút standalone) báo THẤT BẠI, không còn
    // "✓ Hoàn tất" giả khi ghi timeline hỏng (track khóa / panel chưa reload / read-only).
    if (total > 0 && colored === 0 && named === 0) {
      const reason = errors[0] ?? 'ghi KHÔNG land lên timeline (không rõ nguyên nhân)';
      const err = new Error(
        `Đổ màu + ghi tên KHÔNG áp được clip nào (0/${total}). Nguyên nhân: ${reason}. Xem JOB-LOG.`
      ) as Error & { diag?: string[]; partial?: Record<string, unknown> };
      err.diag = allDiag;
      err.partial = { total, colored, named, maxDriftSec, errors, lastIndex, checkpointId };
      throw err;
    }
    return { total, colored, named, maxDriftSec, errors, lastIndex, checkpointId, diag: allDiag };
  }

  /**
   * RECUT R2 — Tái dựng chống-trùng cơ bản (Lane A, op ĐÃ verify live).
   * Target theo clipId DUY NHẤT (né nhập nhằng path cùng-source); lặp theo
   * THỨ TỰ start (ổn định vì rename không đổi start, tỉa-đuôi không đổi start).
   * Checkpoint trước khi ghi. KHÔNG làm reorder (cần xử lý same-source ở executor).
   */
  private async recutApplyDedup(params: {
    sequenceId: string;
    options?: { rename?: boolean; trimTailSec?: number; trimHeadSec?: number };
  }): Promise<{
    applied: number;
    sceneCount: number;
    checkpointId: string | null;
    steps: { clipId: string; op: string; ok: boolean; error?: string }[];
  }> {
    const seqId = params.sequenceId;
    const opt = params.options ?? { rename: true };
    const byStart = (a: Clip, b: Clip): number =>
      (a.timelineRange?.start ?? 0) - (b.timelineRange?.start ?? 0);
    const videoClips = async (): Promise<Clip[]> =>
      (await this.deps.adapter.listClips(seqId)).filter((c) => c.kind === 'video').sort(byStart);

    const clips0 = await videoClips();
    const N = clips0.length;
    const steps: { clipId: string; op: string; ok: boolean; error?: string }[] = [];

    // Checkpoint trước ghi (hoàn tác = Ctrl-Z; checkpoint = mốc tham chiếu).
    let checkpointId: string | null = null;
    if (this.deps.checkpoints) {
      try {
        const snap = await this.deps.checkpoints.snapshot(
          this.deps.adapter,
          `recut dedup ${seqId}`
        );
        checkpointId = (snap as { id?: string })?.id ?? null;
      } catch (e) {
        this.deps.logger.warn({ err: String(e) }, 'recut: checkpoint snapshot lỗi (bỏ qua)');
      }
    }

    let applied = 0;
    // PASS 1 — rename "Cảnh N" (ổn định, không đổi start)
    if (opt.rename !== false) {
      for (let i = 0; i < N; i++) {
        const fresh = await videoClips();
        const t = fresh[i];
        if (!t) continue;
        const name = `Cảnh ${i + 1}`;
        if (t.name === name) continue;
        try {
          await this.deps.adapter.renameClip(t.id, name);
          steps.push({ clipId: t.id, op: `rename→${name}`, ok: true });
          applied++;
        } catch (e) {
          steps.push({
            clipId: t.id,
            op: 'rename',
            ok: false,
            error: e instanceof Error ? e.message : String(e),
          });
        }
      }
    }
    // PASS 2 — tỉa đuôi mỗi cảnh (giảm out, KHÔNG đổi start → id/order ổn định)
    if (opt.trimTailSec && opt.trimTailSec > 0) {
      for (let i = 0; i < N; i++) {
        const fresh = await videoClips();
        const t = fresh[i];
        if (!t) continue;
        const inS = t.sourceRange?.start ?? 0;
        const outS = t.sourceRange?.end ?? 0;
        const newOut = Math.max(inS + 0.5, outS - opt.trimTailSec);
        if (newOut >= outS - 1e-3) continue; // quá ngắn → bỏ
        try {
          await this.deps.adapter.setClipInOut(t.id, inS as Seconds, newOut as Seconds);
          steps.push({
            clipId: t.id,
            op: `trimTail ${outS.toFixed(2)}→${newOut.toFixed(2)}`,
            ok: true,
          });
          applied++;
        } catch (e) {
          steps.push({
            clipId: t.id,
            op: 'trimTail',
            ok: false,
            error: e instanceof Error ? e.message : String(e),
          });
        }
      }
    }
    this.deps.logger.info({ seqId, N, applied }, 'recut.applyDedup xong');
    return { applied, sceneCount: N, checkpointId, steps };
  }

  /**
   * RECUT — PHÂN TÍCH CẢNH QUAY: phân loại từng đoạn vào {kịch tính/võ thuật/
   * bắn nhau/hài/diễn cơ bản} bằng AI LOCAL (CLIP đa-frame + PANNs audio + motion
   * + quality, 0 token API) + đánh giá tổng quan video. Gọi sidecar /shots/analyze.
   */
  private async recutAnalyzeShots(params: {
    videoPath: string;
    segments?: { startSec: number; durationSec: number }[];
    sample?: number;
    useAudio?: boolean;
    useGemini?: boolean;
    geminiMode?: string;
  }): Promise<unknown> {
    return sidecarPost('/shots/analyze', {
      video_path: params.videoPath,
      segments: params.segments ?? [],
      sample: params.sample ?? 4,
      use_audio: params.useAudio !== false,
      use_gemini: params.useGemini === true,
      gemini_mode: params.geminiMode ?? '',
    });
  }

  /**
   * RECUT — PHÂN TÍCH CẢNH QUAY THẲNG TRÊN TIMELINE: đọc các đoạn ĐÃ CẮT (panel
   * `recut.timelineSegments`: nguồn + in/out + vị trí timeline) → gom theo source
   * → sidecar /shots/analyze từng source → ghép theo THỨ TỰ TIMELINE + đánh giá
   * tổng. Đúng luồng "cắt → phân tích ngay", không cần chọn video/phân-mảnh lại.
   */
  async recutAnalyzeTimeline(
    params: { useAudio?: boolean; useGemini?: boolean; geminiMode?: string },
    ctx?: {
      signal?: AbortSignal;
      onProgress?: (done: number, total: number, label?: string) => void;
    }
  ): Promise<unknown> {
    if (!this.deps.rawPanelCall) {
      throw new Error('rawPanelCall không khả dụng (server chưa nối panel)');
    }
    const ts = await this.deps.rawPanelCall<{
      segments?: {
        name: string;
        sourcePath: string;
        inSec: number;
        durationSec: number;
        timelineStart: number;
      }[];
      sequenceName?: string;
      error?: string;
    }>('recut.timelineSegments', {}, 60_000);
    if (ts?.error) throw new Error(ts.error);
    const rawCount = (ts?.segments ?? []).length;
    const segments = (ts?.segments ?? []).filter((s) => s.sourcePath && s.durationSec > 0);
    if (segments.length === 0) {
      // PHÂN BIỆT 2 ca: (a) timeline TRỐNG (chưa cắt); (b) CÓ clip nhưng KHÔNG có
      // đường dẫn file media (sequence LỒNG / media OFFLINE) → analyze cần video
      // GỐC nên KHÔNG làm được → THROW báo rõ + cách sửa (thay vì im lặng 0 nhãn
      // → bước Đổ-màu dừng "không có nhãn" → người dùng tưởng "dừng sau bước 1").
      if (rawCount > 0) {
        throw new Error(
          `${rawCount} clip trên timeline nhưng KHÔNG có đường dẫn file media (sequence LỒNG hoặc media OFFLINE). ` +
            `Phân tích cảnh cần VIDEO GỐC: hãy đặt thẳng file video lên V1 (đừng kéo một sequence vào — đó là "nested sequence"), ` +
            `hoặc relink media offline trong Premiere, rồi chạy lại.`
        );
      }
      return {
        sequenceName: ts?.sequenceName ?? null,
        shots: [],
        assessment: {
          shotCount: 0,
          warnings: ['Không có đoạn video nào trên timeline. Hãy "Cắt cảnh trên sequence" trước.'],
        },
      };
    }
    // Gom theo source path (thường 1 nguồn = clip vừa SED).
    const bySource = new Map<string, typeof segments>();
    for (const s of segments) {
      const arr = bySource.get(s.sourcePath) ?? [];
      arr.push(s);
      bySource.set(s.sourcePath, arr);
    }
    // CHUNK: chia đoạn theo lô (mỗi request sidecar ngắn — tránh undici timeout
    // ~300s; + lô NHỎ (10) → thanh tiến độ cập nhật dày hơn (~19 bước, nhìn "sống").
    const CHUNK = 10;
    const total = segments.length;
    let done = 0;
    ctx?.onProgress?.(0, total, `Bắt đầu phân tích ${total} đoạn…`);
    const allShots: Record<string, unknown>[] = [];
    for (const [src, segs] of bySource) {
      for (let c = 0; c < segs.length; c += CHUNK) {
        if (ctx?.signal?.aborted) break;
        const batch = segs.slice(c, c + CHUNK);
        const r = await sidecarPost<{ shots?: Record<string, unknown>[] }>('/shots/analyze', {
          video_path: src,
          segments: batch.map((s) => ({ startSec: s.inSec, durationSec: s.durationSec })),
          sample: 4,
          use_audio: params.useAudio !== false,
          use_gemini: params.useGemini === true,
          gemini_mode: params.geminiMode ?? '',
        });
        (r.shots ?? []).forEach((sh, i) => {
          allShots.push({
            ...sh,
            timelineStart: batch[i]?.timelineStart ?? 0,
            sourceName: batch[i]?.name ?? '',
          });
        });
        done += batch.length;
        ctx?.onProgress?.(done, total, `Phân tích ${done}/${total} đoạn (Gemini)…`);
      }
    }
    allShots.sort((a, b) => Number(a.timelineStart ?? 0) - Number(b.timelineStart ?? 0));
    allShots.forEach((s, i) => (s.index = i));
    return {
      sequenceName: ts?.sequenceName ?? null,
      shots: allShots,
      assessment: assessShots(allShots),
    };
  }

  /**
   * RECUT — phân mảnh cảnh QUA SIDECAR (PySceneDetect, không cần Premiere).
   * Khác `recut.detectScenes` (Premiere SED, độ-nhạy mặc định, không chỉnh được):
   * đường này CHỌN được detector + ngưỡng + min-len, và kèm thumbnail xem-trước
   * để DUYỆT điểm cắt. detector 'adaptive' bền với chuyển động mạnh (Nerf action);
   * 'content' = ngưỡng cố định kiểu cũ. Ngưỡng được map đúng theo detector.
   */
  private async recutDetectScenesSidecar(params: {
    videoPath: string;
    detector?: string;
    threshold?: number;
    minSceneLenSec?: number;
    thumbnails?: boolean;
    group?: boolean;
    groupThreshold?: number;
    semantic?: boolean;
  }): Promise<{
    detector: string;
    fps: number;
    sceneCount: number;
    scenes: {
      index: number;
      startSec: number;
      endSec: number;
      durationSec: number;
      thumb?: string | null;
    }[];
    groups: {
      index: number;
      startSec: number;
      endSec: number;
      durationSec: number;
      shotIndices: number[];
      shotCount: number;
      label?: string | null;
    }[];
  }> {
    const det = (params.detector ?? 'adaptive').toLowerCase();
    const body: Record<string, unknown> = {
      media_path: params.videoPath,
      detector: det,
      min_scene_len_sec: params.minSceneLenSec ?? null,
      thumbnails: params.thumbnails ?? true,
      group: params.group ?? false,
      group_threshold: params.groupThreshold ?? null,
      // A3 — nhãn ngữ-nghĩa chỉ có ý nghĩa khi đã gom nhóm.
      semantic: (params.semantic ?? false) && (params.group ?? false),
    };
    // Ngưỡng có ý nghĩa KHÁC nhau giữa 2 detector (content≈27 vs adaptive≈3).
    if (params.threshold != null) {
      if (det === 'adaptive') body.adaptive_threshold = params.threshold;
      else body.threshold = params.threshold;
    }
    const r = await sidecarPost<{
      detector: string;
      fps: number;
      scenes: { index: number; start: number; end: number; duration: number; thumb?: string }[];
      groups?: {
        index: number;
        start: number;
        end: number;
        duration: number;
        shot_indices: number[];
        shot_count: number;
        label?: string | null;
      }[];
    }>('/scenes', body);
    return {
      detector: r.detector,
      fps: r.fps,
      sceneCount: r.scenes.length,
      scenes: r.scenes.map((s) => ({
        index: s.index,
        startSec: s.start,
        endSec: s.end,
        durationSec: s.duration,
        thumb: s.thumb ?? null,
      })),
      groups: (r.groups ?? []).map((g) => ({
        index: g.index,
        startSec: g.start,
        endSec: g.end,
        durationSec: g.duration,
        shotIndices: g.shot_indices,
        shotCount: g.shot_count,
        label: g.label ?? null,
      })),
    };
  }

  /**
   * RECUT R4 — Cut-list adaptive → SEQUENCE EDITABLE qua FCPXML. UXP PPro26
   * KHÔNG có razor để cắt clip ở timecode tuỳ ý, nên đi đường FCPXML: 1 nguồn
   * tách thành N sub-đoạn editable đúng điểm cắt → người dùng Import vào Premiere
   * (File ▸ Import) ra sequence sửa được (kéo/xoá/đảo cảnh). Hợp nhất "xem-trước
   * tinh-chỉnh-được" với "timeline editable". scenes truyền vào, hoặc tự dò
   * (adaptive) nếu rỗng.
   */
  private async recutBuildCutListFcpxml(params: {
    videoPath: string;
    scenes?: { startSec: number; durationSec: number }[];
    detector?: string;
    fileName?: string;
  }): Promise<{ path: string; bytes: number; clips: number; fps: number }> {
    if (!params.videoPath) throw new Error('thiếu videoPath');
    const probe = await sidecarPost<{
      width: number;
      height: number;
      fps: number;
      duration: number;
      has_audio: boolean;
    }>('/probe', { media_path: params.videoPath });

    let scenes = params.scenes;
    if (!scenes || scenes.length === 0) {
      const det = await this.recutDetectScenesSidecar({
        videoPath: params.videoPath,
        detector: params.detector ?? 'adaptive',
        thumbnails: false,
      });
      scenes = det.scenes.map((s) => ({ startSec: s.startSec, durationSec: s.durationSec }));
    }
    if (!scenes.length) throw new Error('không phát hiện cảnh nào để dựng cut-list');

    const base = path.basename(params.videoPath).replace(/\.[^.]+$/, '');
    const tl = scenesToRecutTimeline(
      params.videoPath,
      scenes,
      {
        width: probe.width,
        height: probe.height,
        fps: probe.fps,
        duration: probe.duration,
        hasAudio: probe.has_audio,
      },
      `Recut — ${base}`
    );
    const res = await this.exportFcpxml({
      timeline: tl,
      fileName: params.fileName ?? `recut-${base}`,
    });
    return { ...res, fps: tl.fps };
  }

  /**
   * RECUT A4 — Hiệu chỉnh: chạy nhiều detector/ngưỡng trên CÙNG 1 video → bảng
   * #cảnh + thời lượng (min/median/max) để người dùng chọn cấu hình cắt sát nhất.
   */
  private async recutCompareDetectors(params: { videoPath: string }): Promise<{
    videoPath: string;
    rows: {
      label: string;
      detector: string;
      threshold: number;
      sceneCount: number;
      minDur: number;
      medianDur: number;
      maxDur: number;
    }[];
  }> {
    if (!params.videoPath) throw new Error('thiếu videoPath');
    const configs: { label: string; detector: 'content' | 'adaptive'; threshold: number }[] = [
      { label: 'content·27', detector: 'content', threshold: 27 },
      { label: 'content·15', detector: 'content', threshold: 15 },
      { label: 'adaptive·3', detector: 'adaptive', threshold: 3 },
      { label: 'adaptive·1.5', detector: 'adaptive', threshold: 1.5 },
    ];
    const rows = [];
    for (const c of configs) {
      const body: Record<string, unknown> = {
        media_path: params.videoPath,
        detector: c.detector,
        min_scene_len_sec: 1.0,
        thumbnails: false,
      };
      if (c.detector === 'adaptive') body.adaptive_threshold = c.threshold;
      else body.threshold = c.threshold;
      const r = await sidecarPost<{ scenes: { duration: number }[] }>('/scenes', body);
      const durs = (r.scenes ?? []).map((s) => s.duration).sort((a, b) => a - b);
      const n = durs.length;
      rows.push({
        label: c.label,
        detector: c.detector,
        threshold: c.threshold,
        sceneCount: n,
        minDur: n ? Number(durs[0]!.toFixed(2)) : 0,
        medianDur: n ? Number(durs[Math.floor(n / 2)]!.toFixed(2)) : 0,
        maxDur: n ? Number(durs[n - 1]!.toFixed(2)) : 0,
      });
    }
    return { videoPath: params.videoPath, rows };
  }

  /**
   * TÁCH 3 DÒNG TIẾNG → A2/A3/A4 (composite). Lấy source từ timeline → sidecar
   * htdemucs 4-stem map {voice/sfx/music} → panel import + đặt:
   *   A2(idx1)=voice · A3(idx2)=tiếng động(drums) · A4(idx3)=nhạc nền(other+bass) · mute A1.
   * Checkpoint trước. ctx.onProgress (indeterminate + label) cho HUD.
   */
  async recutSeparateAudioTracks(ctx?: {
    signal?: AbortSignal;
    onProgress?: (done: number, total: number, label?: string) => void;
  }): Promise<Record<string, unknown>> {
    if (!this.deps.rawPanelCall) {
      throw new Error('rawPanelCall không khả dụng (server chưa nối panel)');
    }
    // 1) nguồn = source path phổ biến nhất trên timeline
    const ts = await this.deps.rawPanelCall<{
      segments?: { sourcePath: string }[];
      error?: string;
    }>('recut.timelineSegments', {}, 60_000);
    if (ts?.error) throw new Error(ts.error);
    const segs = (ts?.segments ?? []).filter((s) => s.sourcePath);
    if (!segs.length) throw new Error('Timeline trống — hãy "Cắt cảnh trên sequence" trước.');
    const counts = new Map<string, number>();
    for (const s of segs) counts.set(s.sourcePath, (counts.get(s.sourcePath) ?? 0) + 1);
    const source = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    // checkpoint
    let checkpointId: string | null = null;
    if (this.deps.checkpoints) {
      try {
        const snap = await this.deps.checkpoints.snapshot(this.deps.adapter, 'recut separateAudioTracks');
        checkpointId = (snap as { id?: string })?.id ?? null;
      } catch (e) {
        this.deps.logger.warn({ err: String(e) }, 'separateAudioTracks: checkpoint lỗi (bỏ qua)');
      }
    }
    // 2) tách (Demucs — vài phút). HUD indeterminate + label.
    ctx?.onProgress?.(0, 0, 'Tách audio bằng Demucs (1-2 phút)…');
    const sep = await sidecarPost<{ voice: string; sfx: string; music: string; device?: string }>(
      '/audio/separate_tracks',
      { media_path: source }
    );
    if (ctx?.signal?.aborted) return { aborted: true, source, checkpointId };
    // 3) đặt 3 stem lên A2/A3/A4 + mute A1
    ctx?.onProgress?.(0, 0, 'Đặt 3 dòng tiếng lên A2/A3/A4 + mute A1…');
    const place = await this.deps.rawPanelCall<Record<string, unknown>>(
      'recut.placeAudioStems',
      {
        stems: [
          { path: sep.voice, track: 1 }, // A2 voice
          { path: sep.sfx, track: 2 }, // A3 tiếng động
          { path: sep.music, track: 3 }, // A4 nhạc nền
        ],
        muteTrack0: true,
      },
      120_000
    );
    return { source, stems: sep, place, checkpointId };
  }

  /**
   * CHỐNG TRÙNG MẠNH (trên timeline) — color jitter PER-CLIP. Mỗi clip một dịch
   * màu NHỎ KHÁC NHAU (temperature/saturation/contrast/exposure) qua Lumetri thật
   * (setColorParams — đã proven feature "Sửa màu"). 188 clip = 188 fingerprint lệch
   * → phá Content-ID theo-đoạn mạnh hơn 1 biến-đổi toàn-cục. Kết hợp tách nhạc
   * (Demucs) = đòn audio-first. Trị deterministic theo index (varied), biên độ * `intensity`.
   * Checkpoint trước. ctx.onProgress per-clip (HUD). KHÔNG đụng A/V khác, chỉ ghi Lumetri.
   */
  async recutAntiDupTimeline(
    params: { color?: boolean; colorIntensity?: number; zoom?: boolean; zoomPct?: number },
    ctx?: {
      signal?: AbortSignal;
      onProgress?: (done: number, total: number, label?: string) => void;
    }
  ): Promise<{
    colored: number;
    zoomed: number;
    total: number;
    colorIntensity: number;
    zoomPct: number;
    checkpointId: string | null;
    errors: string[];
  }> {
    const doColor = params.color !== false; // mặc định bật
    const doZoom = params.zoom === true;
    const amp = Math.max(0.2, Math.min(3, params.colorIntensity ?? 1));
    const zoomPct = Math.max(1, Math.min(12, params.zoomPct ?? 5));
    const seqId = (await this.deps.adapter.getActiveSequence())?.id;
    if (!seqId) throw new Error('Không có sequence đang mở.');
    const clips = (await this.deps.adapter.listClips(seqId))
      .filter((c) => c.kind === 'video')
      .sort((a, b) => (a.timelineRange?.start ?? 0) - (b.timelineRange?.start ?? 0));
    const total = clips.length;
    if (!total) throw new Error('Timeline trống — hãy "Cắt cảnh trên sequence" trước.');
    let checkpointId: string | null = null;
    if (this.deps.checkpoints) {
      try {
        const snap = await this.deps.checkpoints.snapshot(this.deps.adapter, 'recut antiDup');
        checkpointId = (snap as { id?: string })?.id ?? null;
      } catch (e) {
        this.deps.logger.warn({ err: String(e) }, 'antiDup: checkpoint lỗi (bỏ qua)');
      }
    }
    const errors: string[] = [];
    let colored = 0;
    let zoomed = 0;
    // PHA 1 — LỆCH MÀU per-clip (Lumetri qua adapter, proven). Mỗi clip một dịch khác.
    if (doColor) {
      ctx?.onProgress?.(0, total, `Lệch màu 0/${total}…`);
      for (let i = 0; i < total; i++) {
        if (ctx?.signal?.aborted) break;
        const clip = clips[i]!;
        const temperature = (((i * 53) % 21) - 10) * amp; // ±10
        const saturation = 100 + (((i * 31) % 13) - 6) * amp; // ~94..106
        const contrast = (((i * 17) % 11) - 5) * amp; // ±5
        const exposure = ((((i * 7) % 9) - 4) / 80) * amp; // ~±0.05
        try {
          await this.deps.adapter.setColorParams({ clipId: clip.id, temperature, saturation, contrast, exposure });
          colored++;
        } catch (e) {
          if (errors.length < 8) errors.push(`màu#${i}: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`);
        }
        ctx?.onProgress?.(i + 1, total, `Lệch màu ${i + 1}/${total}…`);
      }
    }
    // PHA 2 — CROP-ZOOM per-clip (Motion.Scale qua panel, verified). 1 call windowed-nội-bộ.
    if (doZoom && !ctx?.signal?.aborted && this.deps.rawPanelCall) {
      ctx?.onProgress?.(total, total, `Crop-zoom ${total} clip…`);
      try {
        const zr = await this.deps.rawPanelCall<{ zoomed?: number; errors?: string[] }>(
          'recut.applyZoomJitter',
          { zoom: true, zoomPct, flip: false },
          600_000
        );
        zoomed = zr?.zoomed ?? 0;
        if (zr?.errors?.length) errors.push(...zr.errors.slice(0, 4));
      } catch (e) {
        errors.push(`zoom: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`);
      }
    }
    this.deps.logger.info({ seqId, total, colored, zoomed, amp, zoomPct }, 'recut.antiDupTimeline xong');
    return { colored, zoomed, total, colorIntensity: amp, zoomPct, checkpointId, errors };
  }

  /**
   * 🚀 PIPELINE 1-NÚT — chạy LẦN LƯỢT các hạng mục theo THỨ TỰ CỨNG (chống hỏng
   * logic): 1.Cắt → 2.Phân tích → 3.Đổ màu+nhãn → 4.Tách 3 dòng → 5.Chống trùng.
   * Bỏ qua bước không tích. ĐỔ-MÀU (overwrite clip) PHẢI trước CHỐNG-TRÙNG (thêm
   * Lumetri/Motion) kẻo bị xoá. Lỗi 1 bước → DỪNG + báo (không chạy tiếp). Mỗi bước
   * emit HUD "Bước X/5 · …". Checkpoint 1 lần đầu. Tái dùng 100% composite đã proven.
   */
  async recutRunPipeline(
    params: {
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
    ctx?: {
      signal?: AbortSignal;
      onProgress?: (done: number, total: number, label?: string) => void;
    }
  ): Promise<{
    steps: { step: string; ok: boolean; detail?: string }[];
    stoppedAt: string | null;
    checkpointId: string | null;
    // P1 — RESUME: nhãn đã phân tích (để panel "Tiếp tục" KHÔNG phân tích lại).
    // Panel tự suy ra bước còn lại từ (cờ đã gửi) + (steps[].ok).
    labels?: { label: string }[];
    colorDiag?: string[]; // JOB-LOG bước đổ màu (soi nhãn/overwrite/rename land ở đâu)
  }> {
    const steps: { step: string; ok: boolean; detail?: string }[] = [];
    let stoppedAt: string | null = null;
    let colorDiag: string[] = [];
    // labels khai báo SỚM để mọi nhánh return đính kèm (phục vụ resume).
    let labels: { label: string }[] = params.labels ?? [];

    // TIỀN-KIỂM sidecar (fail-fast): các bước Phân tích / Tách 3 dòng tiếng cần
    // sidecar :8000. Nếu nó CHƯA chạy → DỪNG NGAY trước khi đụng timeline (tránh
    // "cắt cảnh xong rồi kẹt"). color cần nhãn → cũng cần analyze nếu chưa có nhãn.
    const needsSidecar =
      !!params.analyze || !!params.audio || (!!params.color && labels.length === 0);
    if (needsSidecar && !(await sidecarReachable())) {
      return {
        steps: [
          {
            step: 'Tiền kiểm sidecar',
            ok: false,
            detail:
              'Sidecar AI (:8000) chưa chạy/không phản hồi (fetch failed). Chưa đụng vào timeline.',
          },
        ],
        stoppedAt: 'Tiền kiểm sidecar',
        checkpointId: null,
        labels,
      };
    }

    // checkpoint 1 lần ở đầu (mọi composite con tự checkpoint nữa nhưng mốc đầu = an toàn nhất)
    let checkpointId: string | null = null;
    if (this.deps.checkpoints) {
      try {
        const snap = await this.deps.checkpoints.snapshot(this.deps.adapter, 'recut runPipeline');
        checkpointId = (snap as { id?: string })?.id ?? null;
      } catch (e) {
        this.deps.logger.warn({ err: String(e) }, 'runPipeline: checkpoint lỗi (bỏ qua)');
      }
    }
    // ctx con: prefix nhãn "Bước X/5 · <tên>" để HUD rõ đang ở bước nào.
    const stepCtx = (n: number, name: string) => ({
      signal: ctx?.signal,
      onProgress: (done: number, total: number, l?: string) =>
        ctx?.onProgress?.(done, total, `Bước ${n}/5 · ${name}${l ? ' · ' + l : ''}`),
    });
    // NHỊP NGHỈ giữa các bước. Chạy TỪNG nút riêng thì OK (có khoảng nghỉ người-dùng
    // click → Premiere/UXP kịp settle). "Chạy tất cả" dội liền mạch → tầng UXP native
    // không kịp hồi → Premiere VĂNG (hay gặp ở ranh giới Cắt→Phân tích). Chèn settle
    // sau MỖI bước để mô phỏng đúng nhịp đó.
    const SETTLE_MS = 2500;
    const settle = (): Promise<void> => new Promise((r) => setTimeout(r, SETTLE_MS));
    const run = async (n: number, name: string, fn: () => Promise<unknown>): Promise<boolean> => {
      if (ctx?.signal?.aborted) {
        stoppedAt = name + ' (hủy)';
        return false;
      }
      ctx?.onProgress?.(0, 0, `Bước ${n}/5 · ${name}…`);
      try {
        const r = await fn();
        steps.push({ step: name, ok: true, detail: JSON.stringify(r).slice(0, 120) });
        ctx?.onProgress?.(0, 0, `Nghỉ ${SETTLE_MS / 1000}s cho Premiere ổn định…`);
        await settle();
        return true;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        steps.push({ step: name, ok: false, detail: msg.slice(0, 150) });
        stoppedAt = name;
        this.deps.logger.error({ step: name, err: msg }, 'runPipeline: DỪNG do lỗi');
        return false;
      }
    };

    // 1) CẮT
    if (params.split && !(await run(1, 'Cắt cảnh', () => this.recutSplitInPlace()))) {
      return { steps, stoppedAt, checkpointId, labels };
    }
    // 2) PHÂN TÍCH (chạy nếu tích, HOẶC nếu cần nhãn cho đổ-màu mà chưa có nhãn truyền sẵn)
    const needLabels = params.color === true;
    if (params.analyze || (needLabels && labels.length === 0)) {
      const ok = await run(2, 'Phân tích cảnh', async () => {
        const r = (await this.recutAnalyzeTimeline(
          { geminiMode: params.geminiMode },
          stepCtx(2, 'Phân tích cảnh')
        )) as { shots?: { label: string }[] };
        labels = (r?.shots ?? []).map((s) => ({ label: s.label }));
        return { shots: labels.length };
      });
      if (!ok) return { steps, stoppedAt, checkpointId, labels };
    }
    // 3) ĐỔ MÀU + GHI TÊN (OVERWRITE — phải trước chống-trùng)
    if (params.color) {
      if (!labels.length) {
        steps.push({ step: 'Đổ màu + ghi tên', ok: false, detail: 'không có nhãn (cần phân tích)' });
        return { steps, stoppedAt: 'Đổ màu + ghi tên', checkpointId, labels };
      }
      const ok = await run(3, 'Đổ màu + ghi tên', async () => {
        const r = (await this.recutApplyTimelineColors(
          labels,
          undefined,
          stepCtx(3, 'Đổ màu + ghi tên')
        )) as { diag?: string[] };
        colorDiag = r?.diag ?? [];
        return r;
      });
      if (!ok) return { steps, stoppedAt, checkpointId, labels, colorDiag };
    }
    // 4) TÁCH 3 DÒNG TIẾNG (không đụng V1 → an toàn)
    if (params.audio && !(await run(4, 'Tách 3 dòng tiếng', () =>
      this.recutSeparateAudioTracks(stepCtx(4, 'Tách 3 dòng tiếng'))
    ))) {
      return { steps, stoppedAt, checkpointId, labels };
    }
    // 5) CHỐNG TRÙNG (Lumetri+Motion — phải SAU overwrite)
    if (params.antidup) {
      await run(5, 'Chống trùng', () =>
        this.recutAntiDupTimeline(
          { color: true, zoom: true, colorIntensity: params.colorIntensity, zoomPct: params.zoomPct },
          stepCtx(5, 'Chống trùng')
        )
      );
    }
    return { steps, stoppedAt, checkpointId, labels, colorDiag };
  }

  // ─── TAB TỰ ĐỘNG — dựng thô TRÊN TIMELINE (đọc listClips active seq, ghi qua
  //     primitive proven). Mỗi việc 1 composite rõ ràng (paradigm như Recut). ───

  /**
   * Clip VIDEO trên sequence đang mở (sort theo start) + PATH THẬT zip theo thứ tự.
   * `adapter.listClips` cho clipId + timelineRange (để operate/reorder) nhưng `source.path`
   * KHÔNG phải media path tuyệt đối sidecar chấm được → lấy path từ panel `timelineSegments`
   * (getMediaFilePath, absolute), khớp theo THỨ TỰ start. `paths[i]` ↔ `clips[i]`.
   */
  private async autoVideoClips(): Promise<{
    seqId: string;
    clips: Clip[];
    paths: string[];
    ranges: { inSec: number; outSec: number }[];
  }> {
    const seqId = (await this.deps.adapter.getActiveSequence())?.id;
    if (!seqId) throw new Error('Không có sequence đang mở.');
    const clips = (await this.deps.adapter.listClips(seqId))
      .filter((c) => c.kind === 'video')
      // Loại Adjustment Layer (grade nó là việc của "Đổ look", không phải clip để cân/đo).
      .filter((c) => !/adjustment\s*layer/i.test(c.name ?? ''))
      .sort((a, b) => (a.timelineRange?.start ?? 0) - (b.timelineRange?.start ?? 0)) as Clip[];
    if (!clips.length) {
      // BẪY THƯỜNG GẶP: nhiều sequence TRÙNG TÊN → Premiere báo active là cái RỖNG
      // trong khi clip nằm ở cái khác → user tưởng "clip biến mất". Báo rõ + gợi ý.
      let hint = '';
      try {
        const seqs = await this.deps.adapter.listSequences();
        if (seqs.length > 1) {
          const others: string[] = [];
          for (const sq of seqs) {
            if (sq.id === seqId) continue;
            const n = (await this.deps.adapter.listClips(sq.id)).filter((c) => c.kind === 'video').length;
            if (n > 0) others.push(`"${sq.name}" (${n} clip)`);
          }
          const dupName = seqs.filter((s) => s.name === (seqs.find((x) => x.id === seqId)?.name ?? '')).length > 1;
          if (others.length) {
            hint =
              ` — Sequence đang ACTIVE đang RỖNG, nhưng có clip ở: ${others.join(', ')}.` +
              (dupName ? ' ⚠ CÓ SEQUENCE TRÙNG TÊN — hãy đổi tên/xoá bớt rồi MỞ ĐÚNG sequence có clip.' : ' Hãy bấm mở đúng sequence đó.');
          }
        }
      } catch {
        /* listSequences không khả dụng → bỏ qua gợi ý */
      }
      throw new Error(`Timeline trống — kéo clip thô vào sequence trước.${hint}`);
    }
    let segPaths: string[] = [];
    // Range NGUỒN (in/out giây) từng mảnh — để OpenCV đo ĐÚNG đoạn trên timeline,
    // không đo cả file (1 file cắt mảnh → mọi mảnh cùng path nhưng in/out khác nhau).
    let segRanges: { inSec: number; outSec: number }[] = [];
    if (this.deps.rawPanelCall) {
      try {
        const ts = await this.deps.rawPanelCall<{
          segments?: { sourcePath: string; timelineStart: number; inSec?: number; outSec?: number }[];
        }>('recut.timelineSegments', {}, 60_000);
        const sorted = (ts?.segments ?? []).slice().sort((a, b) => (a.timelineStart ?? 0) - (b.timelineStart ?? 0));
        segPaths = sorted.map((s) => s.sourcePath);
        segRanges = sorted.map((s) => ({ inSec: Number(s.inSec ?? 0), outSec: Number(s.outSec ?? 0) }));
      } catch (e) {
        this.deps.logger.warn({ err: String(e) }, 'autoVideoClips: timelineSegments lỗi (fallback source.path)');
      }
    }
    const paths = clips.map((c, i) => segPaths[i] || c.source?.path || '');
    const ranges = clips.map((_, i) => segRanges[i] ?? { inSec: 0, outSec: 0 });
    return { seqId, clips, paths, ranges };
  }

  /**
   * BANNER an toàn cho panel: tên + #clip của sequence ĐANG ACTIVE + CẢNH BÁO nếu có
   * sequence TRÙNG TÊN (bẫy gây "chạy nhầm sequence"). Panel poll mỗi 1.5s → user NHÌN
   * THẤY mình đang thao tác đúng sequence nào, có trùng tên không.
   */
  async autoSeqGuard(): Promise<{
    name: string | null;
    seqId: string | null;
    videoCount: number;
    audioCount: number;
    duplicateName: boolean;
    warning: string | null;
  }> {
    const act = await this.deps.adapter.getActiveSequence();
    if (!act) return { name: null, seqId: null, videoCount: 0, audioCount: 0, duplicateName: false, warning: 'Không thấy sequence active — bấm vào timeline để focus.' };
    let videoCount = 0;
    let audioCount = 0;
    try {
      const clips = await this.deps.adapter.listClips(act.id);
      videoCount = clips.filter((c) => c.kind === 'video').length;
      audioCount = clips.filter((c) => c.kind === 'audio').length;
    } catch {
      /* listClips lỗi → để 0 */
    }
    let duplicateName = false;
    let warning: string | null = null;
    try {
      const seqs = await this.deps.adapter.listSequences();
      duplicateName = seqs.filter((s) => s.name === act.name).length > 1;
      if (duplicateName)
        warning = `⚠ CÓ ${seqs.filter((s) => s.name === act.name).length} sequence trùng tên "${act.name}" — dễ chạy nhầm! Xoá bớt/đổi tên.`;
      else if (videoCount === 0) {
        const other = [];
        for (const sq of seqs) {
          if (sq.id === act.id) continue;
          try {
            const n = (await this.deps.adapter.listClips(sq.id)).filter((c) => c.kind === 'video').length;
            if (n > 0) other.push(`"${sq.name}" (${n})`);
          } catch {
            /* bỏ */
          }
        }
        if (other.length) warning = `⚠ Sequence active đang TRỐNG; clip ở: ${other.join(', ')} — mở đúng sequence đó.`;
      }
    } catch {
      /* listSequences lỗi → bỏ cảnh báo */
    }
    return { name: act.name, seqId: act.id, videoCount, audioCount, duplicateName, warning };
  }

  private async autoCheckpoint(label: string): Promise<string | null> {
    if (!this.deps.checkpoints) return null;
    try {
      const snap = await this.deps.checkpoints.snapshot(this.deps.adapter, label);
      return (snap as { id?: string })?.id ?? null;
    } catch (e) {
      this.deps.logger.warn({ err: String(e) }, `${label}: checkpoint lỗi (bỏ qua)`);
      return null;
    }
  }

  /** TỰ ĐỘNG 1 — Lọc clip kém: chấm chất lượng (qualityReport) → DISABLE clip dưới ngưỡng. */
  async autoFilterBad(
    params: { threshold?: number },
    ctx?: { signal?: AbortSignal; onProgress?: (d: number, t: number, l?: string) => void }
  ): Promise<{ checked: number; disabled: number; reenabled?: number; checkpointId: string | null; errors: string[] }> {
    const th = params.threshold ?? 0.4;
    const { clips, paths } = await this.autoVideoClips();
    const uniq = [...new Set(paths.filter(Boolean))];
    const report = await this.qualityReport({ clipPaths: uniq, threshold: th });
    const rows = report.rows ?? [];
    // GUARD glitch: sidecar cold/lỗi → composite=0 hết → KHÔNG disable bừa (an toàn).
    const validScored = rows.filter((r) => typeof r.composite === 'number' && r.composite > 0);
    if (!validScored.length) {
      return { checked: clips.length, disabled: 0, checkpointId: null, errors: ['không chấm được chất lượng (sidecar?) — không clip nào bị tắt'] };
    }
    const score = new Map(rows.map((r) => [r.clip_path, r.composite]));
    const checkpointId = await this.autoCheckpoint('auto filterBad');
    const errors: string[] = [];
    let disabled = 0;
    let reenabled = 0;
    for (let i = 0; i < clips.length; i++) {
      if (ctx?.signal?.aborted) break;
      const c = clips[i]!;
      const comp = score.get(paths[i] ?? '');
      // composite hợp lệ (>0) + < ngưỡng → kém → DISABLE; còn lại → ĐẢM BẢO bật (idempotent).
      const isBad = typeof comp === 'number' && comp > 0 && comp < th;
      try {
        await this.deps.adapter.setClipDisabled(c.id, isBad);
        if (isBad) disabled++;
        else reenabled++;
      } catch (e) {
        if (errors.length < 6) errors.push(`#${i}: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`);
      }
      ctx?.onProgress?.(i + 1, clips.length, `Lọc kém ${i + 1}/${clips.length}…`);
    }
    return { checked: clips.length, disabled, reenabled, checkpointId, errors };
  }

  /** PROBE (gate hướng A): clip A/V có LINKED + thao tác CẶP được không?
   * Kiểm: (1) #video vs #audio, (2) V[i].start ≈ A[i].start (= linked), (3) trim 1 clip
   * audio độc lập có ăn không (setClipInOut trên A1). Quyết build trim/reorder linked-aware. */
  async autoLinkProbe(): Promise<Record<string, unknown>> {
    const seqId = (await this.deps.adapter.getActiveSequence())?.id;
    if (!seqId) throw new Error('Không có sequence đang mở.');
    const byStart = (a: Clip, b: Clip): number => (a.timelineRange?.start ?? 0) - (b.timelineRange?.start ?? 0);
    const all = await this.deps.adapter.listClips(seqId);
    const vid = all.filter((c) => c.kind === 'video').sort(byStart);
    const aud = all.filter((c) => c.kind === 'audio').sort(byStart);
    const out: Record<string, unknown> = { videoCount: vid.length, audioCount: aud.length };
    const n = Math.min(vid.length, aud.length);
    let aligned = 0;
    for (let i = 0; i < n; i++) {
      if (Math.abs((vid[i]!.timelineRange?.start ?? 0) - (aud[i]!.timelineRange?.start ?? 0)) < 0.2) aligned++;
    }
    out.aligned = `${aligned}/${n}`;
    // test trim 1 clip AUDIO độc lập (clip[1] tỉa đuôi 0.3s) → đọc lại.
    if (aud.length > 1) {
      const a = aud[1]!;
      const inS = a.sourceRange?.start ?? 0;
      const outS = a.sourceRange?.end ?? 0;
      out.audioClip1Dur = +(outS - inS).toFixed(2);
      if (outS - inS > 0.8) {
        try {
          await this.deps.adapter.setClipInOut(a.id, inS as Seconds, (outS - 0.3) as Seconds);
          const aud2 = (await this.deps.adapter.listClips(seqId)).filter((c) => c.kind === 'audio').sort(byStart);
          const newDur = (aud2[1]?.sourceRange?.end ?? 0) - (aud2[1]?.sourceRange?.start ?? 0);
          out.audioTrimWorks = Math.abs(newDur - (outS - 0.3 - inS)) < 0.15 ? 'YES' : `maybe(dur=${newDur.toFixed(2)})`;
          // khôi phục
          const a2 = aud2[1];
          if (a2) await this.deps.adapter.setClipInOut(a2.id, inS as Seconds, outS as Seconds);
        } catch (e) {
          out.audioTrimErr = (e instanceof Error ? e.message : String(e)).slice(0, 90);
        }
      }
    }
    return out;
  }

  /**
   * TỰ ĐỘNG — 🅰️ DỰNG BẢN CẮT (1 lượt reinsert): Lọc(bỏ clip xấu) + Tỉa(in/out) + Xếp(thứ tự)
   * gộp thành MỘT lần CLEAR + đặt lại clip-tốt/đã-cắt/đúng-thứ-tự từ master (qua recut.trimReinsert).
   * Cờ filter/trim/reorder bật-tắt từng phần nhưng VẪN 1 lượt dựng → không phá nhau, không churn 2-3 lần.
   * "Trang trí" (đổi tên / chuyển cảnh / màu) chạy SAU pha này (không bị xoá).
   */
  async autoBuildCut(
    params: { filter?: boolean; trim?: boolean; reorder?: boolean; threshold?: number; handleSec?: number; goal?: string },
    ctx?: { signal?: AbortSignal; onProgress?: (d: number, t: number, l?: string) => void }
  ): Promise<{
    kept: number;
    dropped: number;
    trimmed: number;
    reordered: boolean;
    total: number;
    checkpointId: string | null;
    errors: string[];
    log: string[];
  }> {
    if (!this.deps.rawPanelCall) throw new Error('rawPanelCall không khả dụng.');
    assertReinsertOperationSafe('auto.buildCut');
    const doFilter = params.filter !== false;
    const doTrim = params.trim !== false;
    const doReorder = params.reorder !== false;
    const threshold = params.threshold ?? 0.4;
    ctx?.onProgress?.(0, 5, 'Đọc timeline…');
    const { clips, paths } = await this.autoVideoClips();
    const ts = await this.deps.rawPanelCall<{
      segments?: { sourcePath: string; inSec: number; durationSec: number; timelineStart: number }[];
    }>('recut.timelineSegments', {}, 60_000);
    const segs = (ts?.segments ?? []).slice().sort((a, b) => (a.timelineStart ?? 0) - (b.timelineStart ?? 0));
    const n = Math.min(segs.length, clips.length);
    const errors: string[] = [];
    const log: string[] = [];

    // 0) HIỂU CLIP + XẾP (1 lượt Gemini, nếu bật reorder) — U1: dùng CHUNG cho LỌC (quality_verdict)
    //    LẪN THỨ TỰ. understand_clip có cache → không gọi Gemini lặp.
    const posByPath = new Map<string, number>();
    const qualityByPath = new Map<string, string>();
    if (doReorder) {
      ctx?.onProgress?.(1, 5, 'Hiểu clip + xếp cốt truyện (AI)…');
      const allPaths = [...new Set(paths.slice(0, n).filter(Boolean))];
      try {
        const sug = await this.suggestOrder({ clipPaths: allPaths, goal: params.goal, useGemini: true });
        for (const o of sug.order) {
          posByPath.set(o.path, o.position);
          if (o.qualityVerdict) qualityByPath.set(o.path, o.qualityVerdict);
        }
      } catch (e) {
        errors.push(`xếp: ${(e instanceof Error ? e.message : String(e)).slice(0, 50)}`);
      }
    }

    // 1) LỌC — clip xấu = BỎ. U4: ƯU TIÊN quality_verdict Gemini (giữ action-blur, bỏ hỏng thật);
    //    fallback composite local. Guard: sidecar lạnh → giữ hết (an toàn).
    const keep = new Array<boolean>(n).fill(true);
    if (doFilter) {
      ctx?.onProgress?.(2, 5, 'Lọc chất lượng…');
      if (qualityByPath.size) {
        let dropped = 0;
        for (let i = 0; i < n; i++) {
          if (qualityByPath.get(paths[i] ?? '') === 'discard') {
            keep[i] = false;
            dropped++;
          }
        }
        log.push(`Lọc (Gemini quality, giữ action-blur): bỏ ${dropped} clip "discard"`);
      } else {
        try {
          const uniq = [...new Set(paths.slice(0, n).filter(Boolean))];
          const report = await this.qualityReport({ clipPaths: uniq, threshold });
          const rows = report.rows ?? [];
          const valid = rows.filter((r) => typeof r.composite === 'number' && r.composite > 0);
          if (valid.length) {
            const score = new Map(rows.map((r) => [r.clip_path, r.composite]));
            for (let i = 0; i < n; i++) {
              const c = score.get(paths[i] ?? '');
              if (typeof c === 'number' && c > 0 && c < threshold) keep[i] = false;
            }
            log.push('Lọc (composite local)');
          } else {
            log.push('Lọc: sidecar không chấm được → giữ tất cả (an toàn)');
          }
        } catch (e) {
          errors.push(`lọc: ${(e instanceof Error ? e.message : String(e)).slice(0, 50)}`);
        }
      }
    }

    // 2) TỈA — /trim/suggest từng source → in/out (CHỈ clip GIỮ).
    const inOut = new Array<{ in: number; out: number } | null>(n).fill(null);
    if (doTrim) {
      ctx?.onProgress?.(2, 5, 'Tỉa phần thừa…');
      const bySrc = new Map<string, { idx: number; startSec: number; durationSec: number }[]>();
      for (let i = 0; i < n; i++) {
        if (!keep[i]) continue;
        const s = segs[i]!;
        const arr = bySrc.get(s.sourcePath) ?? [];
        arr.push({ idx: i, startSec: s.inSec, durationSec: s.durationSec });
        bySrc.set(s.sourcePath, arr);
      }
      for (const [src, srcItems] of bySrc) {
        if (ctx?.signal?.aborted) break;
        try {
          const r = await sidecarPost<{ trims?: { in_sec: number; out_sec: number }[] }>('/trim/suggest', {
            media_path: src,
            segments: srcItems.map((it) => ({ startSec: it.startSec, durationSec: it.durationSec })),
            handle_sec: params.handleSec ?? 0.27,
          });
          (r.trims ?? []).forEach((t, k) => {
            const idx = srcItems[k]?.idx;
            if (idx != null) inOut[idx] = { in: t.in_sec, out: t.out_sec };
          });
        } catch (e) {
          this.deps.logger.warn({ src, err: String(e) }, 'buildCut: /trim/suggest lỗi (bỏ source)');
        }
      }
    }

    // (Thứ tự cốt truyện đã tính ở bước 0 — posByPath; không gọi lại.)

    // 4) BUILD PLAN: clip GIỮ → sort theo story pos → in/out đã cắt.
    const base = (p: string): string => p.split(/[\\/]/).pop() ?? '';
    let trimmed = 0;
    const planItems: { name: string; inSec: number; outSec: number; pos: number; orig: number }[] = [];
    for (let i = 0; i < n; i++) {
      if (!keep[i]) continue;
      const seg = segs[i]!;
      const io = inOut[i];
      const inSec = io ? io.in : seg.inSec;
      const outSec = io ? io.out : seg.inSec + seg.durationSec;
      if (io && outSec - inSec < seg.durationSec - 0.05) trimmed++;
      planItems.push({ name: base(seg.sourcePath), inSec, outSec, pos: posByPath.get(paths[i] ?? '') ?? 999, orig: i });
    }
    planItems.sort((a, b) => a.pos - b.pos || a.orig - b.orig);
    const plan = planItems.map((x) => ({ name: x.name, inSec: x.inSec, outSec: x.outSec }));
    const dropped = n - planItems.length;
    log.push(`Kế hoạch: giữ ${planItems.length}/${n} (bỏ ${dropped}) · tỉa ${trimmed} · xếp ${doReorder ? 'CÓ' : 'không'}`);

    // 5) MỘT LƯỢT REINSERT (CLEAR + đặt lại). Engine = recut.trimReinsert.
    ctx?.onProgress?.(4, 5, 'Dựng lại bản cắt (1 lượt)…');
    const checkpointId = await this.autoCheckpoint('auto buildCut');
    const r = await this.deps.rawPanelCall<{ placed: number; total: number; errors: string[]; log: string[] }>(
      'recut.trimReinsert',
      { plan },
      240_000
    );
    this.deps.logger.info({ buildCut: r?.log }, 'auto.buildCut reinsert');
    return {
      kept: planItems.length,
      dropped,
      trimmed,
      reordered: doReorder,
      total: n,
      checkpointId,
      errors: [...errors, ...(r?.errors ?? [])],
      log: [...log, ...(r?.log ?? [])],
    };
  }

  /** TỰ ĐỘNG 2 — Tỉa phần thừa: /trim/suggest (audio+motion span) → setClipInOut + handle.
   * Cắt đầu/đuôi CHẾT mỗi clip → cú cắt N→N+1 tight. handle 8 frame chừa cho transition. */
  async autoTrimDead(
    params: { handleSec?: number },
    ctx?: { signal?: AbortSignal; onProgress?: (d: number, t: number, l?: string) => void }
  ): Promise<{
    trimmed: number;
    total: number;
    savedSec: number;
    checkpointId: string | null;
    errors: string[];
    aborted?: boolean;
    log?: string[];
  }> {
    if (!this.deps.rawPanelCall) throw new Error('rawPanelCall không khả dụng.');
    assertReinsertOperationSafe('auto.trimDead');
    const { clips } = await this.autoVideoClips();
    // in/out + path per clip từ timelineSegments (order-align với clips).
    const ts = await this.deps.rawPanelCall<{
      segments?: { sourcePath: string; inSec: number; durationSec: number; timelineStart: number }[];
    }>('recut.timelineSegments', {}, 60_000);
    const segs = (ts?.segments ?? []).slice().sort((a, b) => (a.timelineStart ?? 0) - (b.timelineStart ?? 0));
    if (segs.length !== clips.length) {
      this.deps.logger.warn({ segs: segs.length, clips: clips.length }, 'trimDead: segs≠clips, zip theo min');
    }
    const n = Math.min(segs.length, clips.length);
    // gom theo source → /trim/suggest từng source (giữ map về clipId theo thứ tự).
    const bySrc = new Map<string, { idx: number; startSec: number; durationSec: number }[]>();
    for (let i = 0; i < n; i++) {
      const s = segs[i]!;
      const arr = bySrc.get(s.sourcePath) ?? [];
      arr.push({ idx: i, startSec: s.inSec, durationSec: s.durationSec });
      bySrc.set(s.sourcePath, arr);
    }
    const newInOut = new Array<{ in: number; out: number } | null>(n).fill(null);
    for (const [src, items] of bySrc) {
      if (ctx?.signal?.aborted) break;
      try {
        const r = await sidecarPost<{ trims?: { in_sec: number; out_sec: number }[] }>('/trim/suggest', {
          media_path: src,
          segments: items.map((it) => ({ startSec: it.startSec, durationSec: it.durationSec })),
          handle_sec: params.handleSec ?? 0.27,
        });
        (r.trims ?? []).forEach((t, k) => {
          const idx = items[k]?.idx;
          if (idx != null) newInOut[idx] = { in: t.in_sec, out: t.out_sec };
        });
      } catch (e) {
        this.deps.logger.warn({ src, err: String(e) }, 'trimDead: /trim/suggest lỗi (bỏ source)');
      }
    }
    // REINSERT (né bug Adobe createMoveAction): CLEAR track + ĐẶT LẠI clip từ master theo THỨ TỰ
    // HIỆN TẠI với in/out đã cắt → dồn liền mạch (tight, 0 khe) + V/A linked + hiển thị ĐÚNG.
    const base = (p: string): string => (p.split(/[\\/]/).pop() ?? '');
    let trimmed = 0;
    let savedSec = 0;
    const plan: { name: string; inSec: number; outSec: number }[] = [];
    for (let i = 0; i < n; i++) {
      const seg = segs[i]!;
      const t = newInOut[i];
      const inSec = t ? t.in : seg.inSec;
      const outSec = t ? t.out : seg.inSec + seg.durationSec;
      if (t && outSec - inSec < seg.durationSec - 0.05) {
        trimmed++;
        savedSec += seg.durationSec - (outSec - inSec);
      }
      plan.push({ name: base(seg.sourcePath), inSec, outSec });
    }
    const checkpointId = await this.autoCheckpoint('auto trimDead');
    ctx?.onProgress?.(1, 2, 'Tỉa + dựng lại (reinsert)…');
    const r = await this.deps.rawPanelCall<{ placed: number; total: number; errors: string[]; log: string[] }>(
      'recut.trimReinsert',
      { plan },
      180_000
    );
    this.deps.logger.info({ trimReinsert: r?.log }, 'auto.trimDead reinsert');
    return {
      trimmed,
      total: n,
      savedSec: +savedSec.toFixed(1),
      checkpointId,
      errors: r?.errors ?? [],
      log: r?.log ?? [],
    };
  }

  /** TỰ ĐỘNG 3 — Xếp theo cốt truyện: suggestOrder (mở→dồn→cao trào→kết) → reorder (move). */
  async autoReorderByStory(
    params: { goal?: string },
    ctx?: { signal?: AbortSignal; onProgress?: (d: number, t: number, l?: string) => void }
  ): Promise<{
    moved: number;
    total: number;
    checkpointId: string | null;
    errors: string[];
    aborted?: boolean;
    log?: string[];
  }> {
    if (!this.deps.rawPanelCall) throw new Error('rawPanelCall không khả dụng.');
    assertReinsertOperationSafe('auto.reorderByStory');
    const { clips, paths } = await this.autoVideoClips();
    ctx?.onProgress?.(0, 2, 'Phân tích thứ tự (AI)…');
    const sug = await this.suggestOrder({
      clipPaths: [...new Set(paths.filter(Boolean))],
      goal: params.goal,
      useGemini: true,
    });
    // thứ tự MỚI theo position đề xuất; clip không khớp path → giữ cuối.
    const posByPath = new Map(sug.order.map((o) => [o.path, o.position]));
    const ordered = clips
      .map((_, i) => ({ pos: posByPath.get(paths[i] ?? '') ?? 999, orig: i }))
      .sort((a, b) => a.pos - b.pos || a.orig - b.orig);
    // HOÁN VỊ: newOrder[k] = chỉ số GỐC (theo start) của clip ở vị trí đầu ra k.
    const newOrder = ordered.map((o) => o.orig);
    const checkpointId = await this.autoCheckpoint('auto reorderByStory');
    // REINSERT (né bug Adobe createMoveAction vô hình): ĐẶT LẠI clip từ nguồn theo thứ tự
    // mới qua overwrite → hiện ĐÚNG + V/A linked. KHÔNG dùng moveClip nữa.
    ctx?.onProgress?.(1, 2, 'Đặt lại clip theo thứ tự mới…');
    const r = await this.deps.rawPanelCall<{
      placed: number;
      total: number;
      errors: string[];
      log: string[];
    }>('recut.reorderReinsert', { newOrder }, 180_000);
    this.deps.logger.info({ reorderReinsert: r?.log }, 'auto.reorderByStory reinsert');
    return {
      moved: r?.placed ?? 0,
      total: clips.length,
      checkpointId,
      errors: r?.errors ?? [],
      log: r?.log ?? [],
    };
  }

  /**
   * TỰ ĐỘNG 5 — Thêm chuyển cảnh THEO NGỮ CẢNH (gu tinh tế/điện ảnh).
   * Nguyên tắc "cắt là vua": mặc định HARD CUT, chỉ gán transition khi ranh
   * giới A→B thực sự cần (xem decideTransition): flash vào cao trào · dip-black
   * đổi chương · mờ chồng đoạn tĩnh. Lấy nhãn loại-cảnh từ analyzeTimeline
   * (taxonomy 7 loại, cache per file-hash → rẻ khi đã phân tích trước đó), hoặc
   * tái dùng `labels` truyền sẵn (pipeline đã phân tích → 0 phân tích lại).
   */
  async autoTransitions(
    params: { durationScale?: number; labels?: { label: string }[]; preset?: string; shots?: ShotSig[] },
    ctx?: { signal?: AbortSignal; onProgress?: (d: number, t: number, l?: string) => void }
  ): Promise<{
    added: number;
    pairs: number;
    hardCuts: number;
    byType: Record<string, number>;
    mode: 'modern' | 'native';
    preset: string;
    perMinute: number;
    checkpointId: string | null;
    errors: string[];
  }> {
    const presetKey = params.preset && TX_PRESETS[params.preset] ? params.preset : 'dynamic';
    const basePreset = TX_PRESETS[presetKey]!;
    const preset: TxPlacementParams = { ...basePreset, durScale: basePreset.durScale * (params.durationScale ?? 1) };
    const { clips, ranges } = await this.autoVideoClips();
    const rangeDur = (i: number): number => {
      const r = ranges?.[i];
      return r ? Math.max(0, r.outSec - r.inSec) : 0;
    };
    // Bộ transition THẬT có trên máy → chọn palette Năng động (Impact) hay fallback native.
    let available: readonly string[] = [];
    try {
      available = await this.deps.adapter.getAvailableTransitions();
    } catch (e) {
      this.deps.logger.warn({ err: String(e) }, 'autoTransitions: getAvailableTransitions lỗi → native');
    }
    const palette = buildDynamicPalette(available);
    const mode: 'modern' | 'native' = hasModernTransitions(available) ? 'modern' : 'native';

    // Tín hiệu per-clip (1:1 timeline order). Ưu tiên: shots truyền sẵn → labels
    // (pipeline, không motion) → tự phân tích (đủ motion/duration/audio).
    let sigs: ShotSig[] = params.shots ?? [];
    if (sigs.length < clips.length) {
      if (params.labels && params.labels.length >= clips.length) {
        sigs = clips.map((_, i) => ({ label: params.labels![i]!.label, motion: 0, durationSec: rangeDur(i), audioTags: [] }));
      } else {
        ctx?.onProgress?.(0, 0, 'Phân tích loại cảnh + năng lượng để chọn chuyển cảnh…');
        let shots: Record<string, unknown>[] = [];
        try {
          const r = (await this.recutAnalyzeTimeline({}, ctx)) as { shots?: Record<string, unknown>[] };
          shots = r?.shots ?? [];
        } catch (e) {
          this.deps.logger.warn({ err: String(e) }, 'autoTransitions: analyze lỗi → coi như other (toàn hard-cut)');
        }
        sigs = clips.map((_, i) => {
          const sh = shots[i] as Record<string, unknown> | undefined;
          const at = sh?.audio_tags;
          return {
            label: String(sh?.label ?? ''),
            motion: Number(sh?.motion ?? 0) || 0,
            durationSec: Number(sh?.duration_sec ?? 0) || rangeDur(i),
            audioTags: Array.isArray(at) ? at.map(String) : [],
          };
        });
      }
    }
    const checkpointId = await this.autoCheckpoint('auto transitions');
    const errors: string[] = [];
    const byType: Record<string, number> = {};
    let added = 0;
    const pairs = Math.max(0, clips.length - 1);
    const totalMin = Math.max(1 / 60, sigs.reduce((a, s) => a + (s.durationSec > 0 ? s.durationSec : 2), 0) / 60);
    // ĐẶT THÔNG MINH: chấm điểm theo tín hiệu + veto montage + giãn cách + ngân sách.
    const plan = planTransitionsSmart(sigs, palette, preset);
    for (let i = 0; i < pairs; i++) {
      if (ctx?.signal?.aborted) break;
      const dec = plan[i] ?? null;
      if (dec) {
        try {
          // GOTCHA: ranh giới đã CÓ transition → apply mới bị no-op im lặng.
          // Xoá cái cũ ở đầu clip B trước (idempotent khi chạy lại) rồi mới đặt.
          await this.deps.adapter.removeTransition(clips[i + 1]!.id, true).catch(() => undefined);
          await this.deps.adapter.applyTransition({
            clipIdA: clips[i]!.id,
            clipIdB: clips[i + 1]!.id,
            matchName: dec.matchName,
            durationSec: dec.durationSec as Seconds,
          });
          added++;
          byType[dec.matchName] = (byType[dec.matchName] ?? 0) + 1;
        } catch (e) {
          if (errors.length < 6)
            errors.push(`#${i}: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`);
        }
      }
      ctx?.onProgress?.(i + 1, pairs, `Chuyển cảnh ${i + 1}/${pairs}…`);
    }
    const perMinute = Math.round((added / totalMin) * 10) / 10;
    return { added, pairs, hardCuts: pairs - added, byType, mode, preset: basePreset.name, perMinute, checkpointId, errors };
  }

  /**
   * PHƯƠNG ÁN B — CÂN MÀU (chỉ lớp correct, Lumetri #0). Soát từng cảnh: đo màu
   * (brightness/warmth/tint) → target = TRUNG VỊ batch → kéo per-clip về chuẩn chung
   * (khớp shot, khử ám đèn/thời tiết). KHÔNG đổ look. Ghi vào lumetriSlot 'correct'
   * nên chạy độc lập, không đè lớp look. Chạy lại bao nhiêu lần cũng ghi đúng Lumetri #0.
   */
  async autoCorrectShots(
    params: { normalize?: 'off' | 'moderate' | 'strong' },
    ctx?: { signal?: AbortSignal; onProgress?: (d: number, t: number, l?: string) => void }
  ): Promise<{
    corrected: number;
    total: number;
    analyzed: number;
    outliers: number;
    normalize: string;
    targetBrightness: number;
    checkpointId: string | null;
    reportPath: string | null;
    errors: string[];
  }> {
    const { clips, paths, ranges } = await this.autoVideoClips();
    const mode = params.normalize ?? 'moderate';
    const checkpointId = await this.autoCheckpoint('auto correctShots');
    const errors: string[] = [];
    const n = clips.length;

    // Pass 1 — đo tín hiệu màu từng clip THEO ĐOẠN in/out. Clip lỗi → null.
    const sigs: (ColorSignal | null)[] = [];
    for (let i = 0; i < n; i++) {
      if (ctx?.signal?.aborted) break;
      let s: ColorSignal | null = null;
      try {
        const p = paths[i];
        if (p) {
          const r = ranges[i];
          const a = await this.analyzeColor({ clipPath: p, inSec: r?.inSec, outSec: r?.outSec });
          // Guard số hữu hạn (sidecar cũ thiếu trục → default trung tính, tránh NaN).
          const num = (x: unknown, d: number): number => (Number.isFinite(x as number) ? (x as number) : d);
          s = {
            brightness: num(a.brightness, 0.5),
            shadow: num(a.shadow, 0.1),
            highlight: num(a.highlight, 0.9),
            black: num(a.black, 0.04),
            white: num(a.white, 0.96),
            warmth: num(a.warmth, 0),
            tint: num(a.tint, 0),
            saturation: num(a.saturation, 0.4),
          };
        }
      } catch {
        /* clip lỗi phân tích → bỏ qua (không cân) */
      }
      sigs.push(s);
      ctx?.onProgress?.(i + 1, n * 2, `Phân tích màu ${i + 1}/${n}…`);
    }

    const valid = sigs.filter((s): s is ColorSignal => s !== null);
    // MỐC LAI (B4): exposure + WB kéo về TRUNG TÍNH một phần (kNeutral) để LÀM SẠCH kể cả
    // khi cả mẻ cùng ám; shadow/highlight/saturation khớp TRUNG VỊ thuần (giữ tông/độ tươi chung).
    const med = (f: (v: ColorSignal) => number, dflt: number): number =>
      valid.length ? median(valid.map(f)) : dflt;
    // kNeutral (tông): giảm strong 0.6→0.45 để KHÔNG ép mid quá sát 0.5 (mọi cảnh phẳng lì).
    // kWB (cân-bằng-trắng): kéo MẠNH hơn về trung tính — footage ĐA NGUỒN mỗi máy một cast,
    // muốn "đồng tông" thì khử ám phải quyết liệt hơn khớp tông.
    const kNeutral = mode === 'strong' ? 0.45 : 0.35;
    const kWB = mode === 'strong' ? 0.75 : 0.5;
    const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
    const medBright = med((v) => v.brightness, 0.5);
    const target: ColorSignal = {
      brightness: lerp(medBright, 0.5, kNeutral), // về phơi sáng chuẩn
      warmth: lerp(med((v) => v.warmth, 0), 0, kWB), // khử ám chung (mạnh, đồng tông)
      tint: lerp(med((v) => v.tint, 0), 0, kWB),
      // shadow/highlight: giữ để hợp kiểu ColorSignal; lớp 'correct' KHÔNG còn dùng (chống cộng dồn).
      shadow: med((v) => v.shadow, 0.1),
      highlight: med((v) => v.highlight, 0.9),
      // Điểm đen/trắng: kéo về ĐIỂM CHUẨN căng dải (0.04/0.96) → auto-levels, cứu footage bệt/mờ.
      black: lerp(med((v) => v.black, 0.04), 0.04, kNeutral),
      white: lerp(med((v) => v.white, 0.96), 0.96, kNeutral),
      saturation: med((v) => v.saturation, 0.4),
    };
    if (valid.length === 0 && mode !== 'off' && n > 0)
      errors.push('Không đo được màu clip nào (sidecar :8000 down hoặc thiếu đường dẫn) → KHÔNG cân được.');

    // Pass 2 — cân đa trục vào Lumetri #0. Outlier (lệch sáng xa median) → cân NHẸ (không cháy).
    // HM-8: gom báo cáo từng clip (đo · target · recipe) để soi/đối chiếu sau khi chạy.
    interface DumpRow {
      i: number;
      name: string;
      path: string;
      inSec: number;
      outSec: number;
      outlier: boolean;
      sig: ColorSignal | null;
      recipe: LumetriRecipe | null;
      note?: string;
    }
    const dump: DumpRow[] = [];
    let corrected = 0;
    let outliers = 0;
    for (let i = 0; i < n; i++) {
      if (ctx?.signal?.aborted) break;
      const sig = sigs[i];
      const rowBase = {
        i,
        name: clips[i]?.name ?? '',
        path: paths[i] ?? '',
        inSec: ranges[i]?.inSec ?? 0,
        outSec: ranges[i]?.outSec ?? 0,
      };
      if (!sig || mode === 'off') {
        dump.push({ ...rowBase, outlier: false, sig: sig ?? null, recipe: null, note: mode === 'off' ? 'off' : 'không đo được' });
        ctx?.onProgress?.(n + i + 1, n * 2, `Cân màu ${i + 1}/${n}…`);
        continue;
      }
      // Outlier guard NỚI: chỉ ghìm cảnh CỰC ĐOAN (lệch sáng > 0.45, gần đen/trắng —
      // kéo mạnh cũng chỉ nhiễu/bệt) → strength 0.7. Footage tối/sáng vừa vẫn cứu HẾT sức.
      const isOutlier = Math.abs(sig.brightness - medBright) > 0.45;
      if (isOutlier) outliers++;
      const recipe = computeCorrection(sig, target, mode, isOutlier ? 0.7 : 1);
      dump.push({ ...rowBase, outlier: isOutlier, sig, recipe });
      try {
        await this.deps.adapter.setColorParams({ clipId: clips[i]!.id, ...recipe, lumetriSlot: 'correct' });
        corrected++;
      } catch (e) {
        if (errors.length < 6) errors.push(`#${i}: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`);
      }
      ctx?.onProgress?.(n + i + 1, n * 2, `Cân màu ${i + 1}/${n}…`);
    }
    if (outliers > 0)
      errors.push(`ℹ ${outliers} cảnh lệch sáng xa (đêm/ngày?) → cân nhẹ để không cháy.`);

    // HM-8 — ghi báo cáo JSON + CSV (~/.directorai/reports) để đối chiếu 127 clip.
    let reportPath: string | null = null;
    try {
      const dir = path.join(os.homedir(), '.directorai', 'reports');
      await fs.mkdir(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      reportPath = path.join(dir, `color-correct-${stamp}.json`);
      await fs.writeFile(
        reportPath,
        JSON.stringify({ mode, count: n, analyzed: valid.length, outliers, target, clips: dump }, null, 2),
        'utf-8'
      );
      const r3 = (x: number | undefined): string => (typeof x === 'number' ? String(Math.round(x * 1000) / 1000) : '');
      const head =
        'i,name,mid,black,white,warmth,tint,sat,outlier,exposure,blacks,whites,temperature,tint_out,saturation';
      const rows = dump.map((d) =>
        [
          d.i,
          JSON.stringify(d.name),
          r3(d.sig?.brightness),
          r3(d.sig?.black),
          r3(d.sig?.white),
          r3(d.sig?.warmth),
          r3(d.sig?.tint),
          r3(d.sig?.saturation),
          d.outlier ? 1 : 0,
          r3(d.recipe?.exposure),
          r3(d.recipe?.blacks),
          r3(d.recipe?.whites),
          r3(d.recipe?.temperature),
          r3(d.recipe?.tint),
          r3(d.recipe?.saturation),
        ].join(',')
      );
      await fs.writeFile(reportPath.replace(/\.json$/, '.csv'), [head, ...rows].join('\n'), 'utf-8');
      this.deps.logger.info({ reportPath, count: n, analyzed: valid.length }, 'cân màu: đã ghi báo cáo');
    } catch (e) {
      if (errors.length < 6) errors.push(`Ghi báo cáo màu lỗi: ${String(e).slice(0, 60)}`);
    }

    return {
      corrected,
      total: n,
      analyzed: valid.length,
      outliers,
      normalize: mode,
      targetBrightness: Math.round(target.brightness * 1000) / 1000,
      checkpointId,
      reportPath,
      errors,
    };
  }

  /**
   * ĐỔ LOOK — 2 chế độ tự phát hiện:
   *  • PHƯƠNG ÁN 2 (ưu tiên): nếu user ĐANG CHỌN clip trên timeline (vd Adjustment Layer
   *    đặt sẵn trên track cao) → đổ look CHỈ lên clip đó (1 Lumetri, cá nhân hóa = sửa 1 chỗ).
   *  • FALLBACK: không chọn gì → đổ per-clip lên mọi clip (lumetriSlot 'look', nằm trên lớp cân).
   * params.look: 1 trong 12 look (mặc định teal_orange).
   */
  async autoApplyLook(
    params: { look?: string; defaultPreset?: string; forcePerClip?: boolean; intensity?: number },
    ctx?: { signal?: AbortSignal; onProgress?: (d: number, t: number, l?: string) => void }
  ): Promise<{
    applied: number;
    total: number;
    look: string;
    intensity: number;
    mode: 'selection' | 'per-clip';
    names: string[];
    checkpointId: string | null;
    errors: string[];
  }> {
    const lookKey = params.look ?? params.defaultPreset ?? 'teal_orange';
    const base = getLumetriRecipe(lookKey) ?? getLumetriRecipe('teal_orange')!;
    // Cường độ 0..100% — nội suy từ GỐC (identity) tới look đầy đủ (scaleRecipe).
    const intensity = Math.max(0, Math.min(100, params.intensity ?? 100));
    const look = intensity === 100 ? base : scaleRecipe(base, intensity);
    const checkpointId = await this.autoCheckpoint('auto applyLook');

    // PHƯƠNG ÁN 2 — đổ lên clip ĐANG CHỌN (bỏ qua khi pipeline forcePerClip).
    if (!params.forcePerClip && this.deps.rawPanelCall) {
      try {
        const sel = await this.deps.rawPanelCall<{ applied?: number; names?: string[]; selectedCount?: number }>(
          'color.applyLookToSelection',
          { recipe: look },
          60_000
        );
        if ((sel?.applied ?? 0) > 0) {
          const names = sel!.names ?? [];
          ctx?.onProgress?.(1, 1, `Đổ look lên ${names.join(', ')}`);
          return { applied: sel!.applied!, total: sel!.applied!, look: lookKey, intensity, mode: 'selection', names, checkpointId, errors: [] };
        }
      } catch (e) {
        this.deps.logger.warn({ err: String(e) }, 'applyLookToSelection lỗi → fallback per-clip');
      }
    }

    // FALLBACK — per-clip (không chọn gì / pipeline).
    const { clips } = await this.autoVideoClips();
    const errors: string[] = [];
    const n = clips.length;
    let applied = 0;
    for (let i = 0; i < n; i++) {
      if (ctx?.signal?.aborted) break;
      try {
        await this.deps.adapter.setColorParams({ clipId: clips[i]!.id, ...look, lumetriSlot: 'look' });
        applied++;
      } catch (e) {
        if (errors.length < 6) errors.push(`#${i}: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`);
      }
      ctx?.onProgress?.(i + 1, n, `Đổ look ${i + 1}/${n}…`);
    }
    return { applied, total: n, look: lookKey, intensity, mode: 'per-clip', names: [], checkpointId, errors };
  }

  /**
   * TỰ ĐỘNG 6 — Sửa màu HỢP NHẤT (cho pipeline & tương thích): chạy CÂN MÀU rồi ĐỔ LOOK
   * → 2 lớp Lumetri xếp chồng (correct #0 dưới, look #1 trên). Giữ chữ ký + khớp shot.
   */
  async autoColorByScene(
    params: { look?: string; defaultPreset?: string; normalize?: 'off' | 'moderate' | 'strong' },
    ctx?: { signal?: AbortSignal; onProgress?: (d: number, t: number, l?: string) => void }
  ): Promise<{
    graded: number;
    total: number;
    analyzed: number;
    look: string;
    normalize: string;
    targetBrightness: number;
    checkpointId: string | null;
    errors: string[];
  }> {
    const half = (phase: 0 | 1) => ({
      signal: ctx?.signal,
      onProgress: (d: number, t: number, l?: string) => ctx?.onProgress?.(phase * t + d, t * 2, l),
    });
    const c = await this.autoCorrectShots({ normalize: params.normalize }, half(0));
    // Pipeline chạy headless (không có selection chủ đích) → ép per-clip.
    const l = await this.autoApplyLook({ look: params.look, defaultPreset: params.defaultPreset, forcePerClip: true }, half(1));
    return {
      graded: l.applied,
      total: l.total,
      analyzed: c.analyzed,
      look: l.look,
      normalize: c.normalize,
      targetBrightness: c.targetBrightness,
      checkpointId: c.checkpointId,
      errors: [...c.errors, ...l.errors],
    };
  }

  /** Dò mặt 1 clip THEO ĐOẠN in/out (sidecar YuNet). */
  async detectFaces(params: { clipPath: string; inSec?: number; outSec?: number }): Promise<{
    has_face: boolean;
    face_count: number;
    max_face_area_pct: number;
    frames_with_face: number;
    sampled: number;
    decode_ok?: boolean;
    error?: string;
  }> {
    if (!params.clipPath) throw new Error('clipPath required');
    const range =
      params.outSec && params.outSec > (params.inSec ?? 0)
        ? { in_sec: params.inSec ?? 0, out_sec: params.outSec }
        : {};
    // sample_count 9 + score 0.5 (mac dinh module) -> bat mat mo/goc la/hoa trang.
    return sidecarPost('/vision/detect_faces', { media_path: params.clipPath, sample_count: 9, ...range });
  }

  /**
   * TỰ ĐỘNG — LÀM MỊN DA (Beauty Box): dò mặt từng mảnh (YuNet, theo in/out) → clip có
   * mặt CẬN CẢNH (diện tích mặt > minFaceAreaPct%) → áp effect third-party Beauty Box
   * (matchName 'AE.Digital Anarchy Beauty Box') với setting default (tự auto-mask da).
   * IDEMPOTENT: clip đã có Beauty Box → bỏ qua (không mịn 2 lần). Ctrl+Z hoàn tác.
   */
  async autoSmoothFaces(
    params: { minFaceAreaPct?: number; smoothing?: number; skinDetail?: number; contrast?: number },
    ctx?: { signal?: AbortSignal; onProgress?: (d: number, t: number, l?: string) => void }
  ): Promise<{
    smoothed: number;
    closeups: number;
    facesFound: number;
    total: number;
    skipped: number;
    decodeFailed: number;
    minFaceAreaPct: number;
    smoothing: number;
    checkpointId: string | null;
    errors: string[];
  }> {
    const { clips, paths, ranges } = await this.autoVideoClips();
    const minArea = params.minFaceAreaPct ?? 10;
    const smoothing = params.smoothing ?? 20; // mặc định 20 (nhẹ hơn Beauty Box default 30)
    const BB = 'AE.Digital Anarchy Beauty Box';
    // Param Beauty Box set sau khi áp (tên displayName chính xác từ probe).
    const bbParams: Record<string, number> = { 'Smoothing Amount': smoothing };
    if (params.skinDetail !== undefined) bbParams['Skin Detail Smoothing'] = params.skinDetail;
    if (params.contrast !== undefined) bbParams['Contrast Enhance'] = params.contrast;
    const checkpointId = await this.autoCheckpoint('auto smoothFaces');
    const errors: string[] = [];
    const n = clips.length;
    let facesFound = 0;
    let closeups = 0;
    let smoothed = 0;
    let skipped = 0;
    let decodeFailed = 0; // clip ffmpeg KHÔNG tách được frame -> phân biệt với 'không có mặt'
    for (let i = 0; i < n; i++) {
      if (ctx?.signal?.aborted) break;
      let area = 0;
      let hasFace = false;
      try {
        const p = paths[i];
        if (p) {
          const r = ranges[i];
          const f = await this.detectFaces({ clipPath: p, inSec: r?.inSec, outSec: r?.outSec });
          hasFace = !!f.has_face;
          area = Number(f.max_face_area_pct) || 0;
          if (f.decode_ok === false) decodeFailed++;
        }
      } catch {
        decodeFailed++; /* dò lỗi (decode/model) → KHÔNG lặng lẽ coi là 'không mặt' */
      }
      if (hasFace) facesFound++;
      ctx?.onProgress?.(i + 1, n, `Dò mặt ${i + 1}/${n} (${area.toFixed(1)}%)…`);
      if (!hasFace || area < minArea) continue; // không cận cảnh → bỏ
      closeups++;
      // IDEMPOTENT — clip đã có Beauty Box → bỏ qua.
      try {
        const eff = await this.deps.adapter.listClipEffects(clips[i]!.id);
        if (eff.some((e) => /beauty\s*box|digital anarchy/i.test(e.matchName ?? ''))) {
          skipped++;
          continue;
        }
      } catch {
        /* đọc effect lỗi → cứ áp (worst case: trùng, Ctrl+Z được) */
      }
      try {
        await this.deps.adapter.applyEffect({ clipId: clips[i]!.id, effectMatchName: BB });
        // Chỉnh Smoothing Amount về 20 (+ tuỳ chọn skinDetail/contrast) ngay sau khi áp.
        try {
          await this.deps.adapter.setEffectParams({ clipId: clips[i]!.id, matchName: BB, params: bbParams });
        } catch {
          /* set param lỗi → vẫn giữ Beauty Box default (30) */
        }
        smoothed++;
      } catch (e) {
        if (errors.length < 6) errors.push(`#${i}: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`);
      }
    }
    return { smoothed, closeups, facesFound, total: n, skipped, decodeFailed, minFaceAreaPct: minArea, smoothing, checkpointId, errors };
  }

  /**
   * TỰ ĐỘNG 4 — Đổi tên + ĐỔ NHÃN-MÀU theo loại cảnh: phân loại (recutAnalyzeTimeline) 1 lần →
   * tái dùng engine `recut.applyTimelineColors` (giống Tách & Tái dựng): mỗi clip nhận TÊN "i·loại"
   * + NHÃN-MÀU (color label tag) theo category. Engine overwrite video-only (giữ in/out+vị-trí+audio,
   * 0 drift, windowed 40) → KHÔNG dính bug createMoveAction, KHÔNG đụng A1 sync.
   */
  async autoRenameByScene(
    params: { geminiMode?: string },
    ctx?: { signal?: AbortSignal; onProgress?: (d: number, t: number, l?: string) => void }
  ): Promise<{ renamed: number; colored: number; total: number; checkpointId: string | null; errors: string[] }> {
    const an = (await this.recutAnalyzeTimeline(
      { geminiMode: params.geminiMode ?? 'off' },
      ctx
    )) as { shots?: { label: string }[] };
    const shots = an.shots ?? [];
    if (!shots.length) {
      return { renamed: 0, colored: 0, total: 0, checkpointId: null, errors: ['Không phân loại được cảnh nào (timeline trống?)'] };
    }
    const labels = shots.map((s) => ({ label: s.label }));
    // ĐỔI TÊN + NHÃN-MÀU per-clip qua engine Recut đã verify (windowed). 1 lần classify ở trên.
    const r = (await this.recutApplyTimelineColors(labels, undefined, ctx)) as {
      colored?: number;
      named?: number;
      total?: number;
      errors?: string[];
      checkpointId?: string | null;
    };
    return {
      renamed: r?.named ?? 0,
      colored: r?.colored ?? 0,
      total: r?.total ?? shots.length,
      checkpointId: r?.checkpointId ?? null,
      errors: r?.errors ?? [],
    };
  }

  /**
   * 🚀 TỰ ĐỘNG — PIPELINE dựng-thô 1 nút. Thứ tự cứng (chống hỏng logic):
   * 1.Lọc kém(disable) → 2.Xếp cốt truyện(reorder) → 3.Đổi tên → 4.Chuyển cảnh → 5.Màu.
   * Bỏ qua bước không tích. Lỗi 1 bước → DỪNG. (Reorder TRƯỚC đổi-tên: tên theo vị
   * trí mới. Chuyển cảnh & màu SAU khi đã xếp xong.) Tái dùng các composite auto.* + color.
   */
  async autoRunRough(
    params: {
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
    ctx?: { signal?: AbortSignal; onProgress?: (d: number, t: number, l?: string) => void }
  ): Promise<{ steps: { step: string; ok: boolean; detail?: string }[]; stoppedAt: string | null; checkpointId: string | null }> {
    const steps: { step: string; ok: boolean; detail?: string }[] = [];
    let stoppedAt: string | null = null;
    const checkpointId = await this.autoCheckpoint('auto runRough');
    const TOT = 4;
    const stepCtx = (n: number, name: string) => ({
      signal: ctx?.signal,
      onProgress: (d: number, t: number, l?: string) =>
        ctx?.onProgress?.(d, t, `Bước ${n}/${TOT} · ${name}${l ? ' · ' + l : ''}`),
    });
    // Settle giữa bước (xem giải thích ở recutRunPipeline) — pipeline dội liền mạch
    // làm UXP native bất ổn; nghỉ ~2.5s/bước để Premiere hồi (mô phỏng chạy-từng-nút).
    const SETTLE_MS = 2500;
    const run = async (n: number, name: string, fn: () => Promise<unknown>): Promise<boolean> => {
      if (ctx?.signal?.aborted) {
        stoppedAt = name + ' (hủy)';
        return false;
      }
      ctx?.onProgress?.(0, 0, `Bước ${n}/${TOT} · ${name}…`);
      try {
        const r = await fn();
        steps.push({ step: name, ok: true, detail: JSON.stringify(r).slice(0, 100) });
        await new Promise((res) => setTimeout(res, SETTLE_MS));
        return true;
      } catch (e) {
        steps.push({ step: name, ok: false, detail: (e instanceof Error ? e.message : String(e)).slice(0, 120) });
        stoppedAt = name;
        return false;
      }
    };
    // 🅰️ DỰNG BẢN CẮT (1 lượt reinsert): Lọc + Tỉa + Xếp → 🅱️ TRANG TRÍ: Đổi tên → Chuyển cảnh → Màu.
    if (
      (params.filter || params.trim || params.reorder) &&
      !(await run(1, 'Dựng bản cắt', () =>
        this.autoBuildCut(
          {
            filter: params.filter,
            trim: params.trim,
            reorder: params.reorder,
            threshold: params.threshold,
            handleSec: params.handleSec,
            goal: params.goal,
          },
          stepCtx(1, 'Dựng bản cắt')
        )
      ))
    )
      return { steps, stoppedAt, checkpointId };
    if (params.rename && !(await run(2, 'Đổi tên cảnh', () => this.autoRenameByScene({ geminiMode: params.geminiMode }, stepCtx(2, 'Đổi tên cảnh')))))
      return { steps, stoppedAt, checkpointId };
    if (params.transitions && !(await run(3, 'Chuyển cảnh', () => this.autoTransitions({}, stepCtx(3, 'Chuyển cảnh')))))
      return { steps, stoppedAt, checkpointId };
    if (params.color)
      await run(4, 'Sửa màu', () => this.autoColorByScene({ look: params.colorLook, normalize: 'moderate' }, stepCtx(4, 'Sửa màu')));
    return { steps, stoppedAt, checkpointId };
  }

  // ─── context.understandClip (AI-1 — Vision) ───────────────────────────

  /**
   * AI-1 — Hiểu ngữ nghĩa 1 clip bằng Gemini Vision (Tầng 2). Trả về
   * understanding có quality_verdict + lý do (phân biệt blur-action vs
   * blur-lỗi) thay vì chỉ con số.
   */
  async understandClip(params: { clipPath: string; frames?: number }): Promise<{
    media_path: string;
    summary: string;
    scene_type: string;
    action_level: number;
    is_key_moment: boolean;
    key_moment_type: string | null;
    subjects: string[];
    blur_assessment: string;
    quality_verdict: 'keep' | 'review' | 'discard';
    quality_reason: string;
    emotion: string;
    confidence: number;
    frames_used: number;
  }> {
    if (!params.clipPath) throw new Error('clipPath required');
    const interval = params.frames ? 1.0 / params.frames : 0.33;
    return sidecarPost('/vision/understand_clip', {
      media_path: params.clipPath,
      sample_interval_sec: interval,
    });
  }

  // ─── context.activeSequenceClips (auto-connect: tự lấy clip) ──────────

  /**
   * Auto-connect — Plugin TỰ lấy clip từ sequence ĐANG MỞ (không nhập tay).
   * Trả clip kèm path tốt nhất lấy được + cờ hasFullPath (path tuyệt đối,
   * đọc được bởi sidecar AI) hay chỉ basename. UI dùng để nạp sẵn box file.
   */
  async activeSequenceClips(params: { sequenceId?: string }): Promise<{
    sequenceId: string;
    sequenceName: string;
    clips: {
      id: string;
      name: string;
      path: string;
      hasFullPath: boolean;
      kind: string;
      enabled: boolean;
      inSec: number;
      outSec: number;
      startSec: number;
    }[];
    total: number;
    withFullPath: number;
  }> {
    let sequenceId = params.sequenceId;
    let sequenceName = '';
    if (!sequenceId) {
      const seq = await this.deps.adapter.getActiveSequence();
      if (!seq) throw new Error('Không có sequence đang mở trong Premiere');
      sequenceId = seq.id;
      sequenceName = seq.name;
    }
    const clips = await this.deps.adapter.listClips(sequenceId);
    const hasSep = (p?: string): boolean => !!p && /[\\/]/.test(p);
    const out = clips.map((c) => {
      const path = c.source?.path ?? '';
      return {
        id: c.id,
        name: c.name,
        path,
        hasFullPath: hasSep(path),
        kind: c.kind,
        // Trạng thái + ranh giới THẬT để verify/hoàn tác ghi thật (C10):
        // enabled (disable/enable), in-out (trim), startSec (move).
        enabled: c.enabled,
        inSec: c.sourceRange?.start ?? 0,
        outSec: c.sourceRange?.end ?? 0,
        startSec: c.timelineRange?.start ?? 0,
      };
    });
    return {
      sequenceId,
      sequenceName,
      clips: out,
      total: out.length,
      withFullPath: out.filter((c) => c.hasFullPath).length,
    };
  }

  // ─── context.resolveFromFolders (D4 — map tên clip → path đầy đủ) ─────

  /**
   * D4 — Premiere 26 chỉ cho plugin biết TÊN clip, không cho đường dẫn đầy
   * đủ. Người dùng chỉ định các THƯ MỤC gốc (video/music/fx ở nhiều folder)
   * 1 lần → server quét đệ quy, map basename → path tuyệt đối cho clip của
   * sequence đang mở. Nhờ vậy AI đọc được file mà KHÔNG cần nhập từng path.
   */
  async resolveFromFolders(params: { folders: string[]; sequenceId?: string }): Promise<{
    resolved: { name: string; fullPath: string }[];
    unresolved: string[];
    foldersScanned: number;
    filesIndexed: number;
  }> {
    if (!params.folders?.length) throw new Error('folders required (non-empty)');
    // Index mọi file trong các thư mục (đệ quy, giới hạn để khỏi treo).
    const index = new Map<string, string>(); // basename(lower) → fullpath
    let filesIndexed = 0;
    const MAX_FILES = 200_000;
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 8 || filesIndexed >= MAX_FILES) return;
      let entries: Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return; // thư mục không đọc được → bỏ qua
      }
      for (const e of entries) {
        if (filesIndexed >= MAX_FILES) return;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          await walk(full, depth + 1);
        } else if (e.isFile()) {
          const key = e.name.toLowerCase();
          if (!index.has(key)) index.set(key, full); // ưu tiên file gặp trước
          filesIndexed++;
        }
      }
    };
    for (const f of params.folders) await walk(f, 0);

    // Lấy clip của sequence đang mở + khớp (ưu tiên đúng đuôi, bù bỏ-đuôi).
    const seqClips = await this.activeSequenceClips({ sequenceId: params.sequenceId });
    const items = [...index.entries()].map(([base, fullPath]) => ({ name: base, fullPath }));
    const idx = buildNameIndex(items);
    const { resolved, unresolved } = matchClipNames(
      seqClips.clips.map((c) => c.name),
      idx
    );
    this.deps.logger.info(
      { foldersScanned: params.folders.length, filesIndexed, resolved: resolved.length },
      'context.resolveFromFolders'
    );
    return { resolved, unresolved, foldersScanned: params.folders.length, filesIndexed };
  }

  // ─── context.resolveFromProject (PATH-FIX p.án 2 — đọc thẳng .prproj) ──

  /**
   * Đọc file `.prproj` (XML gzip) → lấy đường dẫn media TUYỆT ĐỐI cho clip của
   * sequence đang mở. Đây là nguồn ĐÚNG NHẤT (path Premiere đang dùng), không
   * cần người dùng chỉ thư mục. Điều kiện: project đã LƯU.
   */
  async resolveFromProject(params: { sequenceId?: string }): Promise<{
    resolved: { name: string; fullPath: string }[];
    unresolved: string[];
    prprojPath: string;
    mediaIndexed: number;
  }> {
    const project = await this.deps.adapter.getProject();
    const prprojPath = project.metadata.path;
    if (!prprojPath || !(prprojPath.includes('/') || prprojPath.includes('\\'))) {
      throw new Error(
        'Chưa lưu project (.prproj) hoặc không lấy được đường dẫn — hãy Lưu rồi thử lại.'
      );
    }
    const media = await readPrprojMedia(prprojPath);
    const idx = buildNameIndex(media);
    const seqClips = await this.activeSequenceClips({ sequenceId: params.sequenceId });
    const { resolved, unresolved } = matchClipNames(
      seqClips.clips.map((c) => c.name),
      idx
    );
    this.deps.logger.info(
      { prprojPath, mediaIndexed: media.length, resolved: resolved.length },
      'context.resolveFromProject'
    );
    return { resolved, unresolved, prprojPath, mediaIndexed: media.length };
  }

  // ─── context.filterBad (MOD-3 — CV prefilter → Vision subset) ─────────

  /**
   * MOD-3 — Lọc clip kém tiết kiệm: CV thô chấm HẾT clip, chỉ clip nghi
   * ngờ kém mới đẩy lên Vision (Gemini) phân xử keep/review/discard. Trả
   * thống kê chi phí (cv_scanned vs vision_calls) để minh bạch.
   */
  async filterBad(params: { clipPaths: string[]; threshold?: number; frames?: number }): Promise<{
    keep: { clip_path: string; reason: string; by: string }[];
    review: { clip_path: string; reason: string; by: string }[];
    discard: { clip_path: string; reason: string; by: string }[];
    cv_scanned: number;
    suspects: number;
    vision_calls: number;
    prefilter: unknown[];
  }> {
    if (!params.clipPaths?.length) throw new Error('clipPaths required (non-empty)');
    const interval = params.frames ? 1.0 / params.frames : 0.33;
    return sidecarPost('/vision/filter_bad', {
      clip_paths: params.clipPaths,
      threshold: params.threshold ?? 0.5,
      sample_interval_sec: interval,
    });
  }

  // ─── context.clusterClips (COST-1 — gom clip gần giống) ───────────────

  /**
   * COST-1 — Gom clip gần giống bằng perceptual hash → chỉ cần hiểu 1 đại
   * diện/cụm bằng Vision, suy ra cả cụm. Giảm số lần gọi Gemini.
   */
  async clusterClips(params: { clipPaths: string[]; maxDistance?: number }): Promise<{
    clusters: { representative: string; members: string[] }[];
    n_clips: number;
    n_clusters: number;
    reduction: number;
  }> {
    if (!params.clipPaths?.length) throw new Error('clipPaths required (non-empty)');
    return sidecarPost('/vision/cluster_clips', {
      clip_paths: params.clipPaths,
      max_distance: params.maxDistance ?? 6,
    });
  }

  // ─── fcpxml.export (B10 — Tầng 4: dựng-từ-đầu/split/marker) ─────

  /**
   * B10 — Sinh FCPXML từ timeline (clip + in/out + marker) và ghi
   * ra ~/.directorai/exports/. Cho phép những thao tác Premiere 26 UXP KHÔNG
   * ghi được; người dùng Import file này vào Premiere.
   */
  async exportFcpxml(params: {
    timeline: FcpTimeline;
    fileName?: string;
  }): Promise<{ path: string; bytes: number; clips: number }> {
    const tl = params.timeline;
    if (!tl?.clips?.length) throw new Error('timeline.clips rỗng');
    const xml = buildFcpxml(tl);
    const dir = path.join(os.homedir(), '.directorai', 'exports');
    await fs.mkdir(dir, { recursive: true });
    const safe = (params.fileName ?? tl.name ?? 'sequence')
      .replace(/[^\p{L}\p{N}._-]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    const file = path.join(dir, `${safe || 'sequence'}.fcpxml`);
    await fs.writeFile(file, xml, 'utf-8');
    this.deps.logger.info({ path: file, clips: tl.clips.length }, 'fcpxml.export written');
    return { path: file, bytes: Buffer.byteLength(xml, 'utf-8'), clips: tl.clips.length };
  }

  // ─── context.qualityReport (MOD-5 — báo cáo chất lượng) ───────────────

  /**
   * MOD-5 — Báo cáo chất lượng (read-only): gộp CV prefilter + cụm hoá →
   * bảng từng clip (composite/blur/suspect) + tóm tắt + xuất CSV/HTML ra
   * ~/.directorai/reports/. KHÔNG ghi gì lên timeline. Rẻ — không gọi Gemini.
   */
  async qualityReport(params: { clipPaths: string[]; threshold?: number }): Promise<{
    rows: {
      clip_path: string;
      composite: number;
      blur: number;
      suspect_score: number;
      is_suspect: boolean;
    }[];
    summary: { total: number; suspects: number; clusters: number; reduction: number };
    csvPath: string;
    htmlPath: string;
  }> {
    if (!params.clipPaths?.length) throw new Error('clipPaths required (non-empty)');
    const clipPaths = dedupePaths(params.clipPaths); // AN1 — khử trùng (đếm + CV đúng)
    const threshold = params.threshold ?? 0.5;
    // CV prefilter (rẻ) — không gọi Gemini.
    const pf = await sidecarPost<{
      prefilter: {
        clip_path: string;
        composite: number;
        blur: number;
        suspect_score: number;
        is_suspect: boolean;
      }[];
      suspects: number;
    }>('/vision/filter_bad', {
      clip_paths: clipPaths,
      threshold,
      sample_interval_sec: 0.33,
    });
    const cl = await this.clusterClips({ clipPaths });
    const rows = pf.prefilter ?? [];
    const summary = {
      total: clipPaths.length,
      suspects: pf.suspects ?? rows.filter((r) => r.is_suspect).length,
      clusters: cl.n_clusters,
      reduction: cl.reduction,
    };
    const { csvPath, htmlPath } = await this.writeQualityReportFiles(rows, summary);
    return { rows, summary, csvPath, htmlPath };
  }

  /** MOD-5 — Ghi báo cáo chất lượng CSV + HTML ra ~/.directorai/reports/. */
  private async writeQualityReportFiles(
    rows: {
      clip_path: string;
      composite: number;
      blur: number;
      suspect_score: number;
      is_suspect: boolean;
    }[],
    summary: { total: number; suspects: number; clusters: number; reduction: number }
  ): Promise<{ csvPath: string; htmlPath: string }> {
    const dir = path.join(os.homedir(), '.directorai', 'reports');
    await fs.mkdir(dir, { recursive: true });
    const csv = [
      'clip,composite,blur,suspect_score,is_suspect',
      ...rows.map(
        (r) =>
          `"${r.clip_path}",${r.composite},${r.blur},${r.suspect_score},${r.is_suspect ? 1 : 0}`
      ),
    ].join('\n');
    const csvPath = path.join(dir, 'quality-report.csv');
    await fs.writeFile(csvPath, csv, 'utf-8');

    const htmlRows = rows
      .map(
        (r) =>
          `<tr class="${r.is_suspect ? 'bad' : 'ok'}"><td>${r.clip_path}</td><td>${r.composite}</td><td>${r.blur}</td><td>${r.suspect_score}</td><td>${r.is_suspect ? '⚠ nghi' : '✓ tốt'}</td></tr>`
      )
      .join('\n');
    const html = `<!doctype html><html lang="vi"><head><meta charset="utf-8">
<title>Báo cáo chất lượng — DirectorAI</title>
<style>body{font-family:system-ui;margin:24px;color:#222}h1{font-size:18px}
table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:6px 8px;font-size:13px}
th{background:#f3f3f3;text-align:left}tr.bad{background:#fff2f2}tr.ok td:last-child{color:#3a3}
.sum{margin:8px 0 16px;color:#555}</style></head><body>
<h1>📊 Báo cáo chất lượng clip (DirectorAI)</h1>
<div class="sum">Tổng ${summary.total} clip · nghi kém ${summary.suspects} · cụm ${summary.clusters} (giảm ${Math.round(summary.reduction * 100)}% gọi Vision)</div>
<table><thead><tr><th>Clip</th><th>Composite</th><th>Blur</th><th>Nghi-ngờ</th><th>Đánh giá</th></tr></thead>
<tbody>${htmlRows}</tbody></table></body></html>`;
    const htmlPath = path.join(dir, 'quality-report.html');
    await fs.writeFile(htmlPath, html, 'utf-8');
    this.deps.logger.info({ csvPath, htmlPath, rows: rows.length }, 'qualityReport written');
    return { csvPath, htmlPath };
  }

  // ─── context.buildVideoMap (AI-2 — Tầng 3) ────────────────────────────

  /**
   * AI-2 — Gộp nhiều clip thành "bản đồ video" tổng: cốt truyện, phân
   * đoạn, khoảnh khắc đắt giá, clip trùng, thứ tự lắp ráp gợi ý. Mỗi clip
   * được hiểu qua AI-1 (có cache) rồi gộp bằng Gemini text. Read-only —
   * chỉ ĐỀ XUẤT, không sửa timeline.
   */
  async buildVideoMap(params: { clipPaths: string[]; goal?: string; frames?: number }): Promise<{
    video_map: {
      title_suggestion: string;
      overall_summary: string;
      story_arc: string;
      segments: {
        name: string;
        purpose: string;
        clip_paths: string[];
        description: string;
      }[];
      key_moments: {
        clip_path: string;
        type: string;
        why: string;
        suggested_emphasis: string;
      }[];
      duplicates: { clip_paths: string[]; reason: string; keep_suggestion: string }[];
      discard_candidates: string[];
      assembly_suggestion: string[];
      quality_summary: { keep: number; review: number; discard: number };
      editorial_notes: string;
      total_clips: number;
      confidence: number;
    };
    understandings: unknown[];
    errors: { clip_path: string; error: string }[];
    clips_understood: number;
    clips_failed: number;
  }> {
    if (!params.clipPaths?.length) throw new Error('clipPaths required (non-empty)');
    const interval = params.frames ? 1.0 / params.frames : 0.33;
    return sidecarPost('/vision/build_video_map', {
      clip_paths: params.clipPaths,
      goal: params.goal,
      sample_interval_sec: interval,
    });
  }

  // ─── context.buildEditPlan (AI-3 — Tầng 4) ────────────────────────────

  /**
   * AI-3 — Lập kế hoạch edit có lý do từ clip + mục tiêu. Pipeline đầy đủ:
   * hiểu clip (cache) → bản đồ video → kế hoạch. Kế hoạch CHỈ chứa thao
   * tác đã verify ghi được; double-guard phía server loại mọi bước lọt
   * lưới dùng op chưa ghi được. KHÔNG tự chạy — đi vào Tầng an toàn.
   */
  async buildEditPlan(
    params: {
      clipPaths: string[];
      goal: string;
      frames?: number;
      maxVisionClips?: number;
    } & LongformOptions
  ): Promise<EditPlanResult> {
    if (!params.clipPaths?.length) throw new Error('clipPaths required (non-empty)');
    if (!params.goal?.trim()) throw new Error('goal required');
    const clipPaths = dedupePaths(params.clipPaths); // FB2 — khử trùng
    const interval = params.frames ? 1.0 / params.frames : 0.33;
    // LF1 — chuẩn hóa structure về tên sidecar mong đợi ("3act").
    const structure = params.structure === 'three_act' ? '3act' : (params.structure ?? undefined);
    const res = await sidecarPost<EditPlanResult>('/vision/build_edit_plan', {
      clip_paths: clipPaths,
      goal: params.goal,
      sample_interval_sec: interval,
      // LF8 — cap Vision cho phim dài (400+ clip): mặc định 150, lấy mẫu đều.
      max_vision_clips: params.maxVisionClips ?? 150,
      target_duration_sec: params.targetDurationSec,
      keep_ratio: params.keepRatio,
      pacing_profile: params.pacingProfile,
      structure,
    });
    return this.guardEditPlan(res);
  }

  /**
   * A2 — Gợi ý THỨ TỰ dựng clip theo mạch phim (mở màn→dồn nén→cao trào→kết).
   * Tái dùng understand_clip (cache) nên rẻ khi đã hiểu clip trước đó. Trả về
   * thứ tự đề xuất + lý do từng clip — KHÔNG ghi gì, để panel áp vào buildEditPlan.
   */
  async suggestOrder(params: { clipPaths: string[]; goal?: string; useGemini?: boolean }): Promise<{
    order: {
      path: string;
      reason: string;
      phase: number;
      phaseVi: string;
      sceneType?: string | null;
      actionLevel: number;
      position: number;
      qualityVerdict?: string | null;
      humor?: boolean;
    }[];
    strategy: string;
    understood: number;
  }> {
    if (!params.clipPaths?.length) throw new Error('clipPaths required (non-empty)');
    const clipPaths = dedupePaths(params.clipPaths);
    const r = await sidecarPost<{
      order: {
        path: string;
        reason: string;
        phase: number;
        phase_vi: string;
        scene_type?: string | null;
        action_level: number;
        position: number;
        quality_verdict?: string | null;
        humor?: boolean;
      }[];
      strategy: string;
      understood: number;
    }>('/order/suggest', {
      clip_paths: clipPaths,
      goal: params.goal ?? null,
      use_gemini: params.useGemini !== false,
    });
    return {
      order: (r.order ?? []).map((o) => ({
        path: o.path,
        reason: o.reason,
        phase: o.phase,
        phaseVi: o.phase_vi,
        sceneType: o.scene_type ?? null,
        actionLevel: o.action_level,
        position: o.position,
        qualityVerdict: o.quality_verdict ?? null,
        humor: !!o.humor,
      })),
      strategy: r.strategy,
      understood: r.understood,
    };
  }

  /**
   * P0 ASM — KHÉP KÍN "dựng phim qua file": clip_paths → CV (tỉa lặng)
   * → ghép 1 PHIM hoàn chỉnh (Lane-B concat). Né giới hạn insert PPro26 — xuất
   * file, người dùng kéo vào timeline. Mặc định 0-token (không gọi Gemini).
   */
  async assembleAuto(params: {
    clipPaths: string[];
    outPath?: string;
    withDeadAir?: boolean;
    useNvenc?: boolean;
  }): Promise<AssembleResult> {
    const paths = dedupePaths(params.clipPaths ?? []);
    if (!paths.length) throw new Error('clipPaths required (non-empty)');
    const out = params.outPath ?? defaultFilmOut(paths[0]!);
    return sidecarPost<AssembleResult>('/assemble/auto', {
      clip_paths: paths,
      out_path: out,
      with_dead_air: params.withDeadAir ?? false,
      use_nvenc: params.useNvenc ?? true,
    });
  }

  /** P0 ASM — Ghép segment ĐÃ chỉ định (clip+trim) → 1 phim. */
  async assembleRender(params: {
    segments: { path: string; in_sec?: number; out_sec?: number }[];
    outPath?: string;
    width?: number;
    height?: number;
    fps?: number;
    useNvenc?: boolean;
  }): Promise<AssembleResult> {
    if (!params.segments?.length) throw new Error('segments required (non-empty)');
    const out = params.outPath ?? defaultFilmOut(params.segments[0]!.path);
    return sidecarPost<AssembleResult>('/assemble/render', {
      segments: params.segments,
      out_path: out,
      width: params.width ?? null,
      height: params.height ?? null,
      fps: params.fps ?? null,
      use_nvenc: params.useNvenc ?? true,
    });
  }

  /**
   * ASM-4 — Xuất TIMELINE editable (FCPXML cả-sequence) thay vì 1 MP4 phẳng.
   * clip_paths → CV (tốc độ/cắt lặng, plan_only KHÔNG render) → dựng FcpClip
   * (trim qua sourceIn/duration) → buildFcpxml → ghi .fcpxml.
   * Người dùng File▸Import vào Premiere để có timeline SỬA ĐƯỢC (né insert PPro26).
   */
  /**
   * Phase 1c — DỰNG THẲNG VÀO TIMELINE: ghép các clip vào CUỐI active sequence
   * trong Premiere (qua panel `timeline.insertClips` — đã verify LIVE). Đường ra
   * timeline-trong-Premiere (khác Lane-B xuất file).
   *  - dedupe + chuẩn-hoá forward-slash (transport WS nuốt backslash Windows).
   *  - order: 'filename' (A→Z) hoặc 'as-is' (giữ thứ tự truyền vào).
   *  - checkpoint TRƯỚC ghi (an toàn; hoàn tác = Premiere undo — per-clip API-remove
   *    bị chặn PPro26).
   * Trả per-clip + số clip trước/sau + checkpointId.
   */
  async assembleSequence(params: { clipPaths: string[]; order?: 'as-is' | 'filename' }): Promise<{
    inserted: number;
    requested: number;
    before?: number;
    after?: number;
    allInserted?: boolean;
    checkpointId: string | null;
    clips?: unknown;
  }> {
    if (!this.deps.rawPanelCall) {
      throw new Error('rawPanelCall không khả dụng (server chưa nối panel)');
    }
    // dedupe + forward-slash (sống qua JSON; so khớp panel separator-agnostic).
    let paths = dedupePaths(params.clipPaths ?? []).map((p) => p.replace(/\\/g, '/'));
    if (!paths.length) throw new Error('clipPaths required (non-empty)');
    if (params.order === 'filename') {
      paths = [...paths].sort((a, b) => {
        const an = a.split('/').pop() ?? a;
        const bn = b.split('/').pop() ?? b;
        return an.localeCompare(bn);
      });
    }
    // checkpoint TRƯỚC ghi (mốc khôi phục; undo = Ctrl-Z trong Premiere).
    let checkpointId: string | null = null;
    if (this.deps.checkpoints) {
      try {
        const seq = await this.deps.adapter.getActiveSequence();
        if (seq) {
          const snap = await this.deps.checkpoints.snapshot(this.deps.adapter, seq.id);
          checkpointId = (snap as { id?: string })?.id ?? null;
        }
      } catch (e) {
        this.deps.logger.warn({ err: String(e) }, 'assembleSequence: checkpoint lỗi (bỏ qua)');
      }
    }
    const res = await this.deps.rawPanelCall<{
      inserted?: number;
      insertedCount?: number;
      requested?: number;
      before?: number;
      after?: number;
      allInserted?: boolean;
      clips?: unknown;
      error?: string;
    }>('timeline.insertClips', { paths });
    if (res?.error) throw new Error(`panel insertClips: ${res.error}`);
    this.deps.logger.info(
      { requested: paths.length, inserted: res?.insertedCount, checkpointId },
      'timeline.assembleSequence xong'
    );
    return {
      inserted: res?.insertedCount ?? 0,
      requested: paths.length,
      before: res?.before,
      after: res?.after,
      allInserted: res?.allInserted,
      checkpointId,
      clips: res?.clips,
    };
  }

  async assembleFcpxml(params: {
    clipPaths: string[];
    withDeadAir?: boolean;
    fileName?: string;
  }): Promise<{ path: string; bytes: number; clips: number; notes?: string[] }> {
    const paths = dedupePaths(params.clipPaths ?? []);
    if (!paths.length) throw new Error('clipPaths required (non-empty)');
    interface Probe {
      duration: number;
      fps: number;
      width: number;
      height: number;
      has_audio: boolean;
    }
    const plan = await sidecarPost<{
      segments: { path: string; in_sec?: number; out_sec?: number }[];
      probes: Record<string, Probe>;
      notes?: string[];
    }>('/assemble/auto', {
      clip_paths: paths,
      out_path: 'plan_only.mp4',
      with_dead_air: params.withDeadAir ?? false,
      plan_only: true,
    });
    const segs = plan.segments ?? [];
    if (!segs.length) throw new Error('không còn clip nào sau khi lọc');
    const first = plan.probes[segs[0]!.path];
    let cursor = 0;
    const clips: FcpClip[] = segs.map((s) => {
      const pr = plan.probes[s.path] ?? {
        duration: 0,
        fps: 30,
        width: 1920,
        height: 1080,
        has_audio: true,
      };
      const inS = s.in_sec ?? 0;
      const outS = s.out_sec && s.out_sec > inS ? s.out_sec : pr.duration;
      const tlDur = Math.max(0.1, outS - inS); // độ dài on-timeline (= đoạn cắt)
      const clip: FcpClip = {
        assetPath: s.path,
        name: s.path.split(/[/\\]/).pop() ?? s.path,
        timelineStartSec: cursor,
        sourceInSec: inS,
        durationSec: tlDur,
        assetDurationSec: pr.duration, // FULL nguồn (không phải đoạn cắt) cho asset
        hasAudio: pr.has_audio,
      };
      cursor += tlDur;
      return clip;
    });
    const tl: FcpTimeline = {
      name: params.fileName ?? 'DirectorAI_timeline',
      fps: first?.fps && first.fps > 0 ? first.fps : 30,
      width: first?.width && first.width > 0 ? first.width : 1920,
      height: first?.height && first.height > 0 ? first.height : 1080,
      clips,
    };
    const res = await this.exportFcpxml({ timeline: tl, fileName: params.fileName });
    return { ...res, notes: plan.notes };
  }

  /**
   * B4 — buildEditPlan CÓ TIẾN ĐỘ per-clip + Hủy. Gọi understand_clip TỪNG clip
   * (phát progress i/N, cache theo file-hash AI-2a) rồi build_edit_plan (toàn
   * cache-hit → nhanh, ra map+plan). Không gọi Gemini Vision 2 lần (nhờ cache).
   */
  async buildEditPlanProgress(
    rawParams: unknown,
    ctx: {
      signal: AbortSignal;
      onProgress: (done: number, total: number, label?: string) => void;
    }
  ): Promise<EditPlanResult> {
    const params = (rawParams ?? {}) as {
      clipPaths: string[];
      goal: string;
      frames?: number;
      maxVisionClips?: number;
    } & LongformOptions;
    const paths = dedupePaths(params.clipPaths ?? []);
    if (!paths.length) throw new Error('clipPaths required (non-empty)');
    const interval = params.frames ? 1.0 / params.frames : 0.33;
    const cap = params.maxVisionClips ?? 150;
    // Lấy mẫu đều nếu vượt cap (khớp hành vi sidecar) để progress đúng số clip hiểu.
    const sampled =
      paths.length > cap
        ? Array.from({ length: cap }, (_, k) => paths[Math.floor((k * paths.length) / cap)]!)
        : paths;
    ctx.onProgress(0, sampled.length, `0/${sampled.length}`);
    for (let i = 0; i < sampled.length; i++) {
      if (ctx.signal.aborted) throw new Error('cancelled');
      const p = sampled[i]!;
      try {
        await sidecarPost('/vision/understand_clip', {
          media_path: p,
          sample_interval_sec: interval,
        });
      } catch (e) {
        this.deps.logger.warn(
          { clip: p, err: e instanceof Error ? e.message : String(e) },
          'buildEditPlanProgress: understand failed (bỏ qua, build_edit_plan sẽ thử lại)'
        );
      }
      ctx.onProgress(i + 1, sampled.length, `${i + 1}/${sampled.length}`);
    }
    if (ctx.signal.aborted) throw new Error('cancelled');
    // Understand đã cache → build_edit_plan tái dùng (map + plan), không Vision lại.
    return this.buildEditPlan(params);
  }

  /**
   * Double-guard: loại mọi step dùng thao tác CHƯA verify ghi được
   * (split/insert/marker…), kể cả khi sidecar bỏ sót. Step bị loại
   * chuyển sang out_of_scope. Đây là lằn ranh an toàn cuối cùng trước khi
   * kế hoạch chạm tới timeline.
   */
  private guardEditPlan(res: EditPlanResult): EditPlanResult {
    const plan = res?.edit_plan;
    if (!plan || !Array.isArray(plan.steps)) return res;
    const kept: EditPlanStep[] = [];
    let rejected = 0;
    for (const s of plan.steps) {
      const action = String(s?.action ?? '').toLowerCase();
      if ((SAFE_PLAN_ACTIONS as readonly string[]).includes(action)) {
        kept.push({ ...s, action: action as EditPlanStep['action'], reversible: true });
      } else {
        rejected += 1;
        plan.out_of_scope = plan.out_of_scope ?? [];
        plan.out_of_scope.push({
          want: `${s?.action} trên ${s?.target_path ?? '?'}`,
          needs: 'FCPXML (Premiere 26 chưa cho plugin ghi)',
          why: s?.reason ?? '',
        });
        this.deps.logger.warn(
          { action: s?.action, target: s?.target_path },
          'editPlan.guard rejected unsafe step'
        );
      }
    }
    plan.steps = kept;
    plan.requires_preview = true;
    plan.rejected_unsafe_steps = (plan.rejected_unsafe_steps ?? 0) + rejected;
    return res;
  }

  // ─── safe.previewPlan (SAFE-1a — Tầng an toàn, CHỈ ĐỌC) ────────────────

  /**
   * SAFE-1a — Xem trước kế hoạch trên timeline THẬT mà KHÔNG ghi gì. Khớp
   * media_path → clipId thật, mô tả từng bước người-đọc-được, đánh dấu bước
   * nào tìm được clip / ghi được. Đây là cổng bắt buộc trước khi áp dụng.
   *
   * Nhận sẵn `editPlan`, hoặc tự dựng từ `clipPaths + goal`.
   */
  async previewPlan(
    params: {
      sequenceId?: string;
      editPlan?: EditPlan;
      clipPaths?: string[];
      goal?: string;
      frames?: number;
    } & LongformOptions
  ): Promise<PlanPreview & { plan: EditPlan }> {
    // 1) Lấy kế hoạch (qua guard an toàn).
    let plan = params.editPlan;
    if (!plan) {
      if (!params.clipPaths?.length || !params.goal?.trim()) {
        throw new Error('previewPlan: cần editPlan, hoặc (clipPaths + goal)');
      }
      const built = await this.buildEditPlan({
        clipPaths: params.clipPaths,
        goal: params.goal,
        frames: params.frames,
        targetDurationSec: params.targetDurationSec,
        keepRatio: params.keepRatio,
        pacingProfile: params.pacingProfile,
        structure: params.structure,
      });
      plan = built.edit_plan;
    } else {
      // editPlan truyền vào cũng phải qua guard.
      plan = this.guardEditPlan({
        edit_plan: plan,
        video_map: null,
        clips_understood: 0,
        clips_failed: 0,
        errors: [],
      }).edit_plan;
    }

    // 2) Xác định sequence + lấy clip thật.
    let sequenceId = params.sequenceId;
    if (!sequenceId) {
      const seq = await this.deps.adapter.getActiveSequence();
      if (!seq) throw new Error('previewPlan: không có sequence đang mở');
      sequenceId = seq.id;
    }
    const clips = await this.deps.adapter.listClips(sequenceId);

    // 3) Khớp + sinh preview (thuần, không ghi).
    const preview = resolvePlan(plan, clips, sequenceId);
    this.deps.logger.info(
      {
        sequenceId,
        total: preview.totalSteps,
        resolved: preview.resolvedCount,
        executable: preview.executableCount,
      },
      'safe.previewPlan resolved'
    );
    return { ...preview, plan };
  }

  // ─── safe.applyPlan (SAFE-1c — GHI THẬT có kiểm soát) ──────────────────

  /**
   * SAFE-1c/SAFE-2 — Áp dụng kế hoạch lên timeline thật, có cổng duyệt +
   * checkpoint tự động + chế độ báo-cáo.
   *
   * Quy trình: preview (SAFE-1a) → CỔNG DUYỆT (ghi thật cần approved=true)
   * → CHECKPOINT tự động (SAFE-2, trước khi ghi) → executor ghi qua Track A.
   *
   * - `dryRun: true` → mô phỏng, KHÔNG ghi (mặc định khi chưa duyệt).
   * - `reportOnly: true` → ép dry-run + xuất kế hoạch ra file báo cáo.
   * - Ghi thật cần `approved: true`; nếu không sẽ tự hạ dry-run + báo.
   */
  async applyPlan(
    params: {
      sequenceId?: string;
      editPlan?: EditPlan;
      clipPaths?: string[];
      goal?: string;
      frames?: number;
      dryRun?: boolean;
      approved?: boolean;
      reportOnly?: boolean;
    } & LongformOptions
  ): Promise<
    ApplyResult & {
      plan: EditPlan;
      requiredApproval: boolean;
      approvalNote?: string;
      checkpointId?: string;
      reportPath?: string;
    }
  > {
    const preview = await this.previewPlan({
      sequenceId: params.sequenceId,
      editPlan: params.editPlan,
      clipPaths: params.clipPaths,
      goal: params.goal,
      frames: params.frames,
      targetDurationSec: params.targetDurationSec,
      keepRatio: params.keepRatio,
      pacingProfile: params.pacingProfile,
      structure: params.structure,
    });

    // CỔNG DUYỆT: ghi thật chỉ khi dryRun=false, approved=true, KHÔNG reportOnly.
    const wantWrite = params.dryRun === false && params.reportOnly !== true;
    const approved = params.approved === true;
    const effectiveDryRun = !(wantWrite && approved);
    const approvalNote =
      wantWrite && !approved
        ? 'Cần approved=true để ghi thật — đã tự hạ về dry-run để bạn xem trước.'
        : undefined;

    // SAFE-2 — CHECKPOINT tự động NGAY TRƯỚC khi ghi thật.
    // LƯU Ý: checkpoint chỉ lưu metadata sequence (audit + crash-recovery
    // panel), KHÔNG tự khôi phục timeline — hoàn tác thật là Ctrl-Z trong
    // Premiere (mỗi bước = 1 undo step).
    let checkpointId: string | undefined;
    if (!effectiveDryRun && !this.deps.checkpoints) {
      // Ghi thật mà KHÔNG có kho checkpoint → cảnh báo rõ (không ghi lén).
      this.deps.logger.warn(
        { sequenceId: preview.sequenceId },
        'safe.applyPlan GHI THẬT mà KHÔNG có checkpoint store — chỉ dựa vào Undo'
      );
    }
    if (!effectiveDryRun && this.deps.checkpoints) {
      try {
        const cp = await this.deps.checkpoints.snapshot(
          this.deps.adapter,
          `safe.applyPlan ${preview.plan.goal_understanding?.slice(0, 40) ?? ''}`.trim()
        );
        checkpointId = cp.id;
        this.deps.logger.info({ checkpointId, label: cp.label }, 'safe.applyPlan checkpoint taken');
      } catch (e) {
        // Không ghi nếu checkpoint thất bại — an toàn là trên hết.
        const msg = e instanceof Error ? e.message : String(e);
        this.deps.logger.warn({ err: msg }, 'safe.applyPlan checkpoint failed — abort write');
        throw new Error(`Không tạo được checkpoint trước khi ghi → huỷ để an toàn: ${msg}`, {
          cause: e,
        });
      }
    }

    const result = await applyResolvedPlan(this.deps.adapter, preview, {
      dryRun: effectiveDryRun,
      logger: this.deps.logger,
    });

    // SAFE-2 — Chế độ báo-cáo: xuất kế hoạch + preview ra file.
    let reportPath: string | undefined;
    if (params.reportOnly === true) {
      reportPath = await this.writePlanReport(preview, result);
    }

    this.deps.logger.info(
      {
        sequenceId: result.sequenceId,
        dryRun: result.dryRun,
        applied: result.applied,
        failed: result.failed,
        deferred: result.deferred,
        skipped: result.skipped,
        checkpointId,
        reportPath,
      },
      'safe.applyPlan done'
    );

    return {
      ...result,
      plan: preview.plan,
      requiredApproval: wantWrite,
      approvalNote,
      checkpointId,
      reportPath,
    };
  }

  /** SAFE-2 — Ghi báo cáo kế hoạch (JSON) ra ~/.directorai/reports/. */
  private async writePlanReport(
    preview: PlanPreview & { plan: EditPlan },
    result: ApplyResult
  ): Promise<string> {
    const dir = path.join(os.homedir(), '.directorai', 'reports');
    await fs.mkdir(dir, { recursive: true });
    // Tên file ổn định theo nội dung (không dùng Date.now để dễ test/diff).
    const safe = (preview.plan.goal_understanding ?? 'plan')
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .slice(0, 40)
      .replace(/^-+|-+$/g, '');
    const file = path.join(dir, `report-${safe || 'plan'}.json`);
    const report = {
      sequenceId: preview.sequenceId,
      goal_understanding: preview.plan.goal_understanding,
      strategy: preview.plan.strategy,
      counts: {
        total: result.total,
        applied: result.applied,
        deferred: result.deferred,
        skipped: result.skipped,
        failed: result.failed,
        dryRun: result.dryRunCount,
      },
      steps: result.results,
      out_of_scope: preview.plan.out_of_scope,
    };
    await fs.writeFile(file, JSON.stringify(report, null, 2), 'utf-8');
    this.deps.logger.info({ reportPath: file }, 'safe.applyPlan report written');
    return file;
  }

  // ─── context.classifyScene ────────────────────────────────────────────

  /**
   * F6 — Heuristic scene class + aesthetic-lite score for one clip.
   * Calls sidecar /scenes/classify. Returns the same shape as the
   * Python `SceneClassResult.to_dict()`.
   */
  async classifyScene(params: { clipPath: string }): Promise<{
    media_path: string;
    sample_count: number;
    motion_score: number;
    brightness: number;
    contrast: number;
    edge_density: number;
    aesthetic: number;
    scene_class: 'landscape' | 'closeup' | 'action' | 'dialog' | 'static' | 'lowlight';
  }> {
    if (!params.clipPath) throw new Error('clipPath required');
    return sidecarPost('/scenes/classify', {
      media_path: params.clipPath,
      sample_interval_sec: 0.15,
    });
  }

  // ─── context.listEffects ──────────────────────────────────────────────

  /**
   * P2-1 — List every effect/transition/color preset in the catalog so
   * the LLM can choose a valid `matchName` for `effect.apply` /
   * `transition.apply`. Optional `category` filter ('transition',
   * 'color', 'zoom', 'text'…).
   */
  listEffects(params: { category?: string }): {
    count: number;
    effects: {
      key: string;
      matchName: string;
      displayName: string;
      category: string;
      description: string;
    }[];
  } {
    const filtered = params.category
      ? EFFECT_PRESETS.filter((e) => e.category === params.category)
      : EFFECT_PRESETS;
    return {
      count: filtered.length,
      effects: filtered.map((e) => ({
        key: e.key,
        matchName: e.matchName,
        displayName: e.displayName,
        category: e.category,
        description: e.description,
      })),
    };
  }

  // ─── context.analyzeColor ─────────────────────────────────────────────

  /** Wrapper around sidecar /color/analyze — returns mood + warmth +
   *  dominant colors for the LLM to reason about per-clip looks. */
  async analyzeColor(params: { clipPath: string; inSec?: number; outSec?: number }): Promise<{
    media_path: string;
    sample_count: number;
    mood: 'warm' | 'cool' | 'neutral' | 'dark' | 'bright';
    brightness: number;
    saturation: number;
    contrast: number;
    warmth: number;
    tint: number;
    shadow: number;
    highlight: number;
    black: number;
    white: number;
    dominants: { r: number; g: number; b: number; fraction: number }[];
  }> {
    if (!params.clipPath) throw new Error('clipPath required');
    // in/out (giây nguồn) → sidecar đo ĐÚNG đoạn mảnh, không đo cả file.
    const range =
      params.outSec && params.outSec > (params.inSec ?? 0)
        ? { in_sec: params.inSec ?? 0, out_sec: params.outSec }
        : {};
    return sidecarPost('/color/analyze', {
      media_path: params.clipPath,
      sample_interval_sec: 0.2,
      ...range,
    });
  }

  // ─── context.scanClips ────────────────────────────────────────────────

  /**
   * P1-1 — Read all clips and optionally rank by visual quality.
   *
   * If `rankByQuality: true` is passed, the sidecar /vision/analyze_clip
   * endpoint scores each clip's blur/exposure/focus/framing composite,
   * and the result is sorted desc by score. Otherwise just lists clips.
   * `topN` (default no limit) trims the result for rough-cut workflows.
   */
  async scanClips(params: {
    sequenceId?: string;
    rankByQuality?: boolean;
    topN?: number;
    sampleCount?: number;
  }): Promise<{
    count: number;
    ranked: boolean;
    clips: {
      id: string;
      name: string;
      path: string;
      durationSec: number;
      quality?: number;
    }[];
  }> {
    const seqId = params.sequenceId ?? (await this.deps.adapter.getActiveSequence())?.id;
    if (!seqId) throw new Error('No active sequence');
    const clips = await this.deps.adapter.listClips(seqId);

    interface Out {
      id: string;
      name: string;
      path: string;
      durationSec: number;
      quality?: number;
    }

    const summary: Out[] = clips.map((c) => ({
      id: c.id,
      name: c.name,
      path: c.source?.path ?? '',
      durationSec: c.timelineRange.end - c.timelineRange.start,
    }));

    if (!params.rankByQuality) {
      const out = typeof params.topN === 'number' ? summary.slice(0, params.topN) : summary;
      return { count: summary.length, ranked: false, clips: out };
    }

    const sampleCount = params.sampleCount ?? 5;
    let scored = 0;
    for (const c of summary) {
      if (!c.path) continue;
      try {
        const r = await sidecarPost<SidecarAnalyzeClip>('/vision/analyze_clip', {
          path: c.path,
          sample_count: sampleCount,
        });
        c.quality = r.quality.composite;
        scored++;
      } catch (e) {
        this.deps.logger.debug(
          { clipId: c.id, error: e instanceof Error ? e.message : String(e) },
          'scanClips score skip'
        );
      }
    }
    summary.sort((a, b) => (b.quality ?? -1) - (a.quality ?? -1));
    this.deps.logger.info({ total: summary.length, scored }, 'context.scanClips ranked by quality');
    const out = typeof params.topN === 'number' ? summary.slice(0, params.topN) : summary;
    return { count: summary.length, ranked: true, clips: out };
  }

  // ─── context.scoreQuality ─────────────────────────────────────────────

  /** Score blur/exposure/focus/framing for either one clip (clipId) or
   *  every clip in a sequence (sequenceId). Calls the Python sidecar. */
  async scoreQuality(params: {
    sequenceId?: string;
    clipId?: string;
    sampleCount?: number;
  }): Promise<{
    scored: number;
    failed: number;
    results: {
      clipId: string;
      path: string;
      composite: number;
      blur: number;
      exposure: number;
      focus: number;
      framing: number;
    }[];
  }> {
    let clipsToScore: Clip[] = [];
    if (params.clipId) {
      const c = await this.deps.adapter.getClip(params.clipId);
      if (c) clipsToScore = [c];
    } else {
      const seqId = params.sequenceId ?? (await this.deps.adapter.getActiveSequence())?.id;
      if (!seqId) throw new Error('No active sequence');
      clipsToScore = [...(await this.deps.adapter.listClips(seqId))];
    }
    const sampleCount = params.sampleCount ?? 5;
    const results: Awaited<ReturnType<CompositeTools['scoreQuality']>>['results'] = [];
    let failed = 0;
    for (const clip of clipsToScore) {
      const path = clip.source?.path;
      if (!path) {
        failed++;
        continue;
      }
      try {
        const r = await sidecarPost<SidecarAnalyzeClip>('/vision/analyze_clip', {
          path,
          sample_count: sampleCount,
        });
        results.push({
          clipId: clip.id,
          path,
          composite: r.quality.composite,
          blur: r.quality.blur,
          exposure: r.quality.exposure,
          focus: r.quality.focus,
          framing: r.quality.framing,
        });
      } catch (e) {
        this.deps.logger.warn(
          { clipId: clip.id, error: e instanceof Error ? e.message : String(e) },
          'scoreQuality failed for clip'
        );
        failed++;
      }
    }
    this.deps.logger.info(
      { scored: results.length, failed, total: clipsToScore.length },
      'context.scoreQuality complete'
    );
    return { scored: results.length, failed, results };
  }

  // ─── context.detectBeats ──────────────────────────────────────────────

  async detectBeats(params: { audioPath: string }): Promise<SidecarBeats> {
    if (!params.audioPath) throw new Error('audioPath required');
    const r = await sidecarPost<{ tempo_bpm: number; beats_sec: number[] }>('/beats', {
      media_path: params.audioPath,
    });
    this.deps.logger.info(
      { tempo: r.tempo_bpm, beats: r.beats_sec.length },
      'context.detectBeats complete'
    );
    return r;
  }

  // ─── context.detectSilences ───────────────────────────────────────────

  async detectSilences(params: {
    audioPath: string;
  }): Promise<{ silences: { start: number; end: number }[] }> {
    if (!params.audioPath) throw new Error('audioPath required');
    // P1-2 — real /audio/silences endpoint now exists in the sidecar
    // (modules/silences.py), backed by audio_analyze.detect_silences.
    const r = await sidecarPost<{
      media_path: string;
      silences: { start: number; end: number }[];
    }>('/audio/silences', {
      media_path: params.audioPath,
    });
    this.deps.logger.info(
      { count: r.silences.length, media: r.media_path },
      'context.detectSilences complete'
    );
    return { silences: r.silences };
  }

  // ─── context.planDeadAir (LF4 — cắt dead-air → EditPlan) ──────────────

  /**
   * LF4 — Sinh kế hoạch cắt dead-air/khoảng lặng đầu-cuối từng clip. Trả về
   * một EditPlan (chỉ chứa trim/disable — safe ops) để cắm thẳng vào luồng
   * an toàn: `safe.previewPlan({editPlan})` → duyệt → `safe.applyPlan`.
   *
   * Đây là việc dựng phim dài hay làm nhất: bỏ "khoảng chết" (chờ/nạp đạn)
   * ở rìa clip mà KHÔNG cần người dùng nghe lại từng clip.
   */
  async planDeadAir(params: {
    clipPaths: string[];
    minSilenceSec?: number;
    keepPaddingSec?: number;
    thresholdDb?: number;
  }): Promise<
    EditPlanResult & {
      total_trims: number;
      total_disables: number;
      estimated_saved_sec: number;
    }
  > {
    if (!params.clipPaths?.length) throw new Error('clipPaths required (non-empty)');
    const clipPaths = dedupePaths(params.clipPaths); // FB2 — khử trùng
    const r = await sidecarPost<{
      steps: EditPlanStep[];
      analyzed: number;
      errors: { clip_path: string; error: string }[];
      total_trims: number;
      total_disables: number;
      estimated_saved_sec: number;
    }>('/audio/dead_air', {
      clip_paths: clipPaths,
      min_silence_sec: params.minSilenceSec ?? 1.0,
      keep_padding_sec: params.keepPaddingSec ?? 0.25,
      threshold_db: params.thresholdDb ?? -40.0,
    });

    const mins = Math.floor(r.estimated_saved_sec / 60);
    const secs = Math.round(r.estimated_saved_sec % 60);
    const savedLabel = mins ? `${mins} phút ${secs} giây` : `${secs} giây`;
    const edit_plan: EditPlan = {
      goal_understanding: 'Cắt khoảng lặng/dead-air ở đầu-cuối từng clip.',
      strategy:
        `Phân tích ${r.analyzed} clip → tỉa ${r.total_trims} clip + ẩn ` +
        `${r.total_disables} clip im lặng. Ước tính bỏ ~${savedLabel} thời lượng chết.`,
      steps: r.steps,
      out_of_scope: [],
      estimated_impact: `Giảm ~${savedLabel} dead-air, giữ phần có tiếng/hành động.`,
      requires_preview: true,
      confidence: 0.7,
    };
    // Đi qua guard (steps đã chỉ là trim/disable — guard là lằn an toàn cuối).
    const guarded = this.guardEditPlan({
      edit_plan,
      video_map: null,
      clips_understood: r.analyzed,
      clips_failed: r.errors.length,
      errors: r.errors,
    });
    this.deps.logger.info(
      {
        analyzed: r.analyzed,
        trims: r.total_trims,
        disables: r.total_disables,
        savedSec: r.estimated_saved_sec,
      },
      'context.planDeadAir complete'
    );
    return {
      ...guarded,
      total_trims: r.total_trims,
      total_disables: r.total_disables,
      estimated_saved_sec: r.estimated_saved_sec,
    };
  }

  // ─── timeline.cutOnBeats ──────────────────────────────────────────────

  /**
   * P1-3 — Cut the sequence at each beat time.
   *
   * Without `clipId`, walks the V1 clip list and finds the clip whose
   * timeline range contains each beat (so a single 60s music track laid
   * across many video clips still cuts the *right* clip at every beat).
   * With `clipId`, scopes the cuts to that one clip.
   */
  async cutOnBeats(params: { sequenceId: string; beats: number[]; clipId?: string }): Promise<{
    cuts: number;
    skipped: number;
    details: { beatSec: number; clipId?: string; ok: boolean; reason?: string }[];
  }> {
    if (!params.beats?.length) throw new Error('beats array required');

    // Pre-load the sequence's clip list once when caller didn't pin a clip.
    let clipsOnSeq: Clip[] = [];
    if (!params.clipId) {
      clipsOnSeq = [...(await this.deps.adapter.listClips(params.sequenceId))]
        // Only video clips are relevant for visual cuts. Audio cuts go via
        // adapter.cutClip on the audio track when needed — out of scope here.
        .filter((c) => c.kind === 'video')
        .sort((a, b) => a.timelineRange.start - b.timelineRange.start);
    }

    let cuts = 0;
    let skipped = 0;
    const details: { beatSec: number; clipId?: string; ok: boolean; reason?: string }[] = [];

    for (const beatSec of params.beats) {
      // Locate the target clip: explicit override OR clip-under-beat.
      let targetClipId = params.clipId;
      let targetClip: Clip | undefined;
      if (!targetClipId) {
        targetClip = clipsOnSeq.find(
          (c) => c.timelineRange.start <= beatSec && beatSec < c.timelineRange.end
        );
        targetClipId = targetClip?.id;
      }
      if (!targetClipId) {
        skipped++;
        details.push({ beatSec, ok: false, reason: 'no clip at beat' });
        continue;
      }
      // Refuse cuts within 1 frame of either edge — Premiere rejects those
      // and they'd just thrash. 0.04s ≈ 1 frame @25fps, conservative.
      if (targetClip) {
        const eps = 0.04;
        if (
          beatSec <= targetClip.timelineRange.start + eps ||
          beatSec >= targetClip.timelineRange.end - eps
        ) {
          skipped++;
          details.push({ beatSec, clipId: targetClipId, ok: false, reason: 'edge of clip' });
          continue;
        }
      }
      try {
        await this.deps.adapter.cutClip({
          clipId: targetClipId,
          at: beatSec as never,
        });
        cuts++;
        details.push({ beatSec, clipId: targetClipId, ok: true });
      } catch (e) {
        skipped++;
        const msg = e instanceof Error ? e.message : String(e);
        details.push({ beatSec, clipId: targetClipId, ok: false, reason: msg });
        this.deps.logger.debug({ beatSec, error: msg }, 'cutOnBeats skip');
      }
    }

    this.deps.logger.info(
      { beats: params.beats.length, cuts, skipped },
      'timeline.cutOnBeats complete'
    );
    return { cuts, skipped, details };
  }

  // ─── color.applyLookByScene ───────────────────────────────────────────

  /**
   * P2-2 — Per-clip color grade.
   *
   * For each clip on the sequence: hit sidecar /color/analyze to get
   * mood, then `pickColorPresetForMood` returns a preset key, then
   * `adapter.applyColorPreset` writes it. `defaultPreset` is used when
   * analysis fails for a clip.
   */
  async applyLookByScene(params: {
    sequenceId?: string;
    defaultPreset?: string;
    sampleCount?: number;
  }): Promise<{
    graded: number;
    skipped: number;
    details: { clipId: string; preset?: string; mood?: string; ok: boolean; reason?: string }[];
  }> {
    const seqId = params.sequenceId ?? (await this.deps.adapter.getActiveSequence())?.id;
    if (!seqId) throw new Error('No active sequence');
    const clips = (await this.deps.adapter.listClips(seqId)).filter((c) => c.kind === 'video');

    const defaultPreset = params.defaultPreset ?? 'teal_orange';
    let graded = 0;
    let skipped = 0;
    const details: {
      clipId: string;
      preset?: string;
      mood?: string;
      ok: boolean;
      reason?: string;
    }[] = [];

    for (const clip of clips) {
      const path = clip.source?.path;
      if (!path) {
        skipped++;
        details.push({ clipId: clip.id, ok: false, reason: 'no media path' });
        continue;
      }
      let preset = defaultPreset;
      let mood: string | undefined;
      try {
        const analysis = await this.analyzeColor({ clipPath: path });
        mood = analysis.mood;
        preset = pickColorPresetForMood(mood as 'warm' | 'cool' | 'neutral' | 'dark' | 'bright');
      } catch (e) {
        this.deps.logger.debug(
          { clipId: clip.id, error: e instanceof Error ? e.message : String(e) },
          'applyLookByScene analyze fallback'
        );
      }
      try {
        await this.deps.adapter.applyColorPreset(clip.id, preset);
        graded++;
        details.push({ clipId: clip.id, preset, mood, ok: true });
      } catch (e) {
        skipped++;
        details.push({
          clipId: clip.id,
          preset,
          mood,
          ok: false,
          reason: e instanceof Error ? e.message : String(e),
        });
      }
    }
    this.deps.logger.info(
      { total: clips.length, graded, skipped },
      'color.applyLookByScene complete'
    );
    return { graded, skipped, details };
  }

  /**
   * Sửa màu từng cảnh (nâng cấp) — người dùng CHỌN look + cường độ. look='auto'
   * → phân tích CV mỗi cảnh tự chọn look hợp mood. dryRun → preview (cảnh→9
   * thông số sẽ ghi), không ghi. Ghi → setColorParams (Lumetri thật) rồi
   * getColorParams đọc-lại để VERIFY chính xác. Undo = Ctrl-Z trong Premiere.
   */
  async applyLook(params: {
    sequenceId?: string;
    look?: string; // key trong COLOR_LOOKS, hoặc 'auto'
    intensity?: number; // 0..100, mặc định 100
    dryRun?: boolean;
    verify?: boolean; // đọc-lại sau ghi (mặc định true)
  }): Promise<{
    dryRun: boolean;
    look: string;
    intensity: number;
    total: number;
    applied: number;
    failed: number;
    details: {
      clipId: string;
      name?: string;
      look: string;
      mood?: string;
      params: Record<string, number>;
      ok: boolean;
      verified?: boolean;
      reason?: string;
    }[];
  }> {
    const seqId = params.sequenceId ?? (await this.deps.adapter.getActiveSequence())?.id;
    if (!seqId) throw new Error('No active sequence');
    const lookId = params.look ?? 'teal_orange';
    const intensity = Math.min(100, Math.max(0, params.intensity ?? 100));
    const dryRun = params.dryRun !== false ? params.dryRun === true : false;
    const verify = params.verify !== false;
    const isAuto = lookId === 'auto';
    if (!isAuto && !getColorLook(lookId)) {
      throw new Error(
        `Look không hợp lệ: "${lookId}". Hợp lệ: ${COLOR_LOOKS.map((l) => l.id).join(', ')}`
      );
    }
    const clips = (await this.deps.adapter.listClips(seqId)).filter((c) => c.kind === 'video');
    let applied = 0;
    let failed = 0;
    const details: {
      clipId: string;
      name?: string;
      look: string;
      mood?: string;
      params: Record<string, number>;
      ok: boolean;
      verified?: boolean;
      reason?: string;
    }[] = [];

    for (const clip of clips) {
      const path = clip.source?.path;
      let chosen = lookId;
      let mood: string | undefined;
      if (isAuto && path) {
        try {
          const a = await this.analyzeColor({ clipPath: path });
          mood = a.mood;
          chosen = pickColorPresetForMood(mood as 'warm' | 'cool' | 'neutral' | 'dark' | 'bright');
        } catch {
          chosen = 'teal_orange';
        }
      } else if (isAuto && !path) {
        chosen = 'teal_orange';
      }
      const recipe = getScaledLook(chosen, intensity) ?? {};
      const pmap = recipe as Record<string, number>;
      if (dryRun) {
        details.push({
          clipId: clip.id,
          name: clip.name,
          look: chosen,
          mood,
          params: pmap,
          ok: true,
        });
        continue;
      }
      try {
        await this.deps.adapter.setColorParams({ clipId: clip.id, ...recipe });
        let verified: boolean | undefined;
        if (verify) {
          const read = await this.deps.adapter.getColorParams(clip.id);
          verified = read.hasLumetri && Object.keys(read.params).length > 0;
        }
        applied++;
        details.push({
          clipId: clip.id,
          name: clip.name,
          look: chosen,
          mood,
          params: pmap,
          ok: true,
          verified,
        });
      } catch (e) {
        failed++;
        details.push({
          clipId: clip.id,
          name: clip.name,
          look: chosen,
          mood,
          params: pmap,
          ok: false,
          reason: e instanceof Error ? e.message : String(e),
        });
      }
    }
    this.deps.logger.info(
      { seqId, look: lookId, intensity, dryRun, total: clips.length, applied, failed },
      'color.applyLook complete'
    );
    return {
      dryRun: !!dryRun,
      look: lookId,
      intensity,
      total: clips.length,
      applied,
      failed,
      details,
    };
  }
}
