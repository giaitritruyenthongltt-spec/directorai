import { AdapterError, NotFoundError } from '@directorai/shared';
import { getLumetriRecipe, LUMETRI_PRESET_KEYS } from '@directorai/effect-library';

/**
 * A.1 (Track A debt) — resolve which MOGRT template to use.
 *
 * Order: explicit override → DIRECTORAI_MOGRT_TEMPLATE env → null.
 * The actual "ship a default-caption.mogrt with the CCX bundle" is
 * an owner-completed asset (see press/screenshots.md tracking).
 * Without any of the three, callers should throw with the
 * actionable error built above.
 */
function resolveMogrtTemplatePath(override?: string): string | null {
  if (override && override.length > 0) return override;
  const fromEnv =
    typeof process !== 'undefined' ? process.env?.DIRECTORAI_MOGRT_TEMPLATE : undefined;
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  return null;
}

/**
 * C2 — Map tên chuyển cảnh thân thiện → matchName ADBE hợp lệ trên Premiere
 * 26 (lấy từ getVideoTransitionMatchNames() đã introspect). Nếu đã là tên
 * ADBE/AE thì giữ nguyên.
 */
export function mapTransitionMatchName(kind: string): string {
  const k = (kind ?? '').trim();
  if (/^(ADBE|AE\.)/i.test(k)) return k; // đã là matchName thật
  const m = k.toLowerCase();
  if (/dip.*black/.test(m)) return 'AE.ADBE Dip To Black';
  if (/dip.*white/.test(m)) return 'AE.ADBE Dip To White';
  if (/film.*dissolve/.test(m)) return 'ADBE Film Dissolve';
  if (/dissolve|cross|fade/.test(m)) return 'ADBE Additive Dissolve';
  if (/wipe/.test(m)) return 'ADBE Wipe';
  if (/push/.test(m)) return 'ADBE Push';
  if (/slide/.test(m)) return 'ADBE Slide';
  if (/zoom/.test(m)) return 'ADBE Cross Zoom';
  if (/page/.test(m)) return 'ADBE Page Turn';
  // "Cut" = không transition → vẫn trả 1 dissolve ngắn an toàn (caller quyết
  // định bỏ qua nếu kind==='cut').
  return 'ADBE Additive Dissolve';
}
import {
  seconds,
  type Project,
  type Sequence,
  type Clip,
  type Track,
  type Effect,
  type Marker,
} from '@directorai/core';
import type {
  IPremiereAdapter,
  ApplyEffectInput,
  AddMarkerInput,
  CutClipInput,
  TrimClipInput,
  MoveClipInput,
  ImportFileInput,
  ExportInput,
  KeyframeInput,
  ColorParamsInput,
  EffectParamsInput,
  ColorReadResult,
  AudioGainInput,
  AudioFadeInput,
  TextOverlayInput,
  TransitionInput,
} from './types.js';
import {
  requirePProModule,
  type PProModule,
  type PProProject,
  type PProSequence,
  type PProTrack,
  type PProTrackItem,
  type PProCompoundAction,
  type PProAction,
  type TickTime,
  type PPro26Markers,
  type PPro26Marker,
} from './uxp-ppro.js';
import {
  translateSequence,
  translateTrackItem,
  translateComponent,
  translatePPro26Marker,
  tickToSeconds,
  stringifyGuid,
  getClipTrackItems,
  matchesSyntheticTrackItemId,
  syntheticTrackItemId,
} from './uxp-translate.js';

/**
 * Real adapter — runs INSIDE the UXP plugin context (Premiere Pro 2024+).
 *
 * All mutating operations are wrapped in `project.lockedAccess` so the
 * NLE renders a single undo step per logical operation. Read operations
 * are direct awaits.
 *
 * If `premierepro` is not available at construction (we're not in UXP),
 * the constructor throws AdapterError. Use the factory or MockAdapter
 * in Node-only contexts.
 */
/** PPro26 — VideoComponentChain dùng ACTION-MODEL (introspect thật). */
interface ChainAM {
  getComponentCount?: () => Promise<number>;
  getComponentAtIndex?: (i: number) => Promise<unknown>;
  createAppendComponentAction?: (c: unknown) => PProAction;
  createRemoveComponentAction?: (c: unknown) => PProAction;
}
interface CompAM {
  getMatchName?: () => Promise<string>;
  getDisplayName?: () => Promise<string>;
  getParamCount?: () => Promise<number>;
  getParam?: (i: number) => Promise<unknown>;
}
interface ParamAM {
  displayName?: string;
  getStartValue?: () => Promise<unknown> | unknown;
  createKeyframe?: (v: number) => Promise<unknown> | unknown;
  createSetValueAction?: (kf: unknown) => PProAction;
  createAddKeyframeAction?: (kf: unknown) => PProAction;
}

/** PPro26 — Keyframe value: số nằm ở `.value` (đôi khi lồng 1 cấp). */
function kfNumber(v: unknown): number {
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object') {
    const inner = (v as { value?: unknown }).value;
    if (typeof inner === 'number') return inner;
    if (inner && typeof inner === 'object') {
      const i2 = (inner as { value?: unknown }).value;
      if (typeof i2 === 'number') return i2;
    }
  }
  return 0;
}
export class UXPPremiereAdapter implements IPremiereAdapter {
  readonly kind = 'uxp' as const;

  private readonly ppro: PProModule;

  constructor() {
    this.ppro = requirePProModule();
  }

  /** Get the active project or throw with a helpful message. */
  private async project(): Promise<PProProject> {
    const p = await this.ppro.Project.getActiveProject();
    if (!p) {
      throw new AdapterError('UXP', 'No active project — open a .prproj first');
    }
    return p;
  }

  private secondsToTick(s: number): TickTime {
    return this.ppro.TickTime.createWithSeconds(s);
  }

  /** Find a sequence by its guid across the current project. */
  private async findSequence(sequenceId: string): Promise<PProSequence> {
    const proj = await this.project();
    if (sequenceId === 'active') {
      const active = await proj.getActiveSequence();
      if (!active) throw new NotFoundError('Sequence', 'active');
      return active;
    }
    const all = await proj.getSequences();
    // Premiere 26 returns guid as a Guid object, not a string — we stored the
    // stringified form when translating, so stringify both sides to compare.
    const target = sequenceId.toLowerCase();
    const found = all.find((s) => stringifyGuid(s.guid).toLowerCase() === target);
    if (!found) throw new NotFoundError('Sequence', sequenceId);
    return found;
  }

  /**
   * V2 (smoke fallout) — Session-scoped clip-ID cache.
   *
   * The synthetic ID path (when nodeId is undefined in Premiere 26)
   * needs `getStartTime()` + `getName()` per clip to compute the
   * synthetic ID. On a 413-clip project that's 800+ UXP RPCs per
   * lookup — observed live as 30s timeout on `effect.apply`.
   *
   * Cache strategy:
   *   - Map<clipId, { item, track, seq }> populated lazily.
   *   - On miss, walk + index everything once, then look up.
   *   - Cleared whenever the project changes (`setActiveSequence`,
   *     `importFile`, etc.) to avoid serving stale references.
   */
  private clipCache: Map<
    string,
    { item: PProTrackItem; track: PProTrack; seq: PProSequence }
  > | null = null;

  /**
   * S1 — Cache kết quả `listClips` theo sequenceId. Luồng dựng phim gọi
   * listClips 3 lần (activeSequenceClips → previewPlan → execMoveBatch) mà
   * KHÔNG ghi gì ở giữa → trên 413 clip là ~60s lãng phí. Cache lại, xóa khi
   * có BẤT KỲ mutation nào (invalidateClipCache) để không phục vụ dữ liệu cũ.
   */
  private clipListCache: Map<string, readonly Clip[]> | null = null;

  private invalidateClipCache(): void {
    this.clipCache = null;
    this.clipListCache = null;
  }

  private async findTrackItem(
    clipId: string,
    sequenceId?: string
  ): Promise<{
    item: PProTrackItem;
    track: PProTrack;
    seq: PProSequence;
  }> {
    // Fast path — cache hit.
    if (this.clipCache) {
      const hit = this.clipCache.get(clipId);
      if (
        hit &&
        (!sequenceId || stringifyGuid(hit.seq.guid).toLowerCase() === sequenceId.toLowerCase())
      ) {
        return hit;
      }
    }

    // Slow path. Mỗi getStartTime/getName là 1 IPC ~40ms; trên project
    // 413 clip, quét đủ = ~30s (đúng bằng timeout đã thấy). Tối ưu:
    //  (a) Nếu clipId là synthetic "video-0:tick" (hoặc legacy có :name)
    //      → CHỈ quét đúng
    //      track đó (bỏ qua track khác).
    //  (b) THOÁT NGAY khi tìm thấy (không index hết).
    const proj = await this.project();
    const sequences = sequenceId
      ? [await this.findSequence(sequenceId)]
      : await proj.getSequences();
    const cache = new Map<string, { item: PProTrackItem; track: PProTrack; seq: PProSequence }>();
    let found: { item: PProTrackItem; track: PProTrack; seq: PProSequence } | undefined;

    // Parse target trackId prefix (vd "video-0") nếu clipId là synthetic.
    const synMatch = /^((?:video|audio)-(\d+)):/.exec(clipId);
    const targetTrackId = synMatch?.[1] ?? null;
    const targetKind = targetTrackId
      ? targetTrackId.startsWith('video')
        ? 'video'
        : 'audio'
      : null;
    const targetIndex = synMatch?.[2] !== undefined ? Number(synMatch[2]) : null;

    /** Trả về true nếu đã tìm thấy (để caller dừng). */
    const indexItems = async (
      items: PProTrackItem[],
      track: PProTrack,
      seq: PProSequence,
      trackKind: 'video' | 'audio',
      trackIndex: number
    ): Promise<boolean> => {
      const trackId = `${trackKind}-${trackIndex}`;
      for (const it of items) {
        if (!it) continue;
        // ĐỐI XỨNG với resolveTrackItemId (translate): thử nodeId PROP rồi
        // getNodeId() FUNC. Trước đây findTrackItem chỉ thử prop → khi clip thật
        // chỉ có getNodeId() func, listClips dùng nodeId thật còn findTrackItem
        // dựng synthetic → KHÔNG khớp → "clip not found" khi ghi (vd sửa màu).
        let nid = (it as { nodeId?: unknown }).nodeId;
        if (!(typeof nid === 'string' && nid.length > 0)) {
          const getFn = (it as { getNodeId?: () => unknown }).getNodeId;
          if (typeof getFn === 'function') {
            try {
              const v = getFn.call(it);
              if (typeof v === 'string' && v.length > 0) nid = v;
            } catch {
              // bỏ qua
            }
          }
        }
        // Match theo nodeId (nếu có)…
        if (typeof nid === 'string' && nid.length > 0) {
          cache.set(nid, { item: it, track, seq });
          if (nid === clipId) {
            found = { item: it, track, seq };
            return true; // (b) thoát ngay
          }
          // …NHƯNG KHÔNG dừng ở đây: context.activeSequenceClips trả ID SYNTHETIC
          // (track:ticks:name), nên phải LUÔN tính + check synthetic nữa. Trước đây
          // `continue` sau nodeId -> synthetic không bao giờ được so -> "clip not found"
          // khi ghi màu/effect (auto.correctShots hỏng toàn bộ). Không continue nữa.
        }
        const startT = await it.getStartTime().catch(() => null);
        const name = await it.getName().catch(() => it.name ?? 'Untitled');
        const synthetic = syntheticTrackItemId(trackId, String(startT?.ticks ?? ''));
        const legacySynthetic = `${synthetic}:${name}`;
        cache.set(synthetic, { item: it, track, seq });
        cache.set(legacySynthetic, { item: it, track, seq });
        // Accept legacy IDs by their stable track+tick prefix. This keeps old
        // plans usable even when clone/rename changes the host-reported name.
        if (matchesSyntheticTrackItemId(clipId, trackId, String(startT?.ticks ?? ''))) {
          found = { item: it, track, seq };
          return true; // (b) thoát ngay
        }
      }
      return false;
    };

    for (const seq of sequences) {
      const vCount = await seq.getVideoTrackCount();
      for (let i = 0; i < vCount; i++) {
        // (a) bỏ qua track không khớp prefix nếu biết target.
        if (targetTrackId && !(targetKind === 'video' && targetIndex === i)) continue;
        const track = await seq.getVideoTrack(i);
        const items = await getClipTrackItems(track);
        if (await indexItems(items, track, seq, 'video', i)) break;
      }
      if (found) break;
      const aCount = await seq.getAudioTrackCount();
      for (let i = 0; i < aCount; i++) {
        if (targetTrackId && !(targetKind === 'audio' && targetIndex === i)) continue;
        const track = await seq.getAudioTrack(i);
        const items = await getClipTrackItems(track);
        if (await indexItems(items, track, seq, 'audio', i)) break;
      }
      if (found) break;
    }

    // Chỉ lưu cache khi quét đầy đủ (không có target prefix) để tránh
    // cache thiếu. Khi có target prefix ta thoát sớm → cache 1 phần,
    // không gán làm cache chính.
    if (!targetTrackId) this.clipCache = cache;
    if (found) return found;
    throw new NotFoundError('Clip', clipId);
  }

  /**
   * E1 — `mutate` cũ dùng lockedAccess cho write → treo trên Premiere 26.
   * Giữ lại cho các thao tác KHÔNG-action (vd component chain) nhưng các
   * mutation chuẩn nên dùng `runTransaction` (A2) bên dưới.
   */
  private async mutate<T>(label: string, action: () => Promise<T>): Promise<T> {
    const proj = await this.project();
    let result!: T;
    let captured: unknown;
    await proj.lockedAccess(async () => {
      try {
        result = await action();
      } catch (err) {
        captured = err;
      }
    });
    if (captured) {
      throw new AdapterError('UXP', `${label} failed`, captured);
    }
    return result;
  }

  /**
   * A2 — Cách GHI đúng cho Premiere 26: tạo Action BÊN TRONG callback của
   * executeTransaction (pattern chuẩn Adobe DEC). `addActions` nhận
   * compoundAction; bạn gọi factory + addAction ngay trong đó.
   *
   * Bọc thêm timing log để chẩn đoán nếu treo.
   */
  /**
   * Ghi giá trị param an toàn cho MỌI bản PPro (26.0 & 26.3).
   *  - Thử 1 transaction GỘP: Action tạo TRONG callback (pattern A2) → 1 undo step, nhanh.
   *  - Nếu fail (26.3 có thể vô hiệu hoá cả object `param`, không chỉ Action) → LÀM LẠI
   *    TỪNG param với object LẤY TƯƠI + ghi NGAY (cửa sổ hẹp nhất) → chắc chắn ăn.
   */
  private async commitParamValues(
    label: string,
    pending: {
      idx: number;
      value: number;
      param: { createSetValueAction?: (kf: unknown) => PProAction };
      kf: unknown;
    }[],
    refetch: (i: number) => Promise<{
      createKeyframe?: (v: number) => Promise<unknown> | unknown;
      createSetValueAction?: (kf: unknown) => PProAction;
    } | null>
  ): Promise<void> {
    if (pending.length === 0) return;
    try {
      await this.runTransaction(label, (compound) => {
        for (const p of pending) compound.addAction(p.param.createSetValueAction!(p.kf));
      });
      return;
    } catch (err) {
      console.warn(`[${label}] transaction gộp fail -> thử lại từng param với object tươi`, err);
    }
    for (const p of pending) {
      try {
        const fresh = await refetch(p.idx);
        if (!fresh?.createKeyframe || !fresh.createSetValueAction) continue;
        const kf = await fresh.createKeyframe(p.value);
        await this.runTransaction(label, (c) => c.addAction(fresh.createSetValueAction!(kf)));
      } catch {
        // param này bỏ qua, không chặn param khác
      }
    }
  }

  private async runTransaction(
    label: string,
    addActions: (compound: PProCompoundAction) => void
  ): Promise<void> {
    const proj = await this.project();
    const t0 = Date.now();

    console.info(`[tx ${label}] executeTransaction start`);
    let transactionResult: boolean | Promise<boolean> | undefined;
    await proj.lockedAccess(() => {
      transactionResult = proj.executeTransaction((compound: PProCompoundAction) => {
        addActions(compound);
      }, label);
    });
    const ok = await transactionResult;

    console.info(`[tx ${label}] done in ${Date.now() - t0}ms, ok=${ok}`);
    if (!ok) {
      throw new AdapterError('UXP', `${label}: executeTransaction returned false`);
    }
  }

  /**
   * A3 — "Lọc clip kém": tắt (disable) clip thay vì xoá. Clip vẫn nằm
   * trên timeline nhưng không render — an toàn, có thể bật lại. Dùng
   * createSetDisabledAction (đã verify tồn tại qua introspection).
   */
  async setClipDisabled(clipId: string, disabled: boolean): Promise<void> {
    this.invalidateClipCache();
    const { item } = await this.findTrackItem(clipId);
    await this.runTransaction(disabled ? 'Tắt clip' : 'Bật clip', (compound) => {
      compound.addAction(item.createSetDisabledAction(disabled));
    });
  }

  /**
   * SAFE-1b — Đổi tên clip theo cảnh/nội dung. Dùng createSetNameAction
   * (đã thấy tồn tại qua introspection Premiere 26). An toàn, undo được.
   */
  async renameClip(clipId: string, newName: string, sequenceId?: string): Promise<void> {
    if (!newName || !newName.trim()) throw new AdapterError('UXP', 'renameClip: newName rỗng');
    this.invalidateClipCache();
    const { item } = await this.findTrackItem(clipId, sequenceId);
    if (typeof item.createSetNameAction !== 'function') {
      throw new AdapterError('UXP', 'renameClip: createSetNameAction không tồn tại trên host này');
    }
    await this.runTransaction('Đổi tên clip', (compound) => {
      compound.addAction(item.createSetNameAction(newName));
    });
  }

  /**
   * SAFE-1e — Tỉa in/out clip giữ NGUYÊN vị trí timeline (chỉ createSetInPoint
   * + createSetOutPoint, KHÔNG createSetStart). An toàn, không chồng lấn.
   */
  async setClipInOut(clipId: string, inSec: number, outSec: number): Promise<void> {
    if (!(outSec > inSec)) {
      throw new AdapterError('UXP', `setClipInOut: outSec (${outSec}) phải > inSec (${inSec})`);
    }
    this.invalidateClipCache();
    const { item } = await this.findTrackItem(clipId);
    if (
      typeof item.createSetInPointAction !== 'function' ||
      typeof item.createSetOutPointAction !== 'function'
    ) {
      throw new AdapterError(
        'UXP',
        'setClipInOut: thiếu createSetInPoint/OutPointAction trên host'
      );
    }
    await this.runTransaction('Tỉa in/out clip', (compound) => {
      compound.addAction(item.createSetInPointAction(this.secondsToTick(inSec)));
      compound.addAction(item.createSetOutPointAction(this.secondsToTick(outSec)));
    });
  }

  // ─── Project ──────────────────────────────────────────────────────────────

  async getProject(): Promise<Project> {
    const proj = await this.project();
    const [active, all] = await Promise.all([proj.getActiveSequence(), proj.getSequences()]);
    const sequences: Sequence[] = [];
    for (const s of all) sequences.push(await translateSequence(s, this.ppro));
    return {
      id: { value: stringifyGuid(proj.guid), __brand: 'ProjectId' } as Project['id'],
      metadata: {
        name: proj.name,
        path: proj.path,
        createdAt: '',
        modifiedAt: new Date().toISOString(),
      },
      sequences,
      activeSequenceId: active ? stringifyGuid(active.guid) : null,
    };
  }

  async listSequences(): Promise<readonly Sequence[]> {
    const proj = await this.project();
    const all = await proj.getSequences();
    const out: Sequence[] = [];
    for (const s of all) out.push(await translateSequence(s, this.ppro));
    return out;
  }

  async setActiveSequence(sequenceId: string): Promise<void> {
    const proj = await this.project();
    const seq = await this.findSequence(sequenceId);
    await proj.setActiveSequence(seq);
    this.invalidateClipCache();
  }

  async cloneSequence(sequenceId: string): Promise<Sequence> {
    const proj = await this.project();
    const source = await this.findSequence(sequenceId);
    if (typeof source.createCloneAction !== 'function') {
      throw new AdapterError('UXP', 'cloneSequence: Sequence.createCloneAction unavailable');
    }
    const before = new Set(
      (await proj.getSequences()).map((sequence) => stringifyGuid(sequence.guid))
    );
    await this.runTransaction('DirectorAI: create sandbox sequence copy', (compound) => {
      compound.addAction(source.createCloneAction!());
    });
    const created = (await proj.getSequences()).filter(
      (sequence) => !before.has(stringifyGuid(sequence.guid))
    );
    if (created.length !== 1) {
      throw new AdapterError(
        'UXP',
        `cloneSequence: expected exactly one new sequence, found ${created.length}`
      );
    }
    const clone = created[0]!;
    const activated = await proj.setActiveSequence(clone);
    if (!activated) throw new AdapterError('UXP', 'cloneSequence: failed to activate clone');
    this.invalidateClipCache();
    return translateSequence(clone, this.ppro);
  }

  async deleteSequence(sequenceId: string): Promise<void> {
    const proj = await this.project();
    if (typeof proj.deleteSequence !== 'function') {
      throw new AdapterError('UXP', 'deleteSequence: Project.deleteSequence unavailable');
    }
    const sequence = await this.findSequence(sequenceId);
    const active = await proj.getActiveSequence();
    if (active && stringifyGuid(active.guid) === stringifyGuid(sequence.guid)) {
      throw new AdapterError('UXP', 'deleteSequence: refusing to delete active sequence');
    }
    const deleted = await proj.deleteSequence(sequence);
    if (!deleted) throw new AdapterError('UXP', 'deleteSequence returned false');
    this.invalidateClipCache();
  }

  async getActiveSequence(): Promise<Sequence | null> {
    const proj = await this.project();
    const s = await proj.getActiveSequence();
    if (!s) return null;
    return translateSequence(s, this.ppro);
  }

  /**
   * ÉP Premiere VẼ LẠI timeline: nhích playhead (CTI) tới +0.5s rồi TRẢ VỀ chỗ cũ.
   * Premiere chỉ repaint timeline khi player position đổi (bug "không update tới khi
   * bấm Play") → sau reorder/re-pack hàng loạt, data đúng nhưng màn đứng; gọi cái này
   * để hiển thị khớp. KHÔNG dùng transaction (không phải sửa data, chỉ dời CTI).
   */
  async refreshTimelineDisplay(sequenceId?: string): Promise<void> {
    const proj = await this.project();
    const seq = sequenceId
      ? await this.findSequence(sequenceId)
      : ((await proj.getActiveSequence()) as PProSequence | null);
    if (!seq) return;
    const s = seq as unknown as {
      getPlayerPosition?: () => Promise<{ seconds: number }> | { seconds: number };
      setPlayerPosition?: (t: TickTime) => unknown;
    };
    if (typeof s.getPlayerPosition !== 'function' || typeof s.setPlayerPosition !== 'function')
      return;
    try {
      const pos = await s.getPlayerPosition();
      const cur = pos?.seconds ?? 0;
      // nhích đi rồi về → CTI đổi 2 lần → buộc repaint, cuối cùng playhead ở chỗ cũ.
      s.setPlayerPosition(this.secondsToTick(cur + 0.5));
      s.setPlayerPosition(this.secondsToTick(Math.max(0, cur)));
    } catch {
      /* setPlayerPosition không khả dụng trên host → bỏ qua (không phá op) */
    }
  }

  // ─── Timeline read ────────────────────────────────────────────────────────

  async listClips(sequenceId: string): Promise<readonly Clip[]> {
    // S1 — phục vụ từ cache nếu chưa có mutation nào kể từ lần quét trước.
    const cached = this.clipListCache?.get(sequenceId);
    if (cached) return cached;

    const seq = await this.findSequence(sequenceId);
    const out: Clip[] = [];
    const vCount = await seq.getVideoTrackCount();
    for (let i = 0; i < vCount; i++) {
      const t = await seq.getVideoTrack(i);
      const items = await t.getTrackItems(1, false);
      for (const it of items)
        out.push(await translateTrackItem(it, `video-${i}`, 'video', this.ppro));
    }
    const aCount = await seq.getAudioTrackCount();
    for (let i = 0; i < aCount; i++) {
      const t = await seq.getAudioTrack(i);
      const items = await t.getTrackItems(1, false);
      for (const it of items)
        out.push(await translateTrackItem(it, `audio-${i}`, 'audio', this.ppro));
    }
    const frozen = Object.freeze(out);
    (this.clipListCache ??= new Map()).set(sequenceId, frozen);
    return frozen;
  }

  async getClip(clipId: string): Promise<Clip | null> {
    try {
      const { item, track } = await this.findTrackItem(clipId);
      // B2: getMediaType() trả SỐ trên PPro26 (so '=== Video' luôn false). Suy
      // kind từ prefix synthetic clipId (video-*/audio-*) — đáng tin + bỏ 1 await.
      const kind: Clip['kind'] = clipId.startsWith('audio') ? 'audio' : 'video';
      return translateTrackItem(item, `${kind}-${track.id}`, kind, this.ppro);
    } catch {
      return null;
    }
  }

  async listTracks(sequenceId: string): Promise<readonly Track[]> {
    const seq = await translateSequence(await this.findSequence(sequenceId), this.ppro);
    return seq.tracks;
  }

  // ─── Timeline edit ────────────────────────────────────────────────────────

  /**
   * A3 — Premiere 26 UXP KHÔNG có action "split / cắt đôi clip". Không thể
   * tách 1 clip thành 2 qua API hiện tại. Báo lỗi rõ ràng để Director
   * tránh dùng tool này, gợi ý dùng trim hoặc xuất FCPXML (N4).
   */
  async cutClip(_input: CutClipInput): Promise<readonly Clip[]> {
    throw new AdapterError(
      'UXP',
      'Premiere 26 chưa hỗ trợ cắt-đôi clip qua UXP (không có split action). ' +
        'Dùng timeline.trimClip để tỉa, hoặc xuất FCPXML để cắt sẵn.'
    );
  }

  /**
   * A3 — Tỉa clip dùng Action factory (createSetInPoint/Start/OutPoint).
   * Thay thế hoàn toàn cách gọi item.setInPoint() trực tiếp (treo trên 26).
   */
  async trimClip(input: TrimClipInput): Promise<Clip> {
    this.invalidateClipCache();
    const { item, track } = await this.findTrackItem(input.clipId);
    const inT = await item.getInPoint();
    const startT = await item.getStartTime();
    const delta = input.newRange.start - startT.seconds;
    const dur = input.newRange.end - input.newRange.start;
    await this.runTransaction('Tỉa clip', (compound) => {
      compound.addAction(item.createSetInPointAction(this.secondsToTick(inT.seconds + delta)));
      compound.addAction(item.createSetStartAction(this.secondsToTick(input.newRange.start)));
      compound.addAction(
        item.createSetOutPointAction(this.secondsToTick(inT.seconds + delta + dur))
      );
    });
    // B2: kind từ prefix clipId (getMediaType trả SỐ trên PPro26) + bỏ 1 await.
    const k: Clip['kind'] = input.clipId.startsWith('audio') ? 'audio' : 'video';
    return translateTrackItem(item, `${k}-${track.id}`, k, this.ppro);
  }

  /**
   * A3 — Di chuyển clip tới VỊ TRÍ TUYỆT ĐỐI `newStart` (giây), GIỮ NGUYÊN in/out.
   *
   * BUG-FIX (PPro26): `createMoveAction(time)` dời clip THEO OFFSET (tương đối,
   * GIỮ in/out) — đúng để "move". Lỗi cũ: truyền `newStart` (tuyệt đối) làm
   * offset → cộng dồn sai. `createSetStartAction` thì KHÔNG dùng được vì nó
   * SLIP in-point (đổi start kéo theo source in → hỏng in/out). Đúng nhất:
   * createMoveAction với DELTA = newStart − startHiệnTại.
   */
  async moveClip(input: MoveClipInput): Promise<Clip> {
    this.invalidateClipCache();
    const { item, track } = await this.findTrackItem(input.clipId);
    if (input.newTrackId) {
      throw new AdapterError('UXP', 'Premiere 26 UXP chưa hỗ trợ chuyển clip sang track khác');
    }
    const startT = await item.getStartTime();
    const delta = input.newStart - startT.seconds;
    await this.runTransaction('Di chuyển clip', (compound) => {
      compound.addAction(item.createMoveAction(this.secondsToTick(delta)));
    });
    // B2: kind từ prefix clipId (getMediaType trả SỐ trên PPro26) + bỏ 1 await.
    const k: Clip['kind'] = input.clipId.startsWith('audio') ? 'audio' : 'video';
    return translateTrackItem(item, `${k}-${track.id}`, k, this.ppro);
  }

  /**
   * DỜI HÀNG LOẠT trong 1 transaction. Gom nhiều createMoveAction(delta) vào MỘT
   * compound → Premiere chỉ repaint 1 lần + 1 bước undo. Tránh corrupt/đứng UI
   * timeline khi re-pack/reorder ~80–100 clip (trước đây mỗi move 1 transaction).
   * Delta tính từ vị trí HIỆN TẠI của từng item (đọc trước transaction). Item nào
   * không tìm thấy / không có createMoveAction → ghi lỗi, bỏ qua (không hỏng cả mẻ).
   */
  async moveClipsBatch(
    moves: readonly { clipId: string; newStart: number }[]
  ): Promise<{ moved: number; errors: string[] }> {
    const errors: string[] = [];
    if (!moves.length) return { moved: 0, errors };
    this.invalidateClipCache();
    // Pha 1: resolve item + delta (đọc start hiện tại). Làm TRƯỚC transaction.
    const acts: { item: PProTrackItem; delta: number }[] = [];
    for (const m of moves) {
      try {
        const { item } = await this.findTrackItem(m.clipId);
        if (typeof item.createMoveAction !== 'function') {
          errors.push(`${m.clipId.slice(0, 24)}: no createMoveAction`);
          continue;
        }
        const startT = await item.getStartTime();
        acts.push({ item, delta: m.newStart - startT.seconds });
      } catch (e) {
        errors.push(
          `${m.clipId.slice(0, 24)}: ${(e instanceof Error ? e.message : String(e)).slice(0, 40)}`
        );
      }
    }
    if (!acts.length) return { moved: 0, errors };
    // Pha 2: 1 transaction cho TẤT CẢ. Vị trí đích không chồng lấn (caller đảm bảo).
    await this.runTransaction(`Dời ${acts.length} clip (gộp)`, (compound) => {
      for (const a of acts)
        compound.addAction(a.item.createMoveAction(this.secondsToTick(a.delta)));
    });
    this.invalidateClipCache();
    return { moved: acts.length, errors };
  }

  /**
   * A3 — Premiere 26 không có hard-delete action. Chuyển sang SOFT-DELETE:
   * tắt clip (disable) — clip vẫn trên timeline nhưng không render. Đây là
   * cách "xoá an toàn" duy nhất khả thi, và phù hợp use case "lọc clip kém"
   * (có thể bật lại). Để xoá hẳn, người dùng tự chọn + Delete trong Premiere.
   */
  async deleteClip(clipId: string): Promise<void> {
    await this.setClipDisabled(clipId, true);
  }

  // ─── Effects ──────────────────────────────────────────────────────────────

  /**
   * PPro26 — liệt kê component của clip qua ACTION-MODEL thật:
   * getComponentChain → getComponentCount/getComponentAtIndex → getMatchName().
   * KHÔNG có chain.getComponents()/.matchName property (đường cũ treo/sai).
   */
  private async chainComponents(item: PProTrackItem): Promise<{
    chain: ChainAM;
    comps: { index: number; matchName: string; displayName: string; comp: CompAM }[];
  }> {
    const chain = (await item.getComponentChain()) as unknown as ChainAM;
    const count = (await chain.getComponentCount?.()) ?? 0;
    const comps: { index: number; matchName: string; displayName: string; comp: CompAM }[] = [];
    for (let i = 0; i < count; i++) {
      const comp = (await chain.getComponentAtIndex?.(i)) as CompAM | null;
      if (!comp) continue;
      const matchName = (await comp.getMatchName?.()) ?? '';
      const displayName = (await comp.getDisplayName?.()) ?? '';
      comps.push({ index: i, matchName, displayName, comp });
    }
    return { chain, comps };
  }

  async applyEffect(input: ApplyEffectInput): Promise<Effect> {
    // PPro26 ACTION-MODEL: VideoFilterFactory.createComponent + chain
    // .createAppendComponentAction (đường cũ Component.create/insertComponent
    // KHÔNG tồn tại trên 26 → treo). Tạo comp TRƯỚC, fetch item TƯƠI sau.
    const factory = (
      this.ppro as unknown as {
        VideoFilterFactory?: { createComponent?: (n: string) => Promise<unknown> };
      }
    ).VideoFilterFactory;
    if (!factory?.createComponent) {
      throw new AdapterError(
        'UXP',
        'applyEffect: VideoFilterFactory.createComponent không khả dụng'
      );
    }
    const comp = await factory.createComponent(input.effectMatchName);
    const { item } = await this.findTrackItem(input.clipId);
    const chain = (await item.getComponentChain()) as unknown as ChainAM;
    if (typeof chain.createAppendComponentAction !== 'function') {
      throw new AdapterError('UXP', 'applyEffect: createAppendComponentAction không có');
    }
    this.invalidateClipCache();
    await this.runTransaction('Thêm hiệu ứng', (compound) => {
      compound.addAction(chain.createAppendComponentAction!(comp));
    });
    return translateComponent(comp as Parameters<typeof translateComponent>[0]);
  }

  async removeEffect(clipId: string, effectId: string): Promise<void> {
    const { item } = await this.findTrackItem(clipId);
    const { chain, comps } = await this.chainComponents(item);
    const target = comps.find(
      (c) =>
        c.matchName === effectId || c.displayName === effectId || c.matchName.includes(effectId)
    );
    if (!target) throw new NotFoundError('Effect', effectId);
    if (typeof chain.createRemoveComponentAction !== 'function') {
      throw new AdapterError('UXP', 'removeEffect: createRemoveComponentAction không có');
    }
    this.invalidateClipCache();
    await this.runTransaction('Gỡ hiệu ứng', (compound) => {
      compound.addAction(chain.createRemoveComponentAction!(target.comp));
    });
  }

  /** PPro26 — liệt kê matchName/displayName các component (hiệu ứng) trên clip. */
  async listClipEffects(
    clipId: string
  ): Promise<readonly { matchName: string; displayName: string }[]> {
    const { item } = await this.findTrackItem(clipId);
    const { comps } = await this.chainComponents(item);
    return comps.map((c) => ({ matchName: c.matchName, displayName: c.displayName }));
  }

  // ─── Media ────────────────────────────────────────────────────────────────

  async importFile(input: ImportFileInput): Promise<{ id: string; path: string }> {
    this.invalidateClipCache();
    return this.mutate('importFile', async () => {
      const proj = await this.project();
      const root = await proj.getRootItem();
      const ok = await proj.importFiles([input.path], true, root, false);
      if (!ok) throw new AdapterError('UXP', `Import failed for ${input.path}`);
      // Locate the freshly-imported item by name match
      const items = await root.getProjectItems();
      const fname = input.path.split(/[\\/]/).pop() ?? input.path;
      const stem = fname.split('.')[0] ?? fname;
      const imported = items.find((i) => i.name === fname || i.name.startsWith(stem));
      return { id: imported?.id ?? fname, path: input.path };
    });
  }

  // ─── Markers ──────────────────────────────────────────────────────────────

  // C11 — Marker PPro26: KHÔNG ở seq.markers (undefined). Dùng class
  // `ppro.Markers(seq)` (action model: createAddMarkerAction/createRemove…)
  // + `ppro.Marker(time)`. Marker đặt start lúc construct (không có
  // createSetStartAction). QUAN TRỌNG: phải lấy sequence TƯƠI qua
  // getActiveSequence() ngay trước khi tạo Markers — object từ getSequences()
  // (findSequence) chết qua await ("Connection to object lost").
  private async activeSeqRaw(): Promise<unknown> {
    const proj = await this.project();
    const seq = await proj.getActiveSequence();
    if (!seq) throw new NotFoundError('Sequence', 'active');
    return seq;
  }

  private markersOf(seq: unknown): PPro26Markers {
    const Klass = (this.ppro as unknown as { Markers?: new (s: unknown) => PPro26Markers }).Markers;
    if (!Klass) throw new AdapterError('UXP', 'Markers API không khả dụng trên host này');
    return new Klass(seq);
  }

  private async markerArray(seq: unknown): Promise<PPro26Marker[]> {
    const ms = await this.markersOf(seq).getMarkers();
    return Array.isArray(ms) ? ms : [];
  }

  async addMarker(input: AddMarkerInput): Promise<Marker> {
    return this.mutate('addMarker', async () => {
      const seq = await this.activeSeqRaw();
      const pp = this.ppro as unknown as {
        Marker?: { MARKER_TYPE_COMMENT?: unknown } & (new (t?: TickTime) => PPro26Marker);
      };
      const markerType = pp.Marker?.MARKER_TYPE_COMMENT ?? 'Comment';
      const coll = this.markersOf(seq) as unknown as {
        createAddMarkerAction: (...a: unknown[]) => PProAction;
      };
      const timeT = this.secondsToTick(input.time);
      // PPro26: createAddMarkerAction(time, type, name, comment) — tạo + đặt
      // tên/comment trong 1 action (Marker không có createSetStartAction).
      await this.runTransaction('Thêm marker', (compound) => {
        compound.addAction(
          coll.createAddMarkerAction(timeT, markerType, input.name ?? '', input.comment ?? '')
        );
      });
      // Tìm lại marker vừa thêm (khớp tên + thời điểm gần nhất) để trả về.
      const ms = await this.markerArray(seq);
      const translated = await Promise.all(ms.map((m) => translatePPro26Marker(m)));
      const mine = translated.find(
        (m) => m.name === input.name && Math.abs(m.time - input.time) < 0.1
      );
      return (
        mine ?? {
          id: `mk:${Math.round(input.time * 1000)}:${input.name}`,
          time: seconds(input.time),
          duration: seconds(0),
          kind: 'comment' as const,
          name: input.name,
          comment: input.comment ?? '',
          color: input.color ?? '#ffcc00',
        }
      );
    });
  }

  async listMarkers(_sequenceId: string): Promise<readonly Marker[]> {
    // Graceful: nếu host không expose Markers / object chết → trả [] (probe mềm).
    try {
      const seq = await this.activeSeqRaw();
      const ms = await this.markerArray(seq);
      return await Promise.all(ms.map((m) => translatePPro26Marker(m)));
    } catch (e) {
      console.warn(`[listMarkers] soft-fail: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  }

  async deleteMarker(_sequenceId: string, markerId: string): Promise<void> {
    await this.mutate('deleteMarker', async () => {
      const seq = await this.activeSeqRaw();
      const coll = this.markersOf(seq);
      const ms = await this.markerArray(seq);
      // Không có guid ổn định → khớp theo id tổng hợp (mk:<ms>:<name>).
      const translated = await Promise.all(
        ms.map(async (m) => ({ m, t: await translatePPro26Marker(m) }))
      );
      const found = translated.find((x) => x.t.id === markerId);
      if (!found) throw new NotFoundError('Marker', markerId);
      await this.runTransaction('Xoá marker', (compound) => {
        compound.addAction(coll.createRemoveMarkerAction(found.m));
      });
    });
  }

  // ─── Export ───────────────────────────────────────────────────────────────

  async exportSequence(input: ExportInput): Promise<{ jobId: string }> {
    const seq = await this.findSequence(input.sequenceId);
    if (!this.ppro.EncoderManager) {
      throw new AdapterError('UXP', 'EncoderManager not available — install Adobe Media Encoder');
    }
    const jobId = await this.ppro.EncoderManager.encodeSequence(
      seq,
      input.outputPath,
      input.presetPath,
      false /* removeOnCompletion */,
      0 /* workArea: ENTIRE_SEQUENCE */
    );
    return { jobId };
  }

  // ─── Keyframes ────────────────────────────────────────────────────────────

  /** PPro26 — tìm param theo displayName trong 1 component. */
  private async paramByName(comp: CompAM, name: string): Promise<ParamAM | null> {
    const pc = (await comp.getParamCount?.()) ?? 0;
    const want = name.toLowerCase();
    for (let i = 0; i < pc; i++) {
      const p = (await comp.getParam?.(i)) as ParamAM | null;
      const dn = (p?.displayName ?? '').toLowerCase();
      if (p && (dn === want || dn.includes(want))) return p;
    }
    return null;
  }

  async addKeyframe(input: KeyframeInput): Promise<void> {
    // PPro26 ACTION-MODEL: createKeyframe(value) → set keyframe.position (TIME)
    // → createAddKeyframeAction(kf). Đường cũ getComponents/getParam(name)/addKey
    // KHÔNG tồn tại trên 26.
    const { item } = await this.findTrackItem(input.clipId);
    const { comps } = await this.chainComponents(item);
    const comp = comps.find(
      (c) =>
        c.matchName === input.effectId ||
        c.displayName === input.effectId ||
        c.matchName.includes(input.effectId)
    );
    if (!comp) throw new NotFoundError('Effect', input.effectId);
    const param = await this.paramByName(comp.comp, input.paramName);
    if (!param?.createKeyframe || !param.createAddKeyframeAction) {
      throw new AdapterError(
        'UXP',
        `addKeyframe: param "${input.paramName}" không hỗ trợ keyframe`
      );
    }
    const value = typeof input.value === 'number' ? input.value : 0;
    const kf = (await param.createKeyframe(value)) as { position?: unknown };
    try {
      kf.position = this.secondsToTick(input.time);
    } catch {
      /* position có thể read-only trên 1 số bản */
    }
    this.invalidateClipCache();
    await this.runTransaction('Thêm keyframe', (compound) => {
      compound.addAction(param.createAddKeyframeAction!(kf));
    });
  }

  // ─── Color ────────────────────────────────────────────────────────────────

  /**
   * F1 — Apply a named Lumetri look via the REAL Adobe Lumetri component +
   * tuned Basic Correction params. The previous implementation used a
   * fabricated match-name `'Lumetri:${name}'` which Premiere doesn't
   * recognize. Now:
   *   1. Ensure an `AE.ADBE Lumetri` component exists on the clip.
   *   2. Look up a recipe (exposure/contrast/highlights/...) by preset key.
   *   3. Delegate to `setColorParams` to write the values.
   * Unknown preset keys throw — caller should validate against
   * LUMETRI_PRESET_KEYS first.
   */
  /**
   * C3 — Đảm bảo có Lumetri component trên clip, dùng API ĐÃ INTROSPECT:
   *   getComponentChain → getComponentCount/getComponentAtIndex (tìm)
   *   VideoFilterFactory.createComponent("AE.ADBE Lumetri") (tạo)
   *   chain.createAppendComponentAction(comp) qua executeTransaction (gắn)
   * Thay HOÀN TOÀN đường cũ `Component.create`/`insertComponent` (treo trên 26).
   */
  private async ensureLumetri(item: PProTrackItem): Promise<{ chain: unknown; comp: unknown }> {
    const chain = (await item.getComponentChain()) as {
      getComponentCount?: () => Promise<number>;
      getComponentAtIndex?: (i: number) => Promise<unknown>;
      createAppendComponentAction?: (c: unknown) => PProAction;
    };
    const count = (await chain.getComponentCount?.()) ?? 0;
    for (let i = 0; i < count; i++) {
      const c = (await chain.getComponentAtIndex?.(i)) as {
        getMatchName?: () => Promise<string>;
      } | null;
      const mn = (await c?.getMatchName?.()) ?? '';
      if (mn.toLowerCase().includes('lumetri')) return { chain, comp: c };
    }
    const factory = (
      this.ppro as unknown as {
        VideoFilterFactory?: { createComponent?: (n: string) => Promise<unknown> };
      }
    ).VideoFilterFactory;
    if (!factory?.createComponent || typeof chain.createAppendComponentAction !== 'function') {
      throw new AdapterError(
        'UXP',
        'C3: thiếu VideoFilterFactory/createAppendComponentAction trên host'
      );
    }
    const comp = await factory.createComponent('AE.ADBE Lumetri');
    this.invalidateClipCache();
    await this.runTransaction('Thêm Lumetri', (compound) => {
      compound.addAction(chain.createAppendComponentAction!(comp));
    });
    return { chain, comp };
  }

  /** Danh sách component Lumetri trên clip, theo ĐÚNG thứ tự chain. */
  private async lumetriComps(chain: {
    getComponentCount?: () => Promise<number>;
    getComponentAtIndex?: (i: number) => Promise<unknown>;
  }): Promise<unknown[]> {
    const count = (await chain.getComponentCount?.()) ?? 0;
    const out: unknown[] = [];
    for (let i = 0; i < count; i++) {
      const c = (await chain.getComponentAtIndex?.(i)) as {
        getMatchName?: () => Promise<string>;
      } | null;
      const mn = (await c?.getMatchName?.()) ?? '';
      if (mn.toLowerCase().includes('lumetri')) out.push(c);
    }
    return out;
  }

  /**
   * Phương án B — trả Lumetri thứ `ordinal` (0-based) trên clip, TỰ TẠO các
   * instance còn thiếu (append) để địa chỉ ổn định BẤT KỂ thứ tự bấm nút:
   *   ordinal 0 = lớp CÂN MÀU (correct), ordinal 1 = lớp LOOK.
   * Chạy "Đổ look" trước khi cân → vẫn tạo 1 Lumetri #0 rỗng (identity, vô hại)
   * rồi ghi look vào #1 → sau này "Cân màu" ghi đúng #0, không đè look.
   */
  private async ensureLumetriSlot(
    item: PProTrackItem,
    ordinal: number
  ): Promise<{ chain: unknown; comp: unknown }> {
    let chain = (await item.getComponentChain()) as {
      getComponentCount?: () => Promise<number>;
      getComponentAtIndex?: (i: number) => Promise<unknown>;
      createAppendComponentAction?: (c: unknown) => PProAction;
    };
    let comps = await this.lumetriComps(chain);
    while (comps.length <= ordinal) {
      const factory = (
        this.ppro as unknown as {
          VideoFilterFactory?: { createComponent?: (n: string) => Promise<unknown> };
        }
      ).VideoFilterFactory;
      if (!factory?.createComponent || typeof chain.createAppendComponentAction !== 'function') {
        throw new AdapterError(
          'UXP',
          'ensureLumetriSlot: thiếu VideoFilterFactory/createAppendComponentAction'
        );
      }
      const comp = await factory.createComponent('AE.ADBE Lumetri');
      this.invalidateClipCache();
      await this.runTransaction('Thêm Lumetri', (compound) => {
        compound.addAction(chain.createAppendComponentAction!(comp));
      });
      chain = (await item.getComponentChain()) as typeof chain;
      comps = await this.lumetriComps(chain);
    }
    return { chain, comp: comps[ordinal] };
  }

  async applyColorPreset(clipId: string, presetName: string): Promise<void> {
    const recipe = getLumetriRecipe(presetName);
    if (!recipe) {
      throw new AdapterError(
        'UXP',
        `Unknown Lumetri preset "${presetName}". Valid keys: ${LUMETRI_PRESET_KEYS.join(', ')}`
      );
    }
    await this.setColorParams({ clipId, ...recipe });
  }

  async setColorParams(input: ColorParamsInput): Promise<void> {
    const { item } = await this.findTrackItem(input.clipId);
    // Phương án B: 'correct'→Lumetri #0, 'look'→Lumetri #1; bỏ trống→Lumetri đầu (cũ).
    const ordinal =
      input.lumetriSlot === 'look' ? 1 : input.lumetriSlot === 'correct' ? 0 : undefined;
    const { comp } =
      ordinal === undefined
        ? await this.ensureLumetri(item)
        : await this.ensureLumetriSlot(item, ordinal);
    const lumetri = comp as {
      getParamCount?: () => Promise<number>;
      getParam?: (i: number) => Promise<unknown>;
    };
    // Map giá trị mong muốn theo tên slider (khớp displayName, không phân biệt hoa/thường).
    const wanted: Record<string, number | undefined> = {
      exposure: input.exposure,
      contrast: input.contrast,
      highlights: input.highlights,
      shadows: input.shadows,
      whites: input.whites,
      blacks: input.blacks,
      saturation: input.saturation,
      vibrance: input.vibrance,
      temperature: input.temperature,
      tint: input.tint,
    };
    const pc = (await lumetri.getParamCount?.()) ?? 0;
    // PPro 26.3 SIẾT VÒNG ĐỜI OBJECT: TẠO Action ở đây rồi mới chạy transaction SAU cả
    // vòng lặp (hàng chục await) -> action chết -> "The script object is no longer valid"
    // (126 lỗi trên máy 26.3). Theo ĐÚNG pattern A2 ở trên: chỉ gom (param, keyframe),
    // còn createSetValueAction gọi BÊN TRONG callback executeTransaction (ngay lúc chạy).
    const pending: {
      idx: number;
      value: number;
      param: { createSetValueAction?: (kf: unknown) => PProAction };
      kf: unknown;
    }[] = [];
    const setKeys = new Set<string>(); // chỉ set LẦN ĐẦU mỗi slider (Lumetri có
    // nhiều param trùng tên: "Saturation"/"Contrast" ở cả Basic + Creative/HSL —
    // Basic Correction đứng TRƯỚC nên first-match = đúng slider cơ bản).
    for (let i = 0; i < pc; i++) {
      const param = (await lumetri.getParam?.(i)) as {
        displayName?: string;
        getDisplayName?: () => Promise<string>;
        createKeyframe?: (v: number) => Promise<unknown> | unknown;
        createSetValueAction?: (kf: unknown) => PProAction;
      } | null;
      if (!param?.createSetValueAction || !param.createKeyframe) continue;
      // PPro26: tên param ở getDisplayName() HOẶC displayName (property) — trước
      // đây chỉ đọc method → rỗng → KHÔNG khớp slider nào → không ghi giá trị.
      const dn = ((await param.getDisplayName?.()) ?? param.displayName ?? '').toLowerCase();
      // Khớp CHÍNH XÁC (tránh "hue saturation curves" dính "saturation").
      const key = Object.keys(wanted).find(
        (k) => wanted[k] !== undefined && dn === k && !setKeys.has(k)
      );
      if (key) setKeys.add(key);
      if (!key) continue;
      try {
        const kf = await param.createKeyframe(wanted[key] as number);
        pending.push({ idx: i, value: wanted[key] as number, param, kf });
      } catch {
        // bỏ qua param không set được
      }
    }
    if (pending.length > 0) {
      this.invalidateClipCache();
      await this.commitParamValues('Sửa màu Lumetri', pending, async (i) => {
        const p = await lumetri.getParam?.(i);
        return (p ?? null) as {
          createKeyframe?: (v: number) => Promise<unknown> | unknown;
          createSetValueAction?: (kf: unknown) => PProAction;
        } | null;
      });
    }
  }

  /** Set param BẤT KỲ effect theo matchName (vd Beauty Box "Smoothing Amount").
   *  Tìm component khớp matchName trên clip, set param theo displayName (first-match). */
  async setEffectParams(input: EffectParamsInput): Promise<void> {
    const { item } = await this.findTrackItem(input.clipId);
    const chain = (await item.getComponentChain()) as {
      getComponentCount?: () => Promise<number>;
      getComponentAtIndex?: (i: number) => Promise<unknown>;
    };
    const count = (await chain.getComponentCount?.()) ?? 0;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let comp: any = null;
    const want = input.matchName.toLowerCase();
    for (let i = 0; i < count; i++) {
      const c = (await chain.getComponentAtIndex?.(i)) as {
        getMatchName?: () => Promise<string>;
      } | null;
      const mn = ((await c?.getMatchName?.()) ?? '').toLowerCase();
      if (mn.includes(want) || want.includes(mn.replace(/^ae\./, ''))) {
        comp = c;
        break;
      }
    }
    if (!comp) return; // không thấy effect → bỏ qua (đã áp chưa? gọi applyEffect trước)
    // Khớp displayName (lower, first-match). params keys = displayName như "Smoothing Amount".
    const wanted: Record<string, number> = {};
    for (const [k, v] of Object.entries(input.params))
      if (Number.isFinite(v)) wanted[k.toLowerCase()] = v;
    const pc = (await comp.getParamCount?.()) ?? 0;
    // GIỐNG setColorParams: PPro 26.3 vô hiệu hoá Action tạo SỚM ("script object is no
    // longer valid"). Chỉ gom (param, keyframe); tạo Action TRONG callback (pattern A2).
    const pending: {
      idx: number;
      value: number;
      param: { createSetValueAction?: (kf: unknown) => PProAction };
      kf: unknown;
    }[] = [];
    const setKeys = new Set<string>();
    for (let i = 0; i < pc; i++) {
      const param = (await comp.getParam?.(i)) as {
        displayName?: string;
        getDisplayName?: () => Promise<string>;
        createKeyframe?: (v: number) => Promise<unknown> | unknown;
        createSetValueAction?: (kf: unknown) => PProAction;
      } | null;
      if (!param?.createSetValueAction || !param.createKeyframe) continue;
      const dn = ((await param.getDisplayName?.()) ?? param.displayName ?? '').toLowerCase();
      if (!(dn in wanted) || setKeys.has(dn)) continue;
      setKeys.add(dn);
      try {
        const kf = await param.createKeyframe(wanted[dn] as number);
        pending.push({ idx: i, value: wanted[dn] as number, param, kf });
      } catch {
        // bỏ qua param không set được
      }
    }
    if (pending.length > 0) {
      this.invalidateClipCache();
      await this.commitParamValues('Chỉnh param effect', pending, async (i) => {
        const p = await comp.getParam?.(i);
        return (p ?? null) as {
          createKeyframe?: (v: number) => Promise<unknown> | unknown;
          createSetValueAction?: (kf: unknown) => PProAction;
        } | null;
      });
    }
  }

  /**
   * Đọc-lại param Lumetri của clip (verify áp màu chính xác). API đọc GIÁ TRỊ
   * param chưa cố định trên PPro26 → thử lần lượt nhiều getter, đồng thời trả
   * rawParamNames để chẩn đoán. Không ghi gì.
   */
  async getColorParams(clipId: string): Promise<ColorReadResult> {
    const { item } = await this.findTrackItem(clipId);
    const chain = (await item.getComponentChain()) as {
      getComponentCount?: () => Promise<number>;
      getComponentAtIndex?: (i: number) => Promise<unknown>;
    };
    const count = (await chain.getComponentCount?.()) ?? 0;
    interface LumetriComp {
      getParamCount?: () => Promise<number>;
      getParam?: (i: number) => Promise<unknown>;
    }
    let lumetri: LumetriComp | null = null;
    for (let i = 0; i < count; i++) {
      const c = (await chain.getComponentAtIndex?.(i)) as
        | (LumetriComp & { getMatchName?: () => Promise<string> })
        | null;
      const mn = (await c?.getMatchName?.()) ?? '';
      if (mn.toLowerCase().includes('lumetri')) {
        lumetri = c;
        break;
      }
    }
    if (!lumetri) return { hasLumetri: false, params: {} };
    const lc: LumetriComp = lumetri;

    const params: Record<string, number> = {};
    const rawParamNames: string[] = [];
    const pc = (await lc.getParamCount?.()) ?? 0;
    for (let i = 0; i < pc; i++) {
      // MIRROR setColorParams: param có displayName (prop) + getStartValue (đọc
      // giá trị hiện tại). kfNumber() bóc số khỏi keyframe lồng — dùng chung
      // với đường GHI nên đảm bảo đọc-lại đúng đơn vị đã ghi.
      const param = (await lc.getParam?.(i)) as ParamAM | null;
      if (!param) continue;
      const dnFn = (param as { getDisplayName?: () => Promise<string> }).getDisplayName;
      const dn = (param.displayName ?? (dnFn ? await dnFn.call(param) : '') ?? '').toString();
      if (dn) rawParamNames.push(dn);
      if (typeof param.getStartValue !== 'function') continue;
      try {
        const raw = await param.getStartValue();
        const val = kfNumber(raw);
        const k = dn.toLowerCase();
        // Chỉ ghi LẦN ĐẦU: Lumetri có nhiều param trùng tên, Basic Correction
        // đứng trước → giữ giá trị slider cơ bản (khớp với setColorParams).
        if (!Number.isNaN(val) && k && !(k in params)) params[k] = val;
      } catch {
        // param không đọc được giá trị → bỏ qua
      }
    }
    return { hasLumetri: true, params, rawParamNames };
  }

  // ─── Audio ────────────────────────────────────────────────────────────────

  /**
   * PPro26 — tìm param "Level" của component Volume ("Internal Volume Stereo",
   * displayName "Volume") đã CÓ SẴN trên clip audio (không cần tạo). Bỏ "Channel
   * Volume". Trả null nếu không có.
   */
  private async audioLevelParam(item: PProTrackItem): Promise<ParamAM | null> {
    const { comps } = await this.chainComponents(item);
    const vol =
      comps.find((c) => /volume/i.test(c.displayName) && !/channel/i.test(c.displayName)) ??
      comps.find((c) => /volume/i.test(c.matchName) && !/channel/i.test(c.matchName));
    if (!vol) return null;
    const pc = (await vol.comp.getParamCount?.()) ?? 0;
    for (let i = 0; i < pc; i++) {
      const p = (await vol.comp.getParam?.(i)) as ParamAM | null;
      const dn = (p?.displayName ?? '').toLowerCase();
      if (p && (dn === 'level' || dn.includes('level'))) return p;
    }
    return (await vol.comp.getParam?.(0)) as ParamAM | null;
  }

  async setAudioGain(input: AudioGainInput): Promise<void> {
    // PPro26 ACTION-MODEL: Volume component CÓ SẴN; set param Level qua
    // createKeyframe + createSetValueAction (đường cũ getComponents/setValue
    // KHÔNG tồn tại trên 26).
    const { item } = await this.findTrackItem(input.clipId);
    const level = await this.audioLevelParam(item);
    if (!level?.createKeyframe || !level.createSetValueAction) {
      throw new AdapterError('UXP', 'setAudioGain: không tìm được param Level (Volume) trên clip');
    }
    const kf = await level.createKeyframe(input.gainDb);
    const action = level.createSetValueAction(kf);
    this.invalidateClipCache();
    await this.runTransaction('Chỉnh âm lượng', (compound) => {
      compound.addAction(action);
    });
  }

  /** PPro26 — đọc giá trị gain (Level) hiện tại của clip audio (để hoàn tác). */
  async getAudioGain(clipId: string): Promise<number> {
    const { item } = await this.findTrackItem(clipId);
    const level = await this.audioLevelParam(item);
    // PPro26: getStartValue() trả Keyframe object, số nằm ở `.value` (có thể lồng).
    return kfNumber(await level?.getStartValue?.());
  }

  async addAudioFade(input: AudioFadeInput): Promise<void> {
    // PPro26: fade = 2 keyframe trên Level, mỗi keyframe đặt `.position` (TIME,
    // clip-relative 0..duration) + value (dB). createKeyframe + position +
    // createAddKeyframeAction. (Đường cũ level.addKey KHÔNG tồn tại.)
    const { item } = await this.findTrackItem(input.clipId);
    const level = await this.audioLevelParam(item);
    if (!level?.createKeyframe || !level.createAddKeyframeAction) {
      throw new AdapterError(
        'UXP',
        'addAudioFade: param Level không hỗ trợ keyframe trên host này'
      );
    }
    const [startT, endT] = await Promise.all([item.getStartTime(), item.getEndTime()]);
    const dur = endT.seconds - startT.seconds;
    // Vị trí keyframe clip-relative (0 = đầu clip).
    const t1 = input.type === 'in' ? 0 : Math.max(0, dur - input.durationSec);
    const v1 = input.type === 'in' ? -60 : 0;
    const t2 = input.type === 'in' ? Math.min(dur, input.durationSec) : dur;
    const v2 = input.type === 'in' ? 0 : -60;
    const mkKf = async (val: number, posSec: number): Promise<unknown> => {
      const kf = (await level.createKeyframe!(val)) as { position?: unknown };
      try {
        kf.position = this.secondsToTick(posSec);
      } catch {
        /* position read-only */
      }
      return kf;
    };
    const kf1 = await mkKf(v1, t1);
    const kf2 = await mkKf(v2, t2);
    this.invalidateClipCache();
    await this.runTransaction('Thêm fade âm thanh', (compound) => {
      compound.addAction(level.createAddKeyframeAction!(kf1));
      compound.addAction(level.createAddKeyframeAction!(kf2));
    });
  }

  async muteTrack(sequenceId: string, trackId: string, muted: boolean): Promise<void> {
    await this.mutate('muteTrack', async () => {
      const seq = await this.findSequence(sequenceId);
      // trackId format: "video-N" or "audio-N"
      const [kind, idxStr] = trackId.split('-');
      const idx = Number(idxStr);
      const track = kind === 'video' ? await seq.getVideoTrack(idx) : await seq.getAudioTrack(idx);
      await track.setMute(muted);
    });
  }

  // ─── Text / MOGRT ─────────────────────────────────────────────────────────

  /**
   * A.1 (Track A debt) — Text overlay via MOGRT template.
   *
   * Template resolution order:
   *   1. `input.font` reused as explicit template path override.
   *   2. `DIRECTORAI_MOGRT_TEMPLATE` env var.
   *   3. The "owner-completed" default at
   *      `apps/panel/dist/assets/default-caption.mogrt` (ship this in
   *      the CCX bundle to make the call work out of the box).
   *
   * Without a resolved template the call still throws — but with an
   * actionable message + env var pointer instead of the old generic
   * "not implemented".
   *
   * The actual `project.createMogrtClip(path, time, trackIndex)` call
   * + "Source Text" param wire is wrapped here; live verification on
   * Premiere Pro 2024+ is owner-completed (Track D D.2 gate).
   */
  async addTextOverlay(input: TextOverlayInput): Promise<{ clipId: string }> {
    const templatePath = resolveMogrtTemplatePath(input.font);
    if (!templatePath) {
      throw new AdapterError(
        'UXP',
        `addTextOverlay: no MOGRT template found. ` +
          `Set DIRECTORAI_MOGRT_TEMPLATE env, pass an explicit "font" path, ` +
          `or bundle apps/panel/dist/assets/default-caption.mogrt. ` +
          `Wanted text "${input.text}" at ${input.startTime}s for ${input.duration}s.`
      );
    }
    const project = await this.project();
    const tickStart = this.secondsToTick(input.startTime);
    const projectAny = project as unknown as {
      createMogrtClip?: (
        path: string,
        time: TickTime,
        trackIndex: number
      ) => Promise<{
        getGuid: () => Promise<string>;
        getParamByDisplayName?: (
          n: string
        ) => Promise<{ setValue: (v: string) => Promise<void> } | null>;
      }>;
    };
    if (!projectAny.createMogrtClip) {
      throw new AdapterError(
        'UXP',
        'addTextOverlay: project.createMogrtClip is not available in this PPro build'
      );
    }
    const created = await projectAny.createMogrtClip(templatePath, tickStart, input.trackIndex);
    try {
      const param = await created.getParamByDisplayName?.('Source Text');
      await param?.setValue(input.text);
    } catch {
      // Best-effort — the template may not expose "Source Text".
    }
    return { clipId: await created.getGuid() };
  }

  // ─── Transitions ──────────────────────────────────────────────────────────

  /**
   * A.2 (Track A debt) — Apply transition with probe + fallback.
   *
   * Probe order (each path swallows its own miss and falls through):
   *   1. `ppro.TransitionFactory.createVideoTransition` (PPro 2024+).
   *   2. `track.addTransition(matchName, time, durationTicks)` (PPro 2025+).
   *   3. Throw with actionable diagnostic (no silent no-op).
   *
   * Probing at call time costs one method-existence check —
   * negligible vs the transition operation itself. Live verification
   * locks the API signature (Track D D.2 gate).
   */
  async applyTransition(input: TransitionInput): Promise<void> {
    const durTicks = this.secondsToTick(input.durationSec);
    const matchName = mapTransitionMatchName(input.matchName);

    // C2 — Action model (signature ĐÃ INTROSPECT thật trên Premiere 26):
    //   createVideoTransition(matchName)  // 1 arg
    //   AddTransitionOptions: setDuration / setApplyToStart / setTransitionAlignment
    //   item.createAddVideoTransitionAction(trans, options)  → executeTransaction
    // Nuốt lỗi để rơi xuống probe cũ nếu host khác. (c2err giữ lại để báo cáo.)
    let c2err: unknown;
    try {
      const pp = this.ppro as unknown as {
        TransitionFactory?: { createVideoTransition?: (name: string) => unknown };
        AddTransitionOptions?: new () => {
          setDuration?: (t: TickTime) => void;
          setApplyToStart?: (b: boolean) => void;
        };
      };
      const tf = pp.TransitionFactory;
      if (tf?.createVideoTransition) {
        // Object-lifetime: tạo trans + options TRƯỚC, fetch item TƯƠI NGAY trước
        // khi dùng (item chết nếu giữ qua await createVideoTransition).
        const trans = await tf.createVideoTransition(matchName);
        const options = pp.AddTransitionOptions ? new pp.AddTransitionOptions() : undefined;
        if (options) {
          try {
            options.setDuration?.(durTicks);
            // KHÔNG set applyToStart(true): đã probe live → setApplyToStart(true) khiến
            // executeTransaction trả ok=true nhưng KHÔNG áp transition (no-op im lặng).
            // Để MẶC ĐỊNH = double-sided căn GIỮA cut (chuẩn cross-dissolve/dip, dùng
            // handle 2 bên). Đây là bản vá bug "Thêm chuyển cảnh không áp dụng".
          } catch {
            /* setters tuỳ chọn */
          }
        }
        const { item } = await this.findTrackItem(input.clipIdB);
        if (typeof item.createAddVideoTransitionAction === 'function') {
          this.invalidateClipCache();
          await this.runTransaction('Thêm chuyển cảnh', (compound) => {
            // Gọi như METHOD trên item (giữ this=item) — tách ra gọi rời gây
            // "Illegal invocation".
            const act =
              options !== undefined
                ? item.createAddVideoTransitionAction!(trans, options)
                : item.createAddVideoTransitionAction!(trans);
            compound.addAction(act);
          });
          return;
        }
      }
    } catch (e) {
      c2err = e; // lộ ra ở error cuối thay vì nuốt im
    }
    if (c2err) {
      throw new AdapterError(
        'UXP',
        `applyTransition C2 fail "${input.matchName}": ${c2err instanceof Error ? c2err.message : String(c2err)}`
      );
    }

    const factory = (
      this.ppro as unknown as {
        TransitionFactory?: {
          createVideoTransition?: (name: string, duration: TickTime) => Promise<unknown>;
        };
      }
    ).TransitionFactory;

    // Probe 1 — TransitionFactory (PPro 2024+ documented path)
    if (factory?.createVideoTransition) {
      try {
        const trans = await factory.createVideoTransition(input.matchName, durTicks);
        const { item: clipB } = await this.findTrackItem(input.clipIdB);
        const adder = (clipB as unknown as { addTransition?: (t: unknown) => Promise<void> })
          .addTransition;
        if (adder) {
          await adder.call(clipB, trans);
          return;
        }
      } catch {
        // fall through
      }
    }

    // Probe 2 — per-track addTransition (PPro 2025+ helper)
    try {
      const { item: clipA, track } = await this.findTrackItem(input.clipIdA);
      const adder = (
        track as unknown as {
          addTransition?: (name: string, time: TickTime, dur: TickTime) => Promise<void>;
        }
      ).addTransition;
      if (adder) {
        const endTick = await (
          clipA as unknown as {
            getEndTime?: () => Promise<TickTime>;
          }
        ).getEndTime?.();
        if (endTick) {
          await adder.call(track, input.matchName, endTick, durTicks);
          return;
        }
      }
    } catch {
      // fall through
    }

    throw new AdapterError(
      'UXP',
      `applyTransition: no compatible API found for "${input.matchName}" ` +
        `between ${input.clipIdA}/${input.clipIdB}. Tried TransitionFactory + ` +
        `track.addTransition probes. See docs/guides/uxp-setup.md to verify on PPro 2024+.`
    );
  }

  /**
   * C12 — Xoá chuyển cảnh ở đầu/cuối clip (inverse của applyTransition).
   * Dùng `item.createRemoveVideoTransitionAction(position)` với hằng
   * `VideoTransition.TRANSITIONPOSITION_START/END`. Gọi như METHOD trên item
   * (this=item) để tránh "Illegal invocation".
   */
  async removeTransition(clipId: string, atStart = true): Promise<void> {
    const VT = (this.ppro as unknown as { VideoTransition?: Record<string, unknown> })
      .VideoTransition;
    const pos = atStart ? VT?.TRANSITIONPOSITION_START : VT?.TRANSITIONPOSITION_END;
    const { item } = await this.findTrackItem(clipId);
    if (typeof item.createRemoveVideoTransitionAction !== 'function') {
      throw new AdapterError('UXP', 'removeTransition: createRemoveVideoTransitionAction không có');
    }
    this.invalidateClipCache();
    await this.runTransaction('Xoá chuyển cảnh', (compound) => {
      compound.addAction(item.createRemoveVideoTransitionAction!(pos));
    });
  }

  async listTransitions(): Promise<readonly { matchName: string; displayName: string }[]> {
    // Static list of well-known matchNames used by PPro internally.
    return [
      { matchName: 'CrossDissolve', displayName: 'Cross Dissolve' },
      { matchName: 'DipToBlack', displayName: 'Dip to Black' },
      { matchName: 'DipToWhite', displayName: 'Dip to White' },
      { matchName: 'FilmDissolve', displayName: 'Film Dissolve' },
      { matchName: 'CrossZoom', displayName: 'Cross Zoom' },
      { matchName: 'WhipPan', displayName: 'Whip Pan' },
    ];
  }

  /**
   * DANH SÁCH THẬT chuyển cảnh đã cài (matchName). PPro 2024+ expose
   * `TransitionFactory.getVideoTransitionMatchNames()`. Trả [] nếu API vắng.
   */
  async getAvailableTransitions(): Promise<readonly string[]> {
    const pp = this.ppro as unknown as {
      TransitionFactory?: { getVideoTransitionMatchNames?: () => unknown };
    };
    const tf = pp.TransitionFactory;
    if (!tf || typeof tf.getVideoTransitionMatchNames !== 'function') return [];
    try {
      const r = await tf.getVideoTransitionMatchNames();
      return Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  // ─── Undo ─────────────────────────────────────────────────────────────────

  async beginUndoGroup(_label: string): Promise<void> {
    // Per-operation undo is already handled by lockedAccess() inside mutate();
    // explicit groups are a no-op on the UXP side.
  }

  async endUndoGroup(): Promise<void> {
    // No-op — see beginUndoGroup
  }
}

// Re-export TickTime helper for downstream consumers
export { tickToSeconds };
export const __SECONDS = seconds;
