/**
 * Thin wrapper around UXP premierepro API.
 * Only runs inside the UXP plugin context.
 * Used by the panel to get real Premiere state without going through the server.
 */

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */

import { assessPremiereCompatibility } from './compatibility.js';
import { normalizeWindowsPath, validateSafeSaveRequest } from './safety-contract.js';

// Số build nhúng vào bundle lúc webpack compile (DefinePlugin trong webpack.config.js).
declare const __BUNDLE_BUILD__: number;

// UXP injects 'premierepro' via require() — type-cast as any
const ppro: any =
  typeof require === 'function'
    ? (() => {
        try {
          return require('premierepro');
        } catch {
          return null;
        }
      })()
    : null;

export const isInUXP = ppro !== null;

export function getProjectName(): string {
  if (!ppro) return '(mock — not in UXP)';
  const proj = ppro.getActiveProject?.();
  return proj?.name ?? 'No project';
}

/**
 * UI8 — Đọc độ sáng theme của host (Premiere) để panel đồng bộ. UXP lộ theme
 * qua vài đường khác nhau tùy phiên bản; thử lần lượt, trả 'light'|'dark'|null.
 */
export function getHostTheme(): 'light' | 'dark' | null {
  try {
    // (a) UXP host theme (một số bản: require('uxp').host.uiTheme / theme).
    const uxp =
      typeof require === 'function'
        ? (() => {
            try {
              return require('uxp');
            } catch {
              return null;
            }
          })()
        : null;
    const raw =
      uxp?.host?.uiTheme ??
      uxp?.host?.theme ??
      (typeof document !== 'undefined'
        ? getComputedStyle(document.body).getPropertyValue('--uxp-host-theme')
        : '');
    const s = String(raw ?? '').toLowerCase();
    if (s.includes('light')) return 'light';
    if (s.includes('dark')) return 'dark';
    // (b) prefers-color-scheme (UXP/CEF có thể honor).
    if (typeof window !== 'undefined' && window.matchMedia) {
      if (window.matchMedia('(prefers-color-scheme: light)').matches) return 'light';
      if (window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    }
  } catch {
    // bỏ qua — không chặn render
  }
  return null;
}

/**
 * Tên sequence ĐANG thao tác (= active = tab Timeline đang focus). PPro26 dùng
 * `Project.getActiveProject()` ASYNC (bản sync cũ `ppro.getActiveProject?.()` luôn
 * trượt trên 26). Cho panel poll hiển thị "đang nhắm sequence nào". Nhẹ (chỉ .name).
 */
export async function getActiveSequenceName(): Promise<string | null> {
  if (!ppro) return null;
  const pp = ppro as any;
  try {
    const seq = await (await pp.Project.getActiveProject()).getActiveSequence();
    return seq?.name ?? null;
  } catch {
    return null;
  }
}

/**
 * D5 — Đọc THẲNG active project + sequence từ UXP trong panel (không qua
 * server). Premiere 26 trả Promise nên phải await; bản sync ở trên luôn cho
 * "No project". Dùng đúng `Project.getActiveProject()` như adapter. Trả null
 * khi không ở UXP (caller sẽ fallback sang WS hoặc hiện "giả lập").
 */
export async function readActiveContext(): Promise<{
  project: string;
  projectPath: string;
  sequence: string;
  sequenceId: string;
} | null> {
  if (!ppro) return null;
  let project = 'Chưa có dự án';
  let projectPath = '';
  let sequence = 'Chưa có sequence';
  let sequenceId = '';
  try {
    const proj = await ppro.Project?.getActiveProject?.();
    if (proj) {
      project = proj.name ?? project;
      projectPath = String(proj.path ?? '');
      const seq = await proj.getActiveSequence?.();
      if (seq) {
        sequence = seq.name ?? sequence;
        sequenceId = String(seq.id ?? '');
      }
    }
  } catch {
    return null;
  }
  return { project, projectPath, sequence, sequenceId };
}

/** Read-only runtime capability matrix. This never creates an Action or changes selection. */
export async function readCompatibilityMatrix(): Promise<Record<string, unknown>> {
  const features: Record<string, boolean> = {};
  const mark = (name: string, value: unknown): void => {
    features[name] = typeof value === 'function';
  };
  let hostVersion = 'unknown';
  let uxpVersion = 'unknown';
  let sampleColorLabelIndex: number | null = null;
  try {
    const uxp = require('uxp');
    hostVersion = String(uxp?.host?.version ?? 'unknown');
    uxpVersion = String(uxp?.versions?.uxp ?? 'unknown');
  } catch {
    // The assessment below reports the missing UXP/Premiere surface.
  }

  mark('project.getActiveProject', ppro?.Project?.getActiveProject);
  try {
    const project = await ppro?.Project?.getActiveProject?.();
    mark('project.getActiveSequence', project?.getActiveSequence);
    mark('project.setActiveSequence', project?.setActiveSequence);
    mark('project.lockedAccess', project?.lockedAccess);
    mark('project.executeTransaction', project?.executeTransaction);
    mark('project.deleteSequence', project?.deleteSequence);
    const sequence = await project?.getActiveSequence?.();
    mark('sequence.getVideoTrackCount', sequence?.getVideoTrackCount);
    mark('sequence.getAudioTrackCount', sequence?.getAudioTrackCount);
    mark('sequence.getVideoTrack', sequence?.getVideoTrack);
    mark('sequence.getAudioTrack', sequence?.getAudioTrack);
    mark('sequence.getTimebase', sequence?.getTimebase);
    mark('sequence.getSelection', sequence?.getSelection);
    mark('sequence.setSelection', sequence?.setSelection);
    mark('sequence.clearSelection', sequence?.clearSelection);
    mark('sequence.createCloneAction', sequence?.createCloneAction);

    const selection = await sequence?.getSelection?.();
    mark('selection.getTrackItems', selection?.getTrackItems);
    const track = await sequence?.getVideoTrack?.(0);
    mark('track.getTrackItems', track?.getTrackItems);
    const items = (await track?.getTrackItems?.(1, false)) ?? [];
    const item = items[0];
    mark('trackItem.getProjectItem', item?.getProjectItem);
    // Adobe documents color-label APIs on ProjectItem/ClipProjectItem, not TrackItem.
    const rawProjectItem = await item?.getProjectItem?.();
    const projectItem = ppro?.ClipProjectItem?.cast?.(rawProjectItem) ?? rawProjectItem;
    mark('projectItem.getColorLabelIndex', projectItem?.getColorLabelIndex);
    mark('projectItem.createSetColorLabelAction', projectItem?.createSetColorLabelAction);
    mark('trackItem.getColorLabelIndex', item?.getColorLabelIndex);
    mark('trackItem.createSetColorLabelAction', item?.createSetColorLabelAction);
    mark('trackItem.createSetNameAction', item?.createSetNameAction);
    if (typeof projectItem?.getColorLabelIndex === 'function') {
      sampleColorLabelIndex = Number(await projectItem.getColorLabelIndex());
    }
  } catch {
    // Missing objects stay false/undefined and become explicit gaps.
  }

  return {
    ...assessPremiereCompatibility({ hostVersion, uxpVersion, features }),
    sampleColorLabelIndex,
    mutationPerformed: false,
  };
}

export function echoUtf8(text: unknown): {
  text: string;
  codePointCount: number;
  utf16Length: number;
  mutationPerformed: false;
} {
  if (typeof text !== 'string' || text.length > 256) {
    throw new Error('UTF-8 echo requires a string of at most 256 UTF-16 code units.');
  }
  return {
    text,
    codePointCount: Array.from(text).length,
    utf16Length: text.length,
    mutationPerformed: false,
  };
}

export async function evalExtendScript(script: string): Promise<string> {
  if (!ppro) return `[mock] would eval: ${script}`;
  // ppro.evaluateExtendScript is available in some versions
  const result = await ppro.evaluateExtendScript?.(script);
  return String(result);
}

/**
 * A1 — Liệt kê toàn bộ tên method/property của một object UXP, kể cả
 * trên prototype chain (UXP objects để method trên prototype). Dùng để
 * khám phá API thật của Premiere 26 lúc chạy.
 */
function listMembers(obj: unknown): string[] {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return [];
  const seen = new Set<string>();
  let cur: object | null = obj as object;
  let depth = 0;
  while (cur && cur !== Object.prototype && depth < 6) {
    for (const k of Object.getOwnPropertyNames(cur)) {
      if (k === 'constructor') continue;
      seen.add(k);
    }
    cur = Object.getPrototypeOf(cur) as object | null;
    depth++;
  }
  return [...seen].sort();
}

/** Lọc các member là "action factory" (create*Action / *Action). */
function actionFactories(members: string[]): string[] {
  return members.filter((m) => /action/i.test(m));
}

/**
 * A1 — Dump API surface thật của Premiere 26. Gọi qua RPC _debug.introspect.
 * Trả về cây method của: module, project, sequence, track, trackItem,
 * cùng danh sách action-factory tìm được ở mỗi cấp.
 */
/**
 * CHẨN ĐOÁN TƯƠNG THÍCH PREMIERE — dò version host + sự CÓ MẶT/arity của MỌI API UXP mà
 * plugin phụ thuộc. Dùng khi plugin chạy trên bản Premiere khác (vd 26.3) mà feature lỗi:
 * chạy trên CẢ HAI máy rồi SO BẢNG -> lộ ngay API nào MISSING/đổi số tham số.
 */
export async function hostInfo(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const pp = ppro as any;
  // Số build ĐÓNG VÀO bundle (DefinePlugin) = bản CODE panel đang chạy THẬT. So với badge
  // (.dai-state trên đĩa): nếu bundleBuild < badge -> bundle CHƯA nạp lại -> KHỞI ĐỘNG LẠI
  // PREMIERE. Đây là chốt phân biệt "code cũ trong RAM" với lỗi logic thật.
  out.bundleBuild = typeof __BUNDLE_BUILD__ !== 'undefined' ? __BUNDLE_BUILD__ : 0;
  try {
    const uxp: any = require('uxp');
    out.uxpVersion = uxp?.versions?.uxp ?? '?';
    out.hostName = uxp?.host?.name ?? '?';
    out.hostVersion = uxp?.host?.version ?? '?'; // <- PHIÊN BẢN PREMIERE
  } catch {
    out.uxpErr = 'require(uxp) fail';
  }
  try {
    out.pproVersion = pp?.version ?? '?';
  } catch {
    /* */
  }

  const api: Record<string, string> = {};
  const mark = (k: string, v: unknown): void => {
    api[k] =
      typeof v === 'function'
        ? `fn(${(v as { length: number }).length})`
        : v === undefined || v === null
          ? '** MISSING **'
          : typeof v;
  };
  // static factories
  mark('Project.getActiveProject', pp?.Project?.getActiveProject);
  mark('SequenceEditor.getEditor', pp?.SequenceEditor?.getEditor);
  mark('TickTime.createWithSeconds', pp?.TickTime?.createWithSeconds);
  mark('ClipProjectItem.cast', pp?.ClipProjectItem?.cast);
  mark('FolderItem.cast', pp?.FolderItem?.cast);
  mark('VideoFilterFactory.createComponent', pp?.VideoFilterFactory?.createComponent);
  mark('SequenceUtils.performSceneEditDetection', pp?.SequenceUtils?.performSceneEditDetectionOnSelection);
  mark('LumetriLook.createFromFile', pp?.LumetriLook?.createFromFile);
  mark('LUT.load', pp?.LUT?.load);
  try {
    const proj = await pp?.Project?.getActiveProject?.();
    out.hasProject = !!proj;
    if (proj) {
      for (const k of [
        'executeTransaction', 'lockedAccess', 'getActiveSequence', 'getRootItem',
        'importFiles', 'createSequenceFromMedia', 'importSequences',
      ])
        mark('proj.' + k, proj[k]);
      const seq = await proj.getActiveSequence?.();
      out.hasSequence = !!seq;
      if (seq) {
        for (const k of [
          'getVideoTrack', 'getVideoTrackCount', 'getAudioTrack', 'getSelection',
          'getEndTime', 'setPlayerPosition', 'getSettings', 'createEmptySelection',
        ])
          mark('seq.' + k, seq[k]);
        try {
          const ed = pp.SequenceEditor.getEditor(seq);
          for (const k of [
            'createOverwriteItemAction', 'createInsertProjectItemAction', 'createRemoveItemsAction',
          ])
            mark('editor.' + k, ed?.[k]);
        } catch (e) {
          api['editor.*'] = 'getEditor THREW: ' + String((e as Error).message).slice(0, 60);
        }
        try {
          const t = await seq.getVideoTrack?.(0);
          mark('track.getTrackItems', t?.getTrackItems);
          const items = (await t?.getTrackItems?.(1, false)) ?? [];
          out.trackItemCount = items.length;
          if (items[0])
            for (const k of [
              'getStartTime', 'getEndTime', 'getInPoint', 'getOutPoint', 'getDuration',
              'getProjectItem', 'getName', 'createSetNameAction',
              'createSetColorLabelAction', 'getColorLabelIndex',
            ])
              mark('item.' + k, items[0][k]);
        } catch (e) {
          api['track.*'] = 'THREW: ' + String((e as Error).message).slice(0, 60);
        }
        try {
          const st = await seq.getSettings?.();
          const spf = Number(st?.videoFrameRate?.seconds ?? 0);
          out.seqFps = spf > 0 ? Math.round((1 / spf) * 1000) / 1000 : 'getSettings KHONG tra videoFrameRate';
        } catch (e) {
          out.seqFps = 'getSettings THREW: ' + String((e as Error).message).slice(0, 60);
        }
        // TRACK V1 khóa? (nguyên nhân phổ biến "ghi không lên timeline dù báo xong")
        try {
          const t0 = await seq.getVideoTrack(0);
          out.v1Locked =
            typeof t0?.isLocked === 'function'
              ? await t0.isLocked()
              : typeof t0?.locked !== 'undefined'
                ? t0.locked
                : '? (không có API isLocked)';
        } catch {
          /* */
        }
        // WRITE SELF-TEST: đổi TÊN clip[0] rồi ĐỌC LẠI -> chứng minh project có NHẬN ghi
        // không. FAIL = track khóa / read-only -> đúng gốc "đổ màu không áp".
        try {
          const t0 = await seq.getVideoTrack(0);
          const its0 = (await t0.getTrackItems(1, false)) ?? [];
          const it0 = its0[0];
          if (it0?.createSetNameAction && it0.getName) {
            const orig = String(await it0.getName());
            const probe = orig + ' ✱'; // marker tạm (sẽ đổi lại)
            const projW = await pp.Project.getActiveProject();
            await projW.executeTransaction(
              (c: any) => c.addAction(it0.createSetNameAction(probe)),
              'write self-test'
            );
            const re = (await (await seq.getVideoTrack(0)).getTrackItems(1, false)) ?? [];
            const after = String((await re[0]?.getName?.()) ?? '');
            out.writeTest =
              after === probe ? 'OK — ghi lên timeline ĐƯỢC' : 'FAIL — ghi KHÔNG lên (track khóa? / read-only?)';
            // đổi lại tên gốc
            const rr = (await (await seq.getVideoTrack(0)).getTrackItems(1, false)) ?? [];
            if (rr[0]?.createSetNameAction)
              await projW.executeTransaction(
                (c: any) => c.addAction(rr[0].createSetNameAction(orig)),
                'write self-test restore'
              );
          } else {
            out.writeTest = '? (clip[0] không có createSetNameAction)';
          }
        } catch (e) {
          out.writeTest = 'THREW: ' + String((e as Error).message).slice(0, 70);
        }
      }
    }
  } catch (e) {
    out.probeErr = String((e as Error).message).slice(0, 120);
  }
  out.api = api;
  out.missing = Object.entries(api)
    .filter(([, v]) => v.includes('MISSING') || v.includes('THREW'))
    .map(([k, v]) => `${k}=${v}`);
  return out;
}

export async function introspectPremiereApi(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const out: Record<string, unknown> = {};

  out.module = listMembers(ppro);
  out.moduleActions = actionFactories(out.module as string[]);

  // Project
  const proj = await ppro.Project?.getActiveProject?.();
  if (!proj) {
    out.note = 'no active project';
    return out;
  }
  const projMembers = listMembers(proj);
  out.project = projMembers;
  out.projectActions = actionFactories(projMembers);

  // Sequence
  const seq = await proj.getActiveSequence?.();
  if (seq) {
    const seqMembers = listMembers(seq);
    out.sequence = seqMembers;
    out.sequenceActions = actionFactories(seqMembers);

    // First video track + first track item
    try {
      const vCount = await seq.getVideoTrackCount?.();
      if (vCount && vCount > 0) {
        const track = await seq.getVideoTrack?.(0);
        if (track) {
          const trackMembers = listMembers(track);
          out.track = trackMembers;
          out.trackActions = actionFactories(trackMembers);

          const items = await track.getTrackItems?.(1, false);
          if (items && items.length > 0) {
            const item = items[0];
            const itemMembers = listMembers(item);
            out.trackItem = itemMembers;
            out.trackItemActions = actionFactories(itemMembers);

            // ProjectItem of that clip
            try {
              const pi = await item.getProjectItem?.();
              if (pi) {
                const piMembers = listMembers(pi);
                out.projectItem = piMembers;
                out.projectItemActions = actionFactories(piMembers);
              }
            } catch {
              // skip
            }
          }
        }
      }
    } catch (e) {
      out.trackError = e instanceof Error ? e.message : String(e);
    }

    // Markers object
    try {
      const markers = (seq as { markers?: unknown }).markers;
      if (markers) {
        const mMembers = listMembers(markers);
        out.markers = mMembers;
        out.markersActions = actionFactories(mMembers);
      }
    } catch {
      // skip
    }
  } else {
    out.note = 'no active sequence';
  }

  // B8/B9 — deep-dump color + transition factories (static class members).
  const pp = ppro as Record<string, unknown>;
  const dumpStatic = (name: string): void => {
    try {
      const cls = pp[name];
      if (cls) out[`static_${name}`] = listMembers(cls);
    } catch (e) {
      out[`static_${name}_err`] = e instanceof Error ? e.message : String(e);
    }
  };
  for (const n of [
    'TransitionFactory',
    'AddTransitionOptions',
    'VideoTransition',
    'VideoFilterFactory',
    'VideoComponentChain',
    'VideoFilterComponent',
    'Color',
    'ComponentFactory',
    'Markers',
    'Marker',
    'MarkerType',
    // ADJ-LAYER spike — tìm API tạo/chèn adjustment layer.
    'SequenceEditor',
    'ProjectUtils',
    'SequenceUtils',
    'ProjectItem',
    'ClipProjectItem',
    'FolderItem',
    'Project',
  ]) {
    dumpStatic(n);
  }
  // ADJ-LAYER — quét MỌI member toàn module có chữ 'adjust' (bất kể hoa thường).
  try {
    const all = listMembers(ppro);
    out.adjustLikeModule = all.filter((m) => /adjust/i.test(String(m)));
    // Dò sâu instance SequenceEditor nếu tạo được từ sequence đang mở.
    const proj2 = await ppro.Project?.getActiveProject?.();
    const seq2 = await proj2?.getActiveSequence?.();
    const SeqEd = (ppro as Record<string, unknown>).SequenceEditor as
      | { getEditor?: (s: unknown) => unknown }
      | (new (s: unknown) => unknown)
      | undefined;
    if (SeqEd && seq2) {
      let inst: unknown;
      try {
        const getEd = (SeqEd as { getEditor?: (s: unknown) => unknown }).getEditor;
        inst = getEd ? getEd.call(SeqEd, seq2) : new (SeqEd as new (s: unknown) => unknown)(seq2);
      } catch (e) {
        out.seqEditorCtorErr = e instanceof Error ? e.message : String(e);
      }
      if (inst) out.seqEditorInstance = listMembers(inst);
    }
  } catch (e) {
    out.adjustProbeErr = e instanceof Error ? e.message : String(e);
  }

  // C11 — Markers PPro26: KHÔNG ở seq.markers. Dò pattern truy cập đúng.
  try {
    const Markers = pp.Markers as Record<string, (arg: unknown) => unknown> | undefined;
    const seqM = await proj.getActiveSequence?.();
    if (Markers && seqM) {
      for (const fn of ['getMarkers', 'getMarkersForSequence', 'create', 'getMarker']) {
        try {
          const ms = await Markers[fn]?.(seqM);
          out[`Markers_${fn}_seq`] = Array.isArray(ms)
            ? `array len=${ms.length}`
            : ms === undefined
              ? 'undefined'
              : typeof ms;
          if (Array.isArray(ms) && ms.length > 0) out.markerInstance = listMembers(ms[0]);
        } catch (e) {
          out[`Markers_${fn}_err`] = e instanceof Error ? e.message : String(e);
        }
      }
      // PPro26: new ppro.Markers(seq) → instance dùng action model.
      try {
        const inst = new (pp.Markers as new (s: unknown) => Record<string, unknown>)(seqM);
        out.Markers_instance = listMembers(inst);
        const addFn = inst.createAddMarkerAction as { length?: number } | undefined;
        const rmFn = inst.createRemoveMarkerAction as { length?: number } | undefined;
        out.addMarkerArity = addFn?.length ?? null;
        out.removeMarkerArity = rmFn?.length ?? null;
        const getFn = inst.getMarkers as (() => unknown) | undefined;
        const ms = await getFn?.call(inst);
        out.getMarkersType = Array.isArray(ms) ? `array len=${ms.length}` : typeof ms;
        if (Array.isArray(ms) && ms.length > 0) out.existingMarker = listMembers(ms[0]);
      } catch (e) {
        out.Markers_ctor_err = e instanceof Error ? e.message : String(e);
      }
      // Marker class: constructable? dump instance members.
      try {
        const inst2 = new (pp.Marker as new () => unknown)();
        out.Marker_newInstance = listMembers(inst2);
      } catch (e) {
        out.Marker_ctor_err = e instanceof Error ? e.message : String(e);
      }
    }
  } catch (e) {
    out.markersProbeErr = e instanceof Error ? e.message : String(e);
  }

  // getComponentChain() of the first track item → chain + first component members.
  try {
    const seq2 = await proj.getActiveSequence?.();
    const track = await seq2?.getVideoTrack?.(0);
    const items = await track?.getTrackItems?.(1, false);
    const item = items?.[0];
    const chain = await (
      item as { getComponentChain?: () => Promise<unknown> }
    )?.getComponentChain?.();
    if (chain) {
      out.componentChain = listMembers(chain);
      const count = await (
        chain as { getComponentCount?: () => Promise<number> }
      ).getComponentCount?.();
      out.componentCount = count ?? null;
      if (count && count > 0) {
        const comp = await (
          chain as { getComponentAtIndex?: (i: number) => Promise<unknown> }
        ).getComponentAtIndex?.(0);
        if (comp) {
          out.firstComponent = listMembers(comp);
          // C2/C3 — param API của component (để set exposure/màu).
          try {
            const c = comp as {
              getMatchName?: () => Promise<string>;
              getParamCount?: () => Promise<number>;
              getParam?: (i: number) => Promise<unknown>;
            };
            out.firstComponentMatchName = await c.getMatchName?.();
            const pc = await c.getParamCount?.();
            out.firstComponentParamCount = pc ?? null;
            if (pc && pc > 0) {
              const param = await c.getParam?.(0);
              if (param) {
                out.firstParam = listMembers(param);
                out.firstParamName = await (
                  param as { getDisplayName?: () => Promise<string> }
                ).getDisplayName?.();
              }
            }
          } catch (e) {
            out.paramErr = e instanceof Error ? e.message : String(e);
          }
        }
      }
    }
  } catch (e) {
    out.componentChainErr = e instanceof Error ? e.message : String(e);
  }

  // C2/C3 — danh sách matchName hợp lệ + AddTransitionOptions instance.
  try {
    const tf = pp.TransitionFactory as {
      getVideoTransitionMatchNames?: () => Promise<string[]>;
    };
    out.transitionMatchNames = (await tf?.getVideoTransitionMatchNames?.())?.slice(0, 40);
  } catch (e) {
    out.transitionMatchNamesErr = e instanceof Error ? e.message : String(e);
  }
  try {
    const vff = pp.VideoFilterFactory as {
      getMatchNames?: () => Promise<string[]>;
      getDisplayNames?: () => Promise<string[]>;
    };
    const names = (await vff?.getMatchNames?.()) ?? [];
    const disp = (await vff?.getDisplayNames?.()) ?? [];
    // Lọc các filter liên quan màu (Lumetri/Color) để dễ tìm.
    out.filterColorMatchNames = names.filter((n) => /lumetri|color|colour/i.test(String(n)));
    out.filterColorDisplayNames = disp.filter((n) => /lumetri|color|colour/i.test(String(n)));
    out.filterCount = names.length;
  } catch (e) {
    out.filterMatchNamesErr = e instanceof Error ? e.message : String(e);
  }
  try {
    const AddTO = pp.AddTransitionOptions as (new () => unknown) | undefined;
    if (AddTO) out.addTransitionOptionsInstance = listMembers(new AddTO());
  } catch (e) {
    out.addTransitionOptionsErr = e instanceof Error ? e.message : String(e);
  }

  // ĐƯỜNG DẪN FILE — chẩn đoán giá trị THẬT từng accessor trên 1 clip thật.
  // Quyết định liệu plugin có TỰ lấy được path (khỏi nhập tay) hay không.
  try {
    const seqP = await proj.getActiveSequence?.();
    const trk = await seqP?.getVideoTrack?.(0);
    const its = await trk?.getTrackItems?.(1, false);
    const it0 = its?.[0];
    const pji = await (it0 as { getProjectItem?: () => Promise<unknown> })?.getProjectItem?.();
    if (pji) {
      const pi = pji as Record<string, unknown> & {
        name?: string;
        getMediaFilePath?: () => Promise<string> | string;
        getMediaPath?: () => Promise<string> | string;
        getFilePath?: () => Promise<string> | string;
      };
      out.projItemName = pi.name;
      out.projItemMembers = listMembers(pji);
      const tryRaw = async (label: string, fn?: () => Promise<string> | string): Promise<void> => {
        if (typeof fn !== 'function') {
          out[`path_${label}`] = '(no method)';
          return;
        }
        try {
          out[`path_${label}`] = await fn();
        } catch (e) {
          out[`path_${label}`] = `ERR: ${e instanceof Error ? e.message : String(e)}`;
        }
      };
      await tryRaw('getMediaFilePath', pi.getMediaFilePath?.bind(pi));
      await tryRaw('getMediaPath', pi.getMediaPath?.bind(pi));
      await tryRaw('getFilePath', pi.getFilePath?.bind(pi));
      out.path_mediaFilePath_prop = (pi as { mediaFilePath?: unknown }).mediaFilePath ?? '(none)';

      // PATH-FIX — đường ĐÚNG: cast ProjectItem → ClipProjectItem rồi gọi
      // getMediaFilePath() (sync). Đây là cái ta kỳ vọng trả FULL PATH.
      try {
        const CPI = pp.ClipProjectItem as { cast?: (it: unknown) => unknown } | undefined;
        out.has_ClipProjectItem_cast = typeof CPI?.cast === 'function';
        const clip = CPI?.cast?.(pji) as
          | { getMediaFilePath?: () => unknown; getMembers?: unknown }
          | null
          | undefined;
        out.cast_ok = !!clip;
        if (clip) {
          const c2 = clip as any;
          out.cast_members = listMembers(clip);
          // AWAIT getMediaFilePath (đây là cái timelineSegments dùng) + lý do nếu rỗng.
          try {
            out.cast_getMediaFilePath_awaited = await c2.getMediaFilePath?.();
          } catch (e) {
            out.cast_getMediaFilePath_err = e instanceof Error ? e.message : String(e);
          }
          // Thử các đường thay thế để biết đường nào CÓ path thật.
          try {
            const m = await c2.getMedia?.();
            out.cast_getMedia_members = m ? listMembers(m) : null;
            out.cast_getMedia_path = m ? (m.path ?? m.filePath ?? m.mediaFilePath ?? null) : null;
          } catch (e) {
            out.cast_getMedia_err = e instanceof Error ? e.message : String(e);
          }
          try {
            out.cast_getProxyPath = await c2.getProxyPath?.();
          } catch (e) {
            out.cast_getProxyPath_err = e instanceof Error ? e.message : String(e);
          }
          try {
            out.cast_getOriginatingProjectPath = await c2.getOriginatingProjectPath?.();
          } catch {
            /* */
          }
        }
      } catch (e) {
        out.castErr = e instanceof Error ? e.message : String(e);
      }
    }
  } catch (e) {
    out.pathDiagErr = e instanceof Error ? e.message : String(e);
  }

  // C3 — tạo (chưa gắn) 1 Lumetri component để dump tên param (displayName).
  try {
    const vff = pp.VideoFilterFactory as {
      createComponent?: (n: string) => Promise<unknown>;
    };
    const lum = await vff?.createComponent?.('AE.ADBE Lumetri');
    if (lum) {
      const c = lum as {
        getParamCount?: () => Promise<number>;
        getParam?: (i: number) => Promise<unknown>;
      };
      const pcount = (await c.getParamCount?.()) ?? 0;
      out.lumetriParamCount = pcount;
      const names: string[] = [];
      for (let i = 0; i < Math.min(pcount, 60); i++) {
        const param = (await c.getParam?.(i)) as { getDisplayName?: () => Promise<string> } | null;
        names.push((await param?.getDisplayName?.()) ?? `#${i}`);
      }
      out.lumetriParamNames = names;
    }
  } catch (e) {
    out.lumetriParamErr = e instanceof Error ? e.message : String(e);
  }

  return out;
}

/**
 * C11/C12 — Probe THỰC NGHIỆM: thử nhiều dạng signature createAddMarkerAction,
 * đo số marker trước/sau qua executeTransaction, dạng nào +1 là ĐÚNG. Tự dọn
 * marker đã thêm (createRemoveMarkerAction). Gọi qua RPC _debug.markerProbe.
 */
export async function markerAddProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const out: Record<string, unknown> = {};
  const pp = ppro as Record<string, unknown>;
  const MarkersC = pp.Markers as (new (s: unknown) => MarkersInst) | undefined;
  const MarkerC = pp.Marker as
    | ((new (t?: unknown) => unknown) & { MARKER_TYPE_COMMENT?: unknown })
    | undefined;
  const TickTime = pp.TickTime as { createWithSeconds?: (s: number) => unknown } | undefined;
  if (!MarkersC || !MarkerC || !TickTime?.createWithSeconds) {
    return { error: 'Markers/Marker/TickTime missing' };
  }
  const tick = (s: number): unknown => TickTime.createWithSeconds!(s);
  const typeComment = MarkerC.MARKER_TYPE_COMMENT ?? 'Comment';

  // Object UXP chết qua await ("Connection to object lost") → LUÔN lấy proj+seq
  // TƯƠI ngay trước khi dùng, KHÔNG giữ qua await.
  interface FreshProj {
    executeTransaction: (
      cb: (c: { addAction: (a: unknown) => void }) => void,
      l: string
    ) => Promise<boolean>;
    getActiveSequence: () => Promise<unknown>;
  }
  const freshProj = async (): Promise<FreshProj> =>
    (await (
      pp.Project as { getActiveProject: () => Promise<unknown> }
    ).getActiveProject()) as FreshProj;

  const countMarkers = async (): Promise<number> => {
    try {
      const proj = await freshProj();
      const seq = await proj.getActiveSequence();
      const ms = await new MarkersC(seq).getMarkers();
      return Array.isArray(ms) ? ms.length : 0;
    } catch {
      return -1;
    }
  };

  const tryVariant = async (label: string, build: (M: MarkersInst) => unknown): Promise<void> => {
    const before = await countMarkers();
    const proj = await freshProj();
    const seq = await proj.getActiveSequence();
    let act: unknown;
    try {
      act = build(new MarkersC(seq)); // sync — không await giữa fetch seq và dùng
    } catch (e) {
      out[label] =
        `createAction threw: ${(e instanceof Error ? e.message : String(e)).slice(0, 90)}`;
      return;
    }
    try {
      const ok = await proj.executeTransaction((c) => c.addAction(act), `probe ${label}`);
      const after = await countMarkers();
      out[label] = `ok=${ok} count ${before}->${after}${after > before ? ' ✓✓ ADDED' : ''}`;
      if (after > before) {
        try {
          const projA = await freshProj();
          const seqA = await projA.getActiveSequence();
          const ms = (await new MarkersC(seqA).getMarkers()) as {
            getName?: () => Promise<string>;
            getStart?: () => Promise<{ seconds?: number }>;
            getType?: () => Promise<string>;
          }[];
          const last = ms[ms.length - 1];
          out[`${label}_added`] = {
            name: await last.getName?.(),
            start: (await last.getStart?.())?.seconds,
            type: await last.getType?.(),
          };
          const projB = await freshProj();
          const seqB = await projB.getActiveSequence();
          await projB.executeTransaction(
            (c) => c.addAction(new MarkersC(seqB).createRemoveMarkerAction(last)),
            'probe cleanup'
          );
          out[`${label}_cleaned`] = (await countMarkers()) === before;
        } catch (e) {
          out[`${label}_cleanupErr`] = (e instanceof Error ? e.message : String(e)).slice(0, 90);
        }
      }
    } catch (e) {
      out[label] = `tx threw: ${(e instanceof Error ? e.message : String(e)).slice(0, 90)}`;
    }
  };

  const T = tick(7);
  await tryVariant('v1_time', (M) => M.createAddMarkerAction(T));
  await tryVariant('v2_time_type', (M) => M.createAddMarkerAction(T, typeComment));
  await tryVariant('v3_time_type_name', (M) => M.createAddMarkerAction(T, typeComment, 'PROBE'));
  await tryVariant('v4_time_name', (M) => M.createAddMarkerAction(T, 'PROBE'));
  await tryVariant('v5_newMarker', (M) => M.createAddMarkerAction(new MarkerC()));
  await tryVariant('v6_newMarkerTime', (M) => M.createAddMarkerAction(new MarkerC(T)));
  await tryVariant('v7_marker_time', (M) => M.createAddMarkerAction(new MarkerC(), T));
  return out;
}

interface MarkersInst {
  getMarkers(): Promise<unknown[]> | unknown[];
  createAddMarkerAction(...args: unknown[]): unknown;
  createRemoveMarkerAction(marker: unknown): unknown;
}

/**
 * C12b — Marker ADD + COLOR với CHỮ KÝ ĐÚNG (Adobe docs): createAddMarkerAction(
 *   Name:string, markerType?:string, startTime?:TickTime, duration?:TickTime, comments?:string)
 * — arg ĐẦU là NAME (probe cũ truyền TickTime đầu → sai). Bọc
 * project.lockedAccess(()=>executeTransaction(...)) (pattern đã crack INSERT).
 * Thử thêm màu qua createSetColorIdAction/createSetColorByIndexAction. Gọi `_debug.markerColorProbe`.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
export async function markerColorProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as any;
  const out: Record<string, unknown> = {};
  const Markers = pp.Markers;
  const Marker = pp.Marker;
  const TickTime = pp.TickTime;
  if (!Markers || !TickTime?.createWithSeconds) return { error: 'Markers/TickTime missing' };
  const cnt = async (): Promise<number> => {
    try {
      const p = await pp.Project.getActiveProject();
      const s = await p.getActiveSequence();
      const ms = await new Markers(s).getMarkers();
      return Array.isArray(ms) ? ms.length : -1;
    } catch {
      return -1;
    }
  };
  const typeComment = Marker?.MARKER_TYPE_COMMENT ?? 'Comment';
  const before = await cnt();
  out.before = before;
  try {
    const proj = await pp.Project.getActiveProject();
    const seq = await proj.getActiveSequence();
    const markers = new Markers(seq);
    const start = TickTime.createWithSeconds(5);
    const dur = TickTime.createWithSeconds(0.1);
    // Pattern Adobe: lockedAccess(()=>executeTransaction(cb)), tạo action TRONG cb.
    const ok = await proj.lockedAccess(() =>
      proj.executeTransaction((ca: any) => {
        const act = markers.createAddMarkerAction(
          'DirectorAI PROBE',
          typeComment,
          start,
          dur,
          'directorai test'
        );
        ca.addAction(act);
      }, 'add marker (correct sig)')
    );
    out.add_ok = ok;
    out.after = await cnt();
    out.added = (out.after as number) > before;
  } catch (e) {
    out.add_err = (e instanceof Error ? e.message : String(e)).slice(0, 140);
  }
  // Dọn marker test (nếu thêm được) + thử đổi MÀU marker đó trước khi xoá.
  if (out.added) {
    try {
      const proj = await pp.Project.getActiveProject();
      const seq = await proj.getActiveSequence();
      const markers = new Markers(seq);
      const ms = (await markers.getMarkers()) as any[];
      const last = ms[ms.length - 1];
      // thử các method màu (introspect thấy createSetColorByIndexAction / createSetColorId)
      for (const m of [
        'createSetColorByIndexAction',
        'createSetColorIdAction',
        'createSetColorAction',
      ]) {
        if (typeof last?.[m] === 'function') {
          try {
            await proj.lockedAccess(() =>
              proj.executeTransaction((ca: any) => ca.addAction(last[m](2)), 'set marker color')
            );
            out.color_method = m;
            out.color_ok = true;
            break;
          } catch (e) {
            out[`${m}_err`] = (e instanceof Error ? e.message : String(e)).slice(0, 80);
          }
        }
      }
      // dọn
      await proj.lockedAccess(() =>
        proj.executeTransaction(
          (ca: any) => ca.addAction(markers.createRemoveMarkerAction(last)),
          'cleanup marker'
        )
      );
      out.cleaned = (await cnt()) === before;
    } catch (e) {
      out.cleanup_err = (e instanceof Error ? e.message : String(e)).slice(0, 100);
    }
  }
  return out;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RECUT — đọc các đoạn ĐÃ CẮT trên timeline hiện tại để Phân tích cảnh quay THẲNG
 * (không cần chọn video/phân-mảnh-sidecar lại). Mỗi clip video → {sourcePath (qua
 * ClipProjectItem.cast→getMediaFilePath), inSec/outSec (in/out NGUỒN), timelineStart}.
 * Gọi qua `recut.timelineSegments` (composite recut.analyzeTimeline forward tới đây).
 */
export async function recutTimelineSegments(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as any;
  const out: any = { segments: [], errors: [] };
  try {
    const proj = await pp.Project.getActiveProject();
    const seq = await proj.getActiveSequence();
    if (!seq) return { error: 'Không có sequence đang mở.' };
    out.sequenceName = seq.name ?? null;
    out.sequenceId = seq.guid?.toString?.() ?? null;
    out.ticksPerFrame = String(seq.getTimebase ? await seq.getTimebase() : '');
    const CPI = pp.ClipProjectItem;
    const n = (await seq.getVideoTrackCount?.()) ?? 1;
    const segs: any[] = [];
    for (let ti = 0; ti < n; ti++) {
      const track = await seq.getVideoTrack?.(ti);
      if (!track) continue;
      const items = await track.getTrackItems?.(1, false); // 1 = video, bỏ empty
      if (!Array.isArray(items)) continue;
      for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
        const it = items[itemIndex];
        try {
          const start = await it.getStartTime?.();
          const end = await it.getEndTime?.();
          const inP = await it.getInPoint?.();
          const outP = await it.getOutPoint?.();
          const inSec = Number(inP?.seconds ?? 0);
          const outSec = Number(outP?.seconds ?? 0);
          let sourcePath = '';
          const pi = await it.getProjectItem?.();
          let projectItemId = '';
          if (pi) {
            try {
              projectItemId = String((await pi.getId?.()) ?? '');
            } catch {
              /* identity remains empty and is rejected by V2 preflight */
            }
            const clip: any = CPI?.cast?.(pi) ?? pi;
            // 1) đường chính: getMediaFilePath (bọc try — clip offline/lỗi không chặn).
            try {
              if (clip?.getMediaFilePath) {
                const p = await clip.getMediaFilePath();
                if (p) sourcePath = String(p);
              }
            } catch {
              /* thử fallback */
            }
            // 2) fallback: getMedia().path/filePath (khi getMediaFilePath rỗng/lỗi).
            if (!sourcePath) {
              try {
                const m = await clip?.getMedia?.();
                const p = m?.path ?? m?.filePath ?? m?.mediaFilePath;
                if (p) sourcePath = String(p);
              } catch {
                /* */
              }
            }
            // 3) fallback cuối: getProxyPath (đề phòng chỉ có proxy).
            if (!sourcePath) {
              try {
                const p = await clip?.getProxyPath?.();
                if (p) sourcePath = String(p);
              } catch {
                /* */
              }
            }
          }
          segs.push({
            name: (await it.getName?.()) ?? '',
            projectItemId,
            sourcePath: sourcePath.replace(/\\/g, '/'),
            inSec,
            outSec,
            durationSec: Math.max(0, outSec - inSec),
            timelineStart: Number(start?.seconds ?? 0),
            timelineEnd: Number(end?.seconds ?? 0),
            sourceInTicks: String(inP?.ticks ?? ''),
            sourceOutTicks: String(outP?.ticks ?? ''),
            timelineStartTicks: String(start?.ticks ?? ''),
            timelineEndTicks: String(end?.ticks ?? ''),
            track: ti,
            itemIndex,
          });
        } catch {
          out.errors.push({ track: ti, itemIndex, code: 'SEGMENT_READ_FAILED' });
        }
      }
    }
    segs.sort((a, b) => a.timelineStart - b.timelineStart);
    out.segments = segs;
    out.errorCount = out.errors.length;
    return out;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * I-021 recovery bootstrap. Creates a brand-new Premiere project, imports one
 * source media item, creates a clean one-clip sequence and saves only the new
 * project. It never saves or mutates the previously active project/sequence.
 */
export async function createCleanProjectFromMedia(params: {
  projectPath: string;
  sourcePath: string;
  sequenceName?: string;
}): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as any;
  const projectPath = String(params.projectPath ?? '').trim();
  const sourcePath = String(params.sourcePath ?? '').trim();
  const sequenceName = String(params.sequenceName ?? 'DIRECTORAI I021 CLEAN BASELINE')
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 100);
  if (!/^[a-z]:[\\/].+\.prproj$/i.test(projectPath)) {
    throw new Error('Clean project path must be an absolute Windows .prproj path.');
  }
  if (!/^[a-z]:[\\/].+\.(mp4|mov|mxf|avi|mkv|webm)$/i.test(sourcePath)) {
    throw new Error('Source path must be an absolute supported video path.');
  }
  const norm = (value: string): string => value.replace(/\\/g, '/').toLowerCase();
  const previous = await pp.Project.getActiveProject();
  if (previous && norm(String(previous.path ?? '')) === norm(projectPath)) {
    throw new Error('Refusing to overwrite the currently active project.');
  }

  const cleanProject = await pp.Project.createProject(projectPath);
  if (!cleanProject) throw new Error('Premiere did not create the clean project.');
  const root = await cleanProject.getRootItem();
  const imported = await cleanProject.importFiles([sourcePath], true, root, false);
  if (!imported) throw new Error('Premiere did not import the source media.');

  const allItems: any[] = [];
  const collect = async (folder: any): Promise<void> => {
    let children: any[] = [];
    try {
      const value = await folder.getItems?.();
      if (Array.isArray(value)) children = value;
    } catch {
      return;
    }
    for (const child of children) {
      allItems.push(child);
      await collect(child);
    }
  };
  await collect(root);
  const CPI = pp.ClipProjectItem;
  let sourceItem: any = null;
  for (const item of allItems) {
    try {
      const clip = CPI?.cast?.(item) ?? item;
      const mediaPath = String((await clip.getMediaFilePath?.()) ?? '');
      if (mediaPath && norm(mediaPath) === norm(sourcePath)) {
        sourceItem = clip;
        break;
      }
    } catch {
      /* folders/sequences are not media clips */
    }
  }
  if (!sourceItem) throw new Error('Imported media could not be resolved by exact path.');

  const sequence = await cleanProject.createSequenceFromMedia(sequenceName, [sourceItem], root);
  if (!sequence) throw new Error('Premiere did not create a sequence from the source media.');
  await cleanProject.setActiveSequence(sequence);

  const readTrack = async (kind: 'video' | 'audio', index: number): Promise<any[]> => {
    const track =
      kind === 'video'
        ? await sequence.getVideoTrack?.(index)
        : await sequence.getAudioTrack?.(index);
    if (!track) return [];
    const items = await track.getTrackItems?.(1, false);
    return Array.isArray(items) ? items : [];
  };
  const videoItems = await readTrack('video', 0);
  const audioItems = await readTrack('audio', 0);
  const range = async (item: any): Promise<Record<string, string>> => {
    const start = await item.getStartTime?.();
    const end = await item.getEndTime?.();
    const inPoint = await item.getInPoint?.();
    const outPoint = await item.getOutPoint?.();
    return {
      timelineStartTicks: String(start?.ticks ?? ''),
      timelineEndTicks: String(end?.ticks ?? ''),
      sourceInTicks: String(inPoint?.ticks ?? ''),
      sourceOutTicks: String(outPoint?.ticks ?? ''),
    };
  };
  const videoRange = videoItems[0] ? await range(videoItems[0]) : null;
  const audioRange = audioItems[0] ? await range(audioItems[0]) : null;
  const avExact =
    videoRange !== null && audioRange !== null && JSON.stringify(videoRange) === JSON.stringify(audioRange);
  if (videoItems.length !== 1 || audioItems.length !== 1 || !avExact) {
    throw new Error('Clean baseline read-back failed: expected exactly one frame-exact V1/A1 pair.');
  }
  const saved = await cleanProject.save();
  if (!saved) throw new Error('Premiere could not save the clean project.');
  return {
    pass: true,
    projectId: cleanProject.guid?.toString?.() ?? null,
    sequenceId: sequence.guid?.toString?.() ?? null,
    videoClipCount: videoItems.length,
    audioClipCount: audioItems.length,
    avExact,
    videoRange,
    audioRange,
    saved: true,
    previousProjectUntouched: true,
  };
}

/**
 * Save only when both the active project path and active sequence identity
 * match the caller's read-back. This prevents a delayed RPC from saving the
 * wrong Premiere document or timeline after focus changes.
 */
export async function saveVerifiedActiveProject(params: {
  expectedProjectPath: string;
  expectedSequenceId: string;
  reason?: string;
}): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const request = validateSafeSaveRequest(params);
  const pp = ppro as any;
  const project = await pp.Project.getActiveProject();
  if (!project) throw new Error('No active Premiere project to save.');
  const activeProjectPath = String(project.path ?? '');
  if (
    !activeProjectPath ||
    normalizeWindowsPath(activeProjectPath) !== normalizeWindowsPath(request.expectedProjectPath)
  ) {
    throw new Error('Active project path changed; refusing to save.');
  }
  const sequence = await project.getActiveSequence?.();
  if (!sequence) throw new Error('No active sequence to verify before save.');
  const guid = sequence.guid;
  const activeSequenceId = String(
    typeof guid?.asString === 'function' ? guid.asString() : guid?.toString?.() ?? guid ?? ''
  );
  if (activeSequenceId !== request.expectedSequenceId) {
    throw new Error('Active sequence identity changed; refusing to save.');
  }
  const saved = await project.save();
  if (!saved) throw new Error('Premiere could not save the verified active project.');
  return {
    pass: true,
    saved: true,
    projectPathMatch: true,
    sequenceIdMatch: true,
    reason: request.reason,
  };
}

export interface UpscaleSeg {
  track: number;
  timelineStart: number;
  timelineEnd: number; // KẾT THÚC trên timeline (getEndTime) — để tính SPAN thật (khác out-in khi cross-rate)
  durationSec: number;
  sourcePath: string;
  inSec: number;
  outSec: number;
  name: string;
  targetFrames?: number; // số seq-frame clip CHIẾM thật = round(end*seqFps)-round(start*seqFps); 0 nếu không rõ seqFps
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * UPSCALE — gom các clip VIDEO trong phạm vi (scope) kèm nguồn + in/out để upscale.
 *   scope 'selection': chỉ clip đang chọn · 'track': cả track chứa clip đang chọn.
 * Match selection theo (sourcePath@timelineStart) — bền hơn so-object-ref.
 * Trả segments serializable (không tick) để component điều phối; overwrite dùng
 * `upscaleOverwrite` (refetch item sống theo track+start).
 */
export async function upscaleGather(
  scope: 'selection' | 'track'
): Promise<{ segments: UpscaleSeg[]; seqFps?: number; error?: string }> {
  if (!ppro) return { segments: [], error: 'not in UXP' };
  const pp = ppro as any;
  try {
    const proj = await pp.Project.getActiveProject();
    const seq = await proj.getActiveSequence();
    if (!seq) return { segments: [], error: 'Không có sequence đang mở.' };
    // FPS của SEQUENCE (settings.videoFrameRate.seconds = giây/frame). Cần để sidecar
    // encode clip upscale ĐÚNG span khi footage khác fps với sequence (24fps trên 30fps
    // timeline...). Đọc lỗi -> 0 -> sidecar tự fallback src_fps.
    let seqFps = 0;
    try {
      const settings = await seq.getSettings?.();
      const spf = Number(settings?.videoFrameRate?.seconds ?? 0);
      if (spf > 0) seqFps = 1 / spf;
    } catch {
      /* không đọc được fps sequence */
    }
    const CPI = pp.ClipProjectItem;
    // 1) Dựng danh sách ĐẦY ĐỦ clip video (mọi track) + nguồn/in/out.
    const full: (UpscaleSeg & { key: string })[] = [];
    const nTracks = (await seq.getVideoTrackCount?.()) ?? 1;
    for (let ti = 0; ti < nTracks; ti++) {
      const track = await seq.getVideoTrack?.(ti);
      if (!track) continue;
      const items = await track.getTrackItems?.(1, false);
      if (!Array.isArray(items)) continue;
      for (const it of items) {
        try {
          const startSec = Number((await it.getStartTime?.())?.seconds ?? -1);
          const inSec = Number((await it.getInPoint?.())?.seconds ?? 0);
          const outSec = Number((await it.getOutPoint?.())?.seconds ?? 0);
          // KẾT THÚC timeline (getEndTime) -> SPAN THẬT clip chiếm. KHÁC (out-in) với clip
          // cross-rate (24fps trên 30fps): out-in là giây NGUỒN, span timeline là số seq-frame.
          const endSec = Number((await it.getEndTime?.())?.seconds ?? (startSec + Math.max(0, outSec - inSec)));
          let sourcePath = '';
          const pi = await it.getProjectItem?.();
          if (pi) {
            const clip: any = CPI?.cast?.(pi) ?? pi;
            try {
              const p = clip?.getMediaFilePath ? await clip.getMediaFilePath() : '';
              if (p) sourcePath = String(p);
            } catch {
              /* clip offline → bỏ qua */
            }
          }
          if (!sourcePath || startSec < 0) continue;
          const sp = sourcePath.replace(/\\/g, '/');
          full.push({
            track: ti,
            timelineStart: startSec,
            timelineEnd: endSec,
            durationSec: Math.max(0, outSec - inSec),
            sourcePath: sp,
            inSec,
            outSec,
            name: (await it.getName?.()) ?? '',
            key: `${sp}@${startSec.toFixed(2)}`,
          });
        } catch {
          /* 1 clip lỗi không chặn */
        }
      }
    }
    // 2) Tập clip ĐANG CHỌN → key (sourcePath@start).
    const selKeys = new Set<string>();
    try {
      const sel = await seq.getSelection?.();
      const selItems = (await sel?.getTrackItems?.()) ?? [];
      for (const si of selItems) {
        try {
          const startSec = Number((await si.getStartTime?.())?.seconds ?? -1);
          const pi = await si.getProjectItem?.();
          let sp = '';
          if (pi) {
            const clip: any = CPI?.cast?.(pi) ?? pi;
            const p = clip?.getMediaFilePath ? await clip.getMediaFilePath() : '';
            if (p) sp = String(p).replace(/\\/g, '/');
          }
          if (sp && startSec >= 0) selKeys.add(`${sp}@${startSec.toFixed(2)}`);
        } catch {
          /* */
        }
      }
    } catch {
      /* không có selection */
    }
    if (selKeys.size === 0) return { segments: [], error: 'Chưa chọn clip nào.' };
    const selTracks = new Set(full.filter((s) => selKeys.has(s.key)).map((s) => s.track));
    const picked = full.filter((s) =>
      scope === 'track' ? selTracks.has(s.track) : selKeys.has(s.key)
    );
    picked.sort((a, b) => a.track - b.track || a.timelineStart - b.timelineStart);
    // seqFps: getSettings().videoFrameRate HỎNG trên PPro 26.0 -> seqFps=0 -> encode @
    // src_fps -> cross-rate (24fps trên 30fps) lệch ±1 seq-frame khi đặt. SUY RA từ vị trí
    // clip: start VÀ start+dur đều canh lưới seq-frame -> thử các rate chuẩn, chọn rate làm
    // MỌI mốc gần-nguyên nhất (sai số ~0 với rate đúng). Cần cho encode @ seqFps -> land đúng.
    if (!(seqFps > 0) && full.length) {
      const CANDS = [23.976023976, 24, 25, 29.97002997, 30, 48, 50, 59.94005994, 60];
      const marks: number[] = [];
      for (const s of full) {
        marks.push(s.timelineStart);
        marks.push(s.timelineStart + s.durationSec);
      }
      let bestFps = 0;
      let bestErr = 1e9;
      for (const rate of CANDS) {
        let err = 0;
        for (const m of marks) {
          const f = m * rate;
          err = Math.max(err, Math.abs(f - Math.round(f)));
        }
        if (err < bestErr) {
          bestErr = err;
          bestFps = rate;
        }
      }
      if (bestErr < 0.15) seqFps = bestFps; // khớp tốt -> dùng; else giữ 0 (sidecar fallback src_fps)
    }
    // targetFrames = số seq-frame clip CHIẾM THẬT trên timeline (khác round((out-in)*fps)
    // với cross-rate -> sidecar encode ĐÚNG số này -> overwrite khít, không đè/hở clip kế).
    const out = picked.map(({ key: _key, ...s }) => ({
      ...s,
      targetFrames:
        seqFps > 0
          ? Math.max(1, Math.round(s.timelineEnd * seqFps) - Math.round(s.timelineStart * seqFps))
          : 0,
    }));
    return { segments: out, seqFps };
  } catch (e) {
    return { segments: [], error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * UPSCALE — thay clip tại chỗ bằng media đã upscale (Q2=A). Vì file `_1080p` = ĐÚNG
 * đoạn in/out của clip nên overwrite cả file (in/out mặc định) là khớp độ dài.
 *   - refetch item sống trên `track` có start ≈ timelineStart (khớp frame).
 *   - import file → lấy ProjectItem → overwrite VIDEO-ONLY (aTrack=-1) tại start clip.
 * Audio A1 giữ nguyên (Q8=A).
 */
export async function upscaleOverwrite(args: {
  track: number;
  timelineStart: number;
  outPath: string;
}): Promise<{ ok: boolean; error?: string }> {
  if (!ppro) return { ok: false, error: 'not in UXP' };
  const pp = ppro as any;
  const outNorm = args.outPath.replace(/\\/g, '/');
  const base = outNorm.split('/').pop() ?? '';
  const stem = base.replace(/\.[^.]+$/, '');
  const mediaOf = async (it: any): Promise<string> => {
    try {
      const pi = it?.getProjectItem ? await it.getProjectItem() : it;
      const c: any = pp.ClipProjectItem?.cast?.(pi) ?? pi;
      const mp = c?.getMediaFilePath ? await c.getMediaFilePath() : '';
      return String(mp || '').replace(/\\/g, '/');
    } catch {
      return '';
    }
  };
  try {
    const proj = await pp.Project.getActiveProject();
    const seq = await proj.getActiveSequence();
    // clip đích SỐNG trên track (start ≈ timelineStart) — refetch được nhiều lần.
    const findTarget = async (): Promise<{ target: any; st: any; best: number }> => {
      const track = await seq.getVideoTrack?.(args.track);
      const items = (await track?.getTrackItems?.(1, false)) ?? [];
      let target: any = null;
      let st: any = null;
      let best = 1e9;
      for (const it of items) {
        const tk = await it.getStartTime?.();
        const d = Math.abs(Number(tk?.seconds ?? -1) - args.timelineStart);
        if (d < best) {
          best = d;
          target = it;
          st = tk;
        }
      }
      return { target, st, best };
    };
    const t0 = await findTarget();
    if (!t0.target || t0.best > 0.25)
      return {
        ok: false,
        error: `Không tìm lại clip đích trên V${args.track + 1} @${args.timelineStart.toFixed(2)}s (lệch ${t0.best.toFixed(3)}s).`,
      };
    const st = t0.st;

    // === TÌM ProjectItem đã import bằng DIFF TRƯỚC/SAU (không phụ thuộc khớp tên/path,
    // vốn mong manh tuỳ máy: getName có/không đuôi, getMediaFilePath khác định dạng). ===
    // Duyệt ĐỆ QUY mọi bin, gom {ref, key=path||name, name, path} của MỌI clip-leaf.
    const walkItems = async (): Promise<
      { ref: any; key: string; name: string; path: string }[]
    > => {
      const out: { ref: any; key: string; name: string; path: string }[] = [];
      const root = await proj.getRootItem?.();
      const stack: any[] = root ? [root] : [];
      let guard = 0;
      while (stack.length && guard++ < 5000) {
        const node = stack.pop();
        let kids: any[] = [];
        try {
          kids = (await node.getItems?.()) ?? [];
        } catch {
          /* */
        }
        for (const k of kids) {
          try {
            let hasKids = false;
            try {
              hasKids = typeof k.getItems === 'function' && Array.isArray(await k.getItems());
            } catch {
              /* */
            }
            if (hasKids) {
              stack.push(k);
              continue; // bin: đi sâu, không tính là leaf
            }
            const path = await mediaOf(k);
            const name = String((await k.getName?.()) ?? '');
            out.push({ ref: k, key: (path || name).toLowerCase(), name, path });
          } catch {
            /* */
          }
        }
      }
      return out;
    };

    const before = await walkItems();
    const beforeKeys = new Set(before.map((x) => x.key));
    // Import (đường dẫn BACKSLASH kiểu Windows — importFiles gốc-native, ổn định hơn).
    const winPath = args.outPath.replace(/\//g, '\\');
    // GỐC RỄ "phải chọn đúng bin mới kéo được": importFiles KHÔNG targetBin đổ vào bin
    // ĐANG CHỌN của nhân viên (sai bin → lạc). Truyền tường minh:
    //   importFiles(paths, suppressUI=true, targetBin=ROOT, asNumberedStills=false)
    // -> LUÔN vào bin gốc, không phụ thuộc bin đang chọn. (find diff duyệt mọi bin nên
    // dù có vào bin khác vẫn bắt được — 2 lớp bảo hiểm.)
    const rootBin = await proj.getRootItem?.();
    try {
      await proj.importFiles?.([winPath], true, rootBin, false);
    } catch {
      // bản arity thấp / bin lỗi → thử import mặc định (DIFF vẫn bắt nếu là item mới).
      try {
        await proj.importFiles?.([winPath]);
      } catch {
        /* có thể đã import trước đó → DIFF/khớp path bên dưới xử lý */
      }
    }

    // Ưu tiên khớp MEDIA PATH tuyệt đối; nếu không có, lấy item MỚI xuất hiện (diff);
    // cuối cùng khớp basename. Poll tới 20×300ms (máy chậm/media lớn index lâu).
    const pick = (
      items: { ref: any; key: string; name: string; path: string }[]
    ): any => {
      const byPath = items.find((x) => x.path && x.path.toLowerCase() === outNorm.toLowerCase());
      if (byPath) return byPath.ref;
      const fresh = items.filter((x) => !beforeKeys.has(x.key));
      const freshMatch = fresh.find(
        (x) =>
          x.name === base ||
          x.name === stem ||
          x.name.toLowerCase() === base.toLowerCase() ||
          x.path.toLowerCase().endsWith('/' + base.toLowerCase())
      );
      if (freshMatch) return freshMatch.ref;
      if (fresh.length === 1) return fresh[0].ref; // đúng 1 item mới = chính nó
      const byBase = items.find(
        (x) =>
          x.name === base ||
          x.name === stem ||
          x.path.toLowerCase().endsWith('/' + base.toLowerCase())
      );
      return byBase?.ref ?? null;
    };

    let raw: any = null;
    let lastAll: { ref: any; key: string; name: string; path: string }[] = [];
    for (let a = 0; a < 20; a++) {
      lastAll = await walkItems();
      raw = pick(lastAll);
      if (raw && (await mediaOf(raw))) break;
      raw = null;
      await _sleep(300);
    }
    if (!raw) {
      // DIAGNOSTICS: dump item _1080p thực có + số item mới, để chẩn đoán chính xác.
      const ups = lastAll
        .filter((x) => /_1080p/i.test(x.name) || /_1080p/i.test(x.path))
        .slice(0, 6)
        .map((x) => `${x.name}|${x.path.split('/').pop() ?? ''}`);
      const freshN = lastAll.filter((x) => !beforeKeys.has(x.key)).length;
      return {
        ok: false,
        error:
          `Import xong nhưng không khớp "${base}" (mới=${freshN}, tổng=${lastAll.length}). ` +
          `_1080p thấy: [${ups.join(' ; ') || 'không có'}].`,
      };
    }

    // Overwrite VIDEO-ONLY + VERIFY (đọc lại media path đã đổi) + THỬ LẠI nếu chưa land.
    // Pattern BỀN (như Dựng bản cắt): AWAIT lockedAccess(async) + AWAIT executeTransaction,
    // acquire seq/editor TƯƠI trong lock (object-lifetime). Bản cũ KHÔNG await -> mong manh
    // (đúng ca "máy nhân viên không đè"). aTrack=-1 = video-only, giữ audio A1.
    // PPro 26.3 SIẾT VÒNG ĐỜI OBJECT: `raw` (ProjectItem) và `st` lấy NGOÀI lock sẽ CHẾT
    // trước khi transaction chạy -> action "không land" (im lặng, không ném lỗi). Vì vậy
    // RE-FETCH TƯƠI cả clip đích lẫn ProjectItem NGAY TRONG lock.
    const doOverwrite = async (): Promise<void> => {
      await proj.lockedAccess(async () => {
        const seqL = await proj.getActiveSequence();
        // clip đích tươi (lấy st tươi trong lock)
        const trackL = await seqL.getVideoTrack?.(args.track);
        const itemsL = (await trackL?.getTrackItems?.(1, false)) ?? [];
        let stL: any = st;
        let bestL = 1e9;
        for (const it of itemsL) {
          const tk = await it.getStartTime?.();
          const d = Math.abs(Number(tk?.seconds ?? -1) - args.timelineStart);
          if (d < bestL) {
            bestL = d;
            stL = tk;
          }
        }
        const ed = pp.SequenceEditor.getEditor(seqL);
        await proj.executeTransaction(
          // Action tạo NGAY trong callback (pattern chuẩn PPro26) — KHÔNG tạo sẵn từ trước.
          (c: any) => c.addAction(ed.createOverwriteItemAction(raw, stL, args.track, -1)),
          'upscale overwrite'
        );
      });
    };
    let okVerify = false;
    for (let a = 0; a < 3 && !okVerify; a++) {
      if (a > 0) {
        // Lần thử lại: LẤY LẠI ProjectItem TƯƠI (PPro 26.3 vô hiệu hoá object cũ ->
        // action "không land" im lặng). Quét NGOÀI lock để không làm nặng lock.
        try {
          const fresh = pick(await walkItems());
          if (fresh) raw = fresh;
        } catch {
          /* giữ raw cũ */
        }
      }
      await doOverwrite();
      await _sleep(300);
      const after = await findTarget();
      okVerify =
        (after.target ? (await mediaOf(after.target)).toLowerCase() : '') === outNorm.toLowerCase();
    }
    if (!okVerify)
      return {
        ok: false,
        error:
          'Overwrite chạy nhưng clip CHƯA đổi — createOverwriteItemAction không land (track V khóa? / clip đang chọn khác? / bản Premiere). File _1080p ĐÃ vào bin, có thể kéo tay.',
      };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * Click-to-seek: dời playhead sequence tới `sec` (sequence.setPlayerPosition — đã
 * xác minh có trong API). Gọi TRỰC TIẾP từ UI (panel-side, né round-trip server).
 */
export async function seekTo(sec: number): Promise<{ ok: boolean; error?: string }> {
  if (!ppro) return { ok: false, error: 'not in UXP' };
  const pp = ppro as any;
  try {
    const seq = await (await pp.Project.getActiveProject()).getActiveSequence();
    if (!seq?.setPlayerPosition) return { ok: false, error: 'setPlayerPosition không có' };
    await seq.setPlayerPosition(pp.TickTime.createWithSeconds(Math.max(0, sec)));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}


/**
 * Ghi NHÃN loại cảnh lên TÊN clip timeline (createSetNameAction — đã verify). Nhãn
 * theo THỨ TỰ timeline (labels[i] cho clip thứ i). Re-fetch tươi + rename theo LÔ 30
 * (né object-lifetime stale + gộp ~7 undo step thay vì 188). Undo: Ctrl+Z.
 */
export async function applyTimelineLabels(
  labels: { label: string }[]
): Promise<{ renamed: number; total: number; error?: string }> {
  if (!ppro) return { renamed: 0, total: 0, error: 'not in UXP' };
  const pp = ppro as any;
  const CH = 30;
  const freshItems = async (): Promise<any[]> => {
    const seq = await (await pp.Project.getActiveProject()).getActiveSequence();
    const n = (await seq.getVideoTrackCount?.()) ?? 1;
    const arr: { it: any; start: number }[] = [];
    for (let ti = 0; ti < n; ti++) {
      const t = await seq.getVideoTrack?.(ti);
      if (!t) continue;
      const its = await t.getTrackItems?.(1, false);
      if (Array.isArray(its))
        for (const it of its) {
          const st = await it.getStartTime?.();
          arr.push({ it, start: Number(st?.seconds ?? 0) });
        }
    }
    arr.sort((a, b) => a.start - b.start);
    return arr.map((x) => x.it);
  };
  try {
    const total = (await freshItems()).length;
    let renamed = 0;
    for (let c = 0; c < total && c < labels.length; c += CH) {
      const items = await freshItems(); // re-fetch tươi mỗi lô (né stale)
      const proj = await pp.Project.getActiveProject();
      const end = Math.min(c + CH, items.length, labels.length);
      try {
        await proj.executeTransaction((ca: any) => {
          for (let i = c; i < end; i++) {
            const lbl = labels[i]?.label ?? '';
            ca.addAction(items[i].createSetNameAction!(`${i + 1}·${lbl}`));
          }
        }, 'Ghi nhãn cảnh quay');
        renamed += end - c;
      } catch {
        /* lô lỗi → bỏ qua, tiếp tục */
      }
    }
    return { renamed, total };
  } catch (e) {
    return { renamed: 0, total: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

// 7 loại → index màu nhãn Premiere (0-15: ...5 Forest,6 Rose,7 Mango,9 Blue,11 Magenta,15 Yellow).
const CATEGORY_COLOR: Record<string, number> = {
  'bắn nhau': 6, // Rose (đỏ)
  'nổ / cao trào': 11, // Magenta (đỏ tươi)
  'cận chiến': 7, // Mango (cam)
  'hành động / di chuyển': 9, // Blue
  'giới thiệu vũ khí': 2, // Caribbean (xanh ngọc)
  'diễn / tĩnh': 1, // Iris (xám tím)
  hài: 15, // Yellow
};

/**
 * PRODUCTION — ĐỔ MÀU + GIỮ TÊN từng clip V1 theo loại. Cơ chế (verified, sai số 0):
 * per clip i (THEO THỨ TỰ, vì màu projItem dùng-chung phải set TRƯỚC mỗi overwrite):
 *   (1) đọc tick GỐC start/in/out;
 *   (2) cast ClipProjectItem: set in/out (TickTime gốc → frame-exact) + set màu loại;
 *   (3) overwrite VIDEO-ONLY (raw item, aTrackIdx=-1) tại start → clip đóng-băng màu, audio A1 nguyên;
 *   (4) re-fetch clip vừa đặt → ĐỔI TÊN "i·loại" (giữ nhãn).
 * CHỐNG CRASH: nhịp nghỉ `delayMs` sau mỗi clip + `batchPauseMs` mỗi `batchSize` clip
 * cho Premiere flush undo-stack/GPU (188 overwrite dội liên tục từng sập). RESUME được
 * qua `startIndex` (chạy tiếp từ clip dở). Trả `lastIndex` để resume tiếp nếu cần.
 */
const _sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function applyTimelineColors(
  labels: { label: string }[],
  opts?: {
    startIndex?: number;
    endIndex?: number;
    batchSize?: number;
    delayMs?: number;
    batchPauseMs?: number;
  }
): Promise<{
  total: number;
  colored: number;
  named: number;
  maxDriftSec: number;
  errors: string[];
  lastIndex: number;
  diag: string[];
}> {
  const startIndex = Math.max(0, opts?.startIndex ?? 0);
  const batchSize = Math.max(1, opts?.batchSize ?? 15);
  const delayMs = Math.max(0, opts?.delayMs ?? 40);
  const batchPauseMs = Math.max(0, opts?.batchPauseMs ?? 250);
  // JOB-LOG: ghi lại từng giai đoạn + verify từng clip -> gửi về panel để soi CHÍNH XÁC
  // hỏng ở đâu (nhãn? overwrite? rename?). Chỉ log MẪU (3 clip đầu + mọi clip lỗi) để gọn.
  const diag: string[] = [];
  const SAMPLE = 3;
  if (!ppro)
    return { total: 0, colored: 0, named: 0, maxDriftSec: 0, errors: ['not in UXP'], lastIndex: -1, diag: ['not in UXP'] };
  const pp = ppro as any;
  const CPI = pp.ClipProjectItem;
  const errors: string[] = [];
  let colored = 0;
  let named = 0;
  let maxDrift = 0;
  let lastIndex = startIndex - 1;
  const freshTrack = async (): Promise<any[]> => {
    const seq = await (await pp.Project.getActiveProject()).getActiveSequence();
    const t = await seq.getVideoTrack(0);
    const its = await t.getTrackItems(1, false);
    return Array.isArray(its) ? its : [];
  };
  const preflightItems = await freshTrack();
  const total = preflightItems.length;
  // endIndex (exclusive) cho phép server gọi theo CỬA SỔ → mỗi call ngắn, giải phóng
  // bộ nhớ UXP giữa các cửa sổ (chống crash tích lũy khi chạy 1 mạch ~170 clip).
  const n = Math.min(total, labels.length, opts?.endIndex ?? Number.MAX_SAFE_INTEGER);
  diag.push(
    `[NHÃN] nhận ${labels.length} nhãn · clip V1 ${total} · xử lý ${n} [${startIndex}..${n})`
  );
  diag.push(
    `[NHÃN] mẫu: ${labels
      .slice(startIndex, startIndex + 5)
      .map((l, k) => `#${startIndex + k}="${l?.label ?? '(rỗng)'}"→màu${CATEGORY_COLOR[l?.label] ?? 1}`)
      .join(' · ')}`
  );
  const uniq = new Set(labels.slice(startIndex, n).map((l) => l?.label ?? '')).size;
  diag.push(`[NHÃN] số loại khác nhau: ${uniq}${uniq <= 1 ? ' ⚠ TẤT CẢ CÙNG 1 LOẠI → cùng 1 màu (lỗi phân tích cảnh)' : ''}`);

  // I-006 fail-loud gate: Adobe exposes label APIs on ProjectItem/ClipProjectItem,
  // never assume a timeline TrackItem owns them. Refuse before the first Action.
  if (n > startIndex) {
    try {
      const firstRaw = await preflightItems[startIndex]?.getProjectItem?.();
      const firstProjectItem = CPI?.cast?.(firstRaw) ?? firstRaw;
      const missing = [
        typeof firstProjectItem?.getColorLabelIndex === 'function'
          ? null
          : 'ProjectItem.getColorLabelIndex',
        typeof firstProjectItem?.createSetColorLabelAction === 'function'
          ? null
          : 'ProjectItem.createSetColorLabelAction',
      ].filter(Boolean);
      if (missing.length > 0) {
        const message = `[UNSUPPORTED_CAPABILITY] ${missing.join(', ')} missing; color mutation disabled.`;
        errors.push(message);
        diag.push(`[MÀU] ❌ ${message}`);
        return {
          total,
          colored: 0,
          named: 0,
          maxDriftSec: 0,
          errors,
          lastIndex,
          diag,
        };
      }
    } catch (error) {
      const message = `[CAPABILITY_PROBE_FAILED] ${error instanceof Error ? error.message : String(error)}`;
      errors.push(message);
      diag.push(`[MÀU] ❌ ${message}`);
      return { total, colored: 0, named: 0, maxDriftSec: 0, errors, lastIndex, diag };
    }
  }

  // ── CHẨN DOÁN build 35 — kiểm TRA THỰC TẾ trên clip #0 trước khi chạy. ────────────────
  // Repo ghi (dòng ~1546): "Pattern BỀN: AWAIT lockedAccess(async) + AWAIT executeTransaction,
  // tạo action TRONG cb". Mã build 28 tạo action NGOÀI cb rồi gọi bare → 26.3 có thể trả true
  // nhưng KHÔNG áp dụng (lifecycle object đổi). Thử TRỰC TIẾP 2 cách, đọc màu thật để log.
  if (startIndex === 0 && n > 0) {
    const itC = preflightItems[0];
    let c0 = -1; try { c0 = Number((await itC?.getColorLabelIndex?.()) ?? -1); } catch { c0 = -1; }
    const diag0: string[] = [];
    // (a) BARE — đúng câu gọi PASS A build 28 đang dùng.
    try {
      const bareAction = itC.createSetColorLabelAction?.(3);
      if (!bareAction) throw new Error("createSetColorLabelAction MISSING");
      await itC.executeTransaction?.(bareAction);
      let ra = -1; try { ra = Number((await (await freshTrack())[0]?.getColorLabelIndex?.()) ?? -1); } catch { ra = -1; }
      diag0.push("bare: ret=" + String(bareAction) + " màu trước=" + c0 + " → sau=" + ra + (ra === 3 ? " [ĐÃ ÁP DỤNG]" : " [KHÔNG CẮN]"));
    } catch (e) { diag0.push("bare: ERR:" + (e instanceof Error ? e.message : String(e)).slice(0,70)); }
    // (b) LOCKED — tạo action TRONG callback (mẫu build 14 / Dựng bản cắt).
    try {
      let rb = -1;
      await itC.lockedAccess(async () => {
        const act = itC.createSetColorLabelAction?.(4);
        if (!act) return false; const okv = await itC.executeTransaction(act);
        try { rb = Number((await (await freshTrack())[0]?.getColorLabelIndex?.()) ?? -1); } catch { rb = -1; }
        return okv;
      });
      diag0.push("locked: đặt màu=4 sau=" + rb + (rb === 4 ? " [ĐÃ ÁP DỤNG]" : " [KHÔNG CẮN]"));
    } catch (e) { diag0.push("locked: ERR:" + (e instanceof Error ? e.message : String(e)).slice(0,70)); }
    // (c) Restore màu gốc để KHÔNG phá timeline trước khi chạy thật.
    try { if (c0 >= 0) { const ar = itC.createSetColorLabelAction?.(c0); if (ar !== undefined) await itC.executeTransaction?.(ar); } } catch {}
    diag.push("[PROBE-35] " + diag0.join(" | "));
  }

  // P4 — O(N) thay vì O(N²): KHÔNG freshTrack mỗi clip nữa. Đọc 1 mảng items, làm
  // TƯƠI định kỳ (chống object stale), rồi 2 PASS:
  //   Pass A: set in/out+màu + overwrite (overwrite TẠI CHỖ → không xê index clip khác).
  //   Pass B: 1 lần freshTrack → đổi tên + verify drift theo index.
  // Trên ~188 clip: từ ~chục-nghìn lệnh getTrackItems → vài trăm. Giảm treo/sập.
  const REFETCH = 10; // làm tươi cache mỗi 10 clip (vẫn O(N), giữ object không stale)
  const meta: { i: number; sSec: number; iSec: number; oSec: number }[] = [];

  // ── PASS A — set in/out + màu + overwrite (đọc từ CACHE) ──────────────────
  let cache = preflightItems;
  for (let i = startIndex; i < n; i++) {
    try {
      if ((i - startIndex) % REFETCH === 0) cache = await freshTrack(); // làm tươi định kỳ
      const it = cache[i];
      if (!it) continue;
      const st = await it.getStartTime();
      const ip = await it.getInPoint();
      const op = await it.getOutPoint();
      meta.push({
        i,
        sSec: Number(st?.seconds ?? 0),
        iSec: Number(ip?.seconds ?? 0),
        oSec: Number(op?.seconds ?? 0),
      });
      const colorIdx = CATEGORY_COLOR[labels[i].label] ?? 1;
      // KHÔI PHỤC logic build 14 (bản set-màu ỔN ĐỊNH). Cơ chế "đóng băng màu" per-clip:
      //   (1) set in/out + màu label lên ProjectItem của clip;
      //   (2) OVERWRITE clip bằng CHÍNH raw/st GỐC (object lấy ở đầu vòng) tại start cũ
      //       -> clip timeline "nướng" màu vào chính nó, độc lập với lần set màu kế tiếp.
      // Build 18-23 làm hỏng "đúng mảnh" bằng: (a) re-fetch item tươi trong lock (its2[i]
      // -> oRaw) sau khi đổi màu -> lệch index -> màu sai mảnh; (b) build 23 thêm nhánh
      // track-item (createSetColorLabelAction KHÔNG có trên PPro 26.0 -> dead code).
      // Ở đây: raw/st GỐC (như 14) + AWAIT đầy đủ (điểm tốt của 20, an toàn máy chậm).
      const raw = await it.getProjectItem();
      const cast = CPI?.cast?.(raw) ?? raw;
      const proj1 = await pp.Project.getActiveProject();
      // 26.3: MỌI mutation PHẢI trong lockedAccess — action tạo NGOÀI lock sẽ bị từ chối im lặng.
      await proj1.lockedAccess(async () => {
        await proj1.executeTransaction((c: any) => {
          c.addAction(cast.createSetInOutPointsAction(ip, op));
          c.addAction(cast.createSetColorLabelAction(colorIdx));
        }, 'set in/out+color ' + i);
      });
      const proj2 = await pp.Project.getActiveProject();
      const seq2 = await proj2.getActiveSequence();
      await proj2.lockedAccess(async () => {
        const ed = pp.SequenceEditor.getEditor(seq2);
        await proj2.executeTransaction(
          (c: any) => c.addAction(ed.createOverwriteItemAction(raw, st, 0, -1)),
          'overwrite color ' + i
        );
      });
      colored++;
      lastIndex = i;
      if (i < startIndex + SAMPLE)
        diag.push(
          `[MÀU] #${i} "${labels[i].label}"→idx${colorIdx} · projItem+overwrite raw/st GỐC (khôi phục build 14)`
        );
    } catch (e) {
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 90);
      errors.push(`#${i}: ${msg}`);
      diag.push(`[MÀU] #${i} ❌ LỖI: ${msg}`);
    }
    await _sleep(delayMs);
    if ((i - startIndex + 1) % batchSize === 0) await _sleep(batchPauseMs);
  }

  // ── PASS B — đổi TÊN tất cả (1 lần freshTrack) + verify drift theo index ──
  try {
    const placedAll = await freshTrack();
    for (const m of meta) {
      const placed = placedAll[m.i];
      if (!placed) continue;
      try {
        const want = `${m.i + 1}·${labels[m.i].label}`;
        const nameBefore = String((await placed.getName?.()) ?? '');
        const proj3 = await pp.Project.getActiveProject();
        await proj3.lockedAccess(async () => {
          await proj3.executeTransaction(
            (c: any) => c.addAction(placed.createSetNameAction(want)),
            'rename ' + m.i
          );
        });
        named++;
        // VERIFY rename LAND: đọc lại tên (re-fetch tươi) -> so với mong muốn.
        if (m.i < startIndex + SAMPLE) {
          const chk = (await freshTrack())[m.i];
          const nameAfter = String((await chk?.getName?.()) ?? '');
          diag.push(
            `[TÊN] #${m.i} "${nameBefore}" → muốn "${want}" · đọc lại "${nameAfter}" · ${
              nameAfter === want ? 'OK ✓' : '❌ KHÔNG LAND'
            }`
          );
        }
        const ps = Number((await placed.getStartTime())?.seconds ?? 0);
        const pin = Number((await placed.getInPoint())?.seconds ?? 0);
        const pout = Number((await placed.getOutPoint())?.seconds ?? 0);
        maxDrift = Math.max(maxDrift, Math.abs(ps - m.sSec), Math.abs(pin - m.iSec), Math.abs(pout - m.oSec));
      } catch (e) {
        const msg = (e instanceof Error ? e.message : String(e)).slice(0, 70);
        errors.push(`rename #${m.i}: ${msg}`);
        diag.push(`[TÊN] #${m.i} ❌ LỖI: ${msg}`);
      }
      await _sleep(delayMs);
    }
  } catch (e) {
    errors.push(`renamePass: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`);
  }
  // dọn: clear in/out marks trên nguồn (để bin item không kẹt trim)
  try {
    const items = await freshTrack();
    const raw = await items[0]?.getProjectItem();
    const cast = CPI?.cast?.(raw) ?? raw;
    if (cast?.createClearInOutPointsAction) {
      const proj = await pp.Project.getActiveProject();
      await proj.executeTransaction((c: any) => c.addAction(cast.createClearInOutPointsAction()), 'clear marks');
    }
  } catch {
    /* dọn lỗi không sao */
  }
  // VERIFY GHI CÓ LEN TIMELINE: đọc lại TÊN clip đầu — nếu KHÔNG đổi thành "i·loại" nghĩa
  // là executeTransaction chạy nhưng KHÔNG land (báo 'xong' giả). Nêu rõ nguyên nhân khả dĩ.
  if (named > 0) {
    try {
      const chk = await freshTrack();
      const nm0 = String((await chk[startIndex]?.getName?.()) ?? '');
      if (!/^\d+·/.test(nm0)) {
        const w = 'CANH BAO: ghi KHONG len timeline (du bao xong). Track V1 KHOA? / bundle CU chua reload? / project read-only?';
        errors.unshift(w);
        diag.push('[KẾT] ⚠ ' + w);
      }
    } catch {
      /* verify lỗi không chặn */
    }
  }
  diag.push(
    `[KẾT] tô màu ${colored}/${n} · đổi tên ${named}/${n} · drift ${maxDrift.toFixed(3)}s · lỗi ${errors.length}`
  );
  return { total, colored, named, maxDriftSec: +maxDrift.toFixed(4), errors, lastIndex, diag };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * RECUT — Probe import FCPXML → sequence. PPro26 Project có importSequences /
 * createSequenceFromMedia / importFiles. Thử lần lượt, đo số sequence trước/sau,
 * dạng nào +1 là ĐÚNG. Tự XOÁ sequence mới (deleteSequence) để sạch project.
 * Gọi qua RPC _debug.importProbe. (Đường tiến tới auto-import cho tab Tách & Tái dựng.)
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * C13 — Probe MÀU LABEL: (1) xác nhận trackItem KHÔNG có createSetColorLabelAction;
 * (2) thử đặt màu trên PROJECTITEM của clip đầu (đường màu UXP DUY NHẤT) → đọc lại
 * getColorLabelIndex → user xem bin+timeline có đổi màu không (test thừa-kế). Gọi `_debug.colorProbe`.
 */
export async function colorProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as any;
  const out: Record<string, unknown> = {};
  try {
    const proj = await pp.Project.getActiveProject();
    const seq = await proj.getActiveSequence();
    const track = await seq.getVideoTrack(0);
    const items = await track.getTrackItems(1, false);
    const it = Array.isArray(items) ? items[0] : null;
    if (!it) return { error: 'không có track item' };
    out.trackItem_hasColorAction = typeof it.createSetColorLabelAction === 'function';
    const piRaw = await it.getProjectItem();
    const CPI = pp.ClipProjectItem;
    const pi = CPI?.cast?.(piRaw) ?? piRaw;
    out.projItem_name = pi?.name;
    out.projItem_hasColorAction = typeof pi?.createSetColorLabelAction === 'function';
    try {
      out.before_index = await pi.getColorLabelIndex?.();
    } catch (e) {
      out.before_err = String(e).slice(0, 80);
    }
    let idx: any = 4;
    const C = pp.Constants?.ProjectItemColorLabel;
    if (C && C.MAGENTA != null) idx = C.MAGENTA;
    out.idx_used = idx;
    try {
      const ok = await proj.executeTransaction(
        (ca: any) => ca.addAction(pi.createSetColorLabelAction(idx)),
        'set color label'
      );
      out.set_ok = ok;
      out.after_index = await pi.getColorLabelIndex?.();
      out.changed = out.after_index !== out.before_index;
    } catch (e) {
      out.set_err = (e instanceof Error ? e.message : String(e)).slice(0, 130);
    }
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  return out;
}

/**
 * TEST HARNESS — tạo sequence test HỢP LỆ từ clip NGẮN NHẤT có MEDIA THẬT trong
 * bin (createSequenceFromMedia) + đặt làm active. Để auto-test pipeline 5/5 trên
 * nguồn V1 chuẩn (video gốc có file), tránh ca nested/offline. Gọi `_debug.makeTestSeq`.
 */
export async function makeTestSeq(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as any;
  const out: Record<string, unknown> = {};
  try {
    const proj = await pp.Project.getActiveProject();
    const root = await proj.getRootItem();
    const items = (await root.getProjectItems?.()) ?? (await root.getItems?.()) ?? [];
    const CPI = pp.ClipProjectItem;
    let chosen: any = null;
    let chosenPath = '';
    let chosenDur = Infinity;
    let chosenName = '';
    let scanned = 0;
    let withPath = 0;
    for (const it of items) {
      const clip = CPI?.cast?.(it);
      if (!clip?.getMediaFilePath) continue;
      scanned++;
      let p = '';
      try {
        p = String((await clip.getMediaFilePath()) ?? '');
      } catch {
        /* */
      }
      if (!p) continue;
      withPath++;
      let dur = 999;
      try {
        const d = await it.getDuration?.();
        dur = Number(d?.seconds ?? 999);
      } catch {
        /* */
      }
      if (dur < chosenDur) {
        chosen = it;
        chosenPath = p;
        chosenDur = dur;
        chosenName = it.name ?? '';
      }
    }
    out.binClipsScanned = scanned;
    out.binClipsWithPath = withPath;
    if (!chosen) return { ...out, error: 'không tìm thấy clip media THẬT (có file) trong bin' };
    out.mediaPath = chosenPath;
    out.mediaName = chosenName;
    out.mediaDurSec = Math.round(chosenDur * 100) / 100;
    const seq = await proj.createSequenceFromMedia('DIRECTORAI_TEST', [chosen]);
    if (!seq) return { ...out, error: 'createSequenceFromMedia trả null' };
    try {
      await proj.setActiveSequence?.(seq);
    } catch (e) {
      out.setActiveErr = String(e).slice(0, 80);
    }
    out.createdSeq = (await seq.getName?.()) ?? seq.name ?? 'DIRECTORAI_TEST';
    return out;
  } catch (e) {
    return { ...out, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * RECUT SED — Validate native Scene Edit Detection end-to-end:
 *   importFiles(mp4) → createSequenceFromMedia → setSelection(clip)
 *   → SequenceUtils.performSceneEditDetectionOnSelection('ApplyCuts')
 *   → đếm số track item (= số cảnh). TỰ DỌN: deleteSequence + removeItem + khôi phục active.
 * Gọi qua RPC _debug.sedProbe.
 */
export async function sedProbe(path?: string): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const VIDEO = path ?? 'E:\\T11\\_recut_test.mp4';
  const out: Record<string, unknown> = { video: VIDEO };
  const pp = ppro as Record<string, any>;
  const base = (VIDEO.split(/[\\/]/).pop() ?? '').replace(/\.[^.]+$/, '');
  const fp = async (): Promise<any> => await pp.Project.getActiveProject();
  const rootItems = async (): Promise<any[]> => {
    const p = await fp();
    const r = await p.getRootItem();
    const it = await r.getItems();
    return Array.isArray(it) ? it : [];
  };
  const vItems = async (): Promise<any[]> => {
    const p = await fp();
    const s = await p.getActiveSequence();
    const t = await s.getVideoTrack(0);
    const it = await t.getTrackItems(1, false);
    return Array.isArray(it) ? it : [];
  };

  try {
    const proj0 = await fp();
    const origSeq = await proj0.getActiveSequence();
    out.origActive = origSeq?.name ?? null;

    // 1. import mp4
    const before = (await rootItems()).length;
    const projI = await fp();
    await projI.importFiles([VIDEO]);
    const items = await rootItems();
    out.rootItems = `${before}->${items.length}`;
    // tìm clip vừa import (theo tên)
    let clip: any = null;
    for (const it of items) {
      const nm = it?.name ?? '';
      if (typeof nm === 'string' && nm.includes(base)) clip = it;
    }
    out.foundClip = clip?.name ?? '(none)';
    if (!clip) {
      out.error = 'imported clip not found';
      return out;
    }

    // 2. createSequenceFromMedia
    const projC = await fp();
    let seq: any;
    try {
      seq = await projC.createSequenceFromMedia('RECUT_SED_PROBE', [clip]);
    } catch (e) {
      // thử cast ClipProjectItem
      const CPI = pp.ClipProjectItem;
      const c2 = CPI?.cast?.(clip) ?? clip;
      seq = await (await fp()).createSequenceFromMedia('RECUT_SED_PROBE', [c2]);
    }
    out.seqCreated = seq?.name ?? '(none)';
    const projA = await fp();
    try {
      await projA.setActiveSequence?.(seq);
    } catch (e) {
      out.setActiveErr = (e instanceof Error ? e.message : String(e)).slice(0, 80);
    }

    // 3. chọn track item(s) của video — dùng seq.getSelection() (đã bound vào seq).
    //    Giữ chuỗi await tối thiểu để object UXP không chết (Trục B).
    out.itemsBeforeSED = (await vItems()).length;
    let sel: any = null;
    try {
      const sFresh = await (await fp()).getActiveSequence();
      const track = await sFresh.getVideoTrack(0);
      const its = await track.getTrackItems(1, false);
      sel = await sFresh.getSelection();
      for (const it of its) sel.addItem(it, true); // skipDuplicateCheck=true
      await sFresh.setSelection(sel);
      out.selItems = (await sel.getTrackItems?.())?.length ?? 'n/a';
      out.selSet = true;
    } catch (e) {
      out.selBuildErr = (e instanceof Error ? e.message : String(e)).slice(0, 120);
    }

    // 4. Scene Edit Detection (native)
    try {
      const ok = await pp.SequenceUtils.performSceneEditDetectionOnSelection('ApplyCuts', sel);
      out.sedOk = ok;
    } catch (e) {
      out.sedErr = (e instanceof Error ? e.message : String(e)).slice(0, 160);
    }
    // chờ Premiere xử lý
    await new Promise((r) => setTimeout(r, 2500));
    out.itemsAfterSED = (await vItems()).length;
    out.scenesDetected = (out.itemsAfterSED as number) - (out.itemsBeforeSED as number) + 1;

    // 5. DỌN: xoá sequence + clip + khôi phục active
    try {
      const projD = await fp();
      await projD.deleteSequence?.(seq);
      out.seqDeleted = true;
    } catch (e) {
      out.seqDeleteErr = (e instanceof Error ? e.message : String(e)).slice(0, 80);
    }
    try {
      const projR = await fp();
      const root = await projR.getRootItem();
      // tìm lại clip theo tên (object cũ có thể chết)
      const it2 = (await root.getItems()).find((x: any) => (x?.name ?? '').includes(base));
      if (it2) {
        await projR.executeTransaction(
          (c: any) => c.addAction(root.createRemoveItemAction(it2)),
          'recut probe cleanup clip'
        );
        out.clipRemoved = true;
      }
    } catch (e) {
      out.clipRemoveErr = (e instanceof Error ? e.message : String(e)).slice(0, 80);
    }
  } catch (e) {
    out.fatal = e instanceof Error ? e.message : String(e);
  }
  return out;
}

/**
 * RECUT R1 — Phân mảnh cảnh (production). Như sedProbe nhưng GIỮ sequence + trả
 * danh sách cảnh (index/start/duration). Lane A: video đã-dựng → sequence cắt-cảnh
 * editable. Gọi qua RPC `recut.detectScenes`.
 */
export async function recutDetectScenes(videoPath?: string): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const VIDEO = videoPath;
  if (!VIDEO) return { error: 'thiếu videoPath' };
  const out: Record<string, unknown> = { video: VIDEO };
  const pp = ppro as Record<string, any>;
  const base = (VIDEO.split(/[\\/]/).pop() ?? '').replace(/\.[^.]+$/, '');
  const fp = async (): Promise<any> => await pp.Project.getActiveProject();
  const rootItems = async (): Promise<any[]> => {
    const p = await fp();
    const r = await p.getRootItem();
    const it = await r.getItems();
    return Array.isArray(it) ? it : [];
  };
  const vItems = async (): Promise<any[]> => {
    const p = await fp();
    const s = await p.getActiveSequence();
    const t = await s.getVideoTrack(0);
    const it = await t.getTrackItems(1, false);
    return Array.isArray(it) ? it : [];
  };
  try {
    // 1. import video (mp4) — bỏ qua nếu đã có project item cùng tên
    let items = await rootItems();
    let clip = items.find((it) => typeof it?.name === 'string' && it.name.includes(base));
    if (!clip) {
      await (await fp()).importFiles([VIDEO]);
      items = await rootItems();
      clip = items.find((it) => typeof it?.name === 'string' && it.name.includes(base));
    }
    if (!clip) {
      out.error = 'không tìm thấy clip sau import';
      return out;
    }
    // 2. tạo sequence từ clip
    const projC = await fp();
    let seq: any;
    try {
      seq = await projC.createSequenceFromMedia(`Recut — ${base}`, [clip]);
    } catch {
      const CPI = pp.ClipProjectItem;
      const c2 = CPI?.cast?.(clip) ?? clip;
      seq = await (await fp()).createSequenceFromMedia(`Recut — ${base}`, [c2]);
    }
    out.sequenceId = seq?.guid?.toString?.() ?? seq?.name ?? null;
    out.sequenceName = seq?.name ?? null;
    await (await fp()).setActiveSequence?.(seq);
    // 3. chọn clip + Scene Edit Detection ('ApplyCuts')
    const sFresh = await (await fp()).getActiveSequence();
    const track = await sFresh.getVideoTrack(0);
    const its = await track.getTrackItems(1, false);
    const sel = await sFresh.getSelection();
    for (const it of its) sel.addItem(it, true);
    await sFresh.setSelection(sel);
    const ok = await pp.SequenceUtils.performSceneEditDetectionOnSelection('ApplyCuts', sel);
    out.sedOk = ok;
    // B8 — đợi SED XONG = số trackitem ỔN ĐỊNH (thay vì đợi cứng 2.5s). Video
    // dài SED chạy lâu hơn → đợi cứng sẽ đếm khi CHƯA xong → sai/thiếu cảnh.
    // Có cắt (cnt>1) ổn định 1.5s → xong sớm; không cắt → bỏ chờ sau ~4s; trần 30s.
    let prev = -1;
    let stable = 0;
    let polls = 0;
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const cnt = (await vItems()).length;
      polls = i + 1;
      if (cnt === prev) {
        stable++;
        if (stable >= (cnt > 1 ? 3 : 8)) break;
      } else {
        stable = 0;
        prev = cnt;
      }
    }
    out.sedPolls = polls;
    // 4. liệt kê cảnh (KHÔNG dọn — giữ sequence cho Lane A)
    const after = await vItems();
    const scenes: any[] = [];
    for (let i = 0; i < after.length; i++) {
      const it = after[i];
      const st = await it.getStartTime?.();
      const du = await it.getDuration?.();
      scenes.push({
        index: i,
        startSec: Number(st?.seconds ?? 0),
        durationSec: Number(du?.seconds ?? 0),
      });
    }
    out.sceneCount = scenes.length;
    out.scenes = scenes;
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  return out;
}

/**
 * RECUT IN-PLACE — cắt cảnh NGAY trên sequence ĐANG MỞ (không tạo sequence mới,
 * không import, không FCPXML). Chạy Premiere native Scene Edit Detection
 * ('ApplyCuts') trên SELECTION hiện tại (nếu người dùng đã chọn clip) — nếu chưa
 * chọn gì thì tự chọn TẤT CẢ clip video trên mọi video-track. Undo = Ctrl+Z
 * (timeline focus). Gọi qua RPC `recut.splitInPlace`.
 *
 * Khác `recutDetectScenes` (Premiere native): hàm kia IMPORT video + tạo
 * sequence "Recut — …" RỜI rồi cắt trong đó; hàm này cắt THẲNG clip người dùng
 * đã thả vào sequence hiện tại — đúng nhu cầu "thả clip vào là cắt để sửa tay".
 */
export async function recutSplitInPlace(
  opts?: { requireSelection?: boolean; reselect?: boolean; scope?: 'selection' | 'track' }
): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as Record<string, any>;
  const out: Record<string, unknown> = {};
  const fp = async (): Promise<any> => await pp.Project.getActiveProject();
  // Thời điểm KẾT THÚC (giây timeline) của 1 track-item — getEndTime, fallback
  // start + (out-in) nếu API thiếu. Dùng để tính SPAN cắt (reselect).
  const endOf = async (it: any): Promise<number> => {
    try {
      const en = Number((await it.getEndTime?.())?.seconds ?? NaN);
      if (Number.isFinite(en)) return en;
    } catch {
      /* fall through */
    }
    try {
      const st = Number((await it.getStartTime?.())?.seconds ?? 0);
      const ip = Number((await it.getInPoint?.())?.seconds ?? 0);
      const op = Number((await it.getOutPoint?.())?.seconds ?? 0);
      if (op > ip) return st + (op - ip);
    } catch {
      /* nope */
    }
    return NaN;
  };
  // Đếm clip video trên MỌI video-track của sequence đang mở.
  const allVideoItems = async (): Promise<any[]> => {
    const s = await (await fp()).getActiveSequence();
    if (!s) return [];
    const n = (await s.getVideoTrackCount?.()) ?? 1;
    const items: any[] = [];
    for (let i = 0; i < n; i++) {
      const t = await s.getVideoTrack?.(i);
      if (!t) continue;
      const its = await t.getTrackItems?.(1, false); // 1 = clip thật, false = bỏ empty
      if (Array.isArray(its)) items.push(...its);
    }
    return items;
  };
  // Khóa SPAN (start|end giây timeline) của 1 item — để map clip ĐANG CHỌN ↔ track.
  // Bền hơn nodeId: item từ selection.getTrackItems() là object "mỏng" (name/nodeId
  // rỗng) ≠ item từ track.getTrackItems(), nhưng getStartTime/End LUÔN đọc được.
  // Linked A/V cùng span → audio track cũng khớp → cắt luôn audio (Q3).
  const spanKey = async (it: any): Promise<string> => {
    const st = Number((await it.getStartTime?.())?.seconds ?? NaN);
    const en = await endOf(it);
    if (!Number.isFinite(st) || !Number.isFinite(en)) return '';
    return `${st.toFixed(3)}|${en.toFixed(3)}`;
  };
  // Mọi track (video + audio) của sequence đang mở, kèm kind + index.
  const allTracks = async (): Promise<{ kind: 'video' | 'audio'; index: number; track: any }[]> => {
    const s = await (await fp()).getActiveSequence();
    if (!s) return [];
    const acc: { kind: 'video' | 'audio'; index: number; track: any }[] = [];
    const vn = (await s.getVideoTrackCount?.()) ?? 0;
    for (let i = 0; i < vn; i++) {
      const t = await s.getVideoTrack?.(i);
      if (t) acc.push({ kind: 'video', index: i, track: t });
    }
    const an = (await s.getAudioTrackCount?.()) ?? 0;
    for (let i = 0; i < an; i++) {
      const t = await s.getAudioTrack?.(i);
      if (t) acc.push({ kind: 'audio', index: i, track: t });
    }
    return acc;
  };
  const itemsOf = async (track: any): Promise<any[]> => {
    const its = await track.getTrackItems?.(1, false);
    return Array.isArray(its) ? its : [];
  };
  const trackLabel = (kind: string, index: number): string =>
    `${kind === 'video' ? 'V' : 'A'}${index + 1}`;
  try {
    const seq0 = await (await fp()).getActiveSequence();
    if (!seq0) {
      out.error = 'Không có sequence đang mở.';
      return out;
    }
    out.sequenceName = seq0?.name ?? null;
    const before = (await allVideoItems()).length;
    out.before = before;
    if (before === 0) {
      out.error = 'Sequence không có clip video nào để cắt.';
      return out;
    }

    // Selection: tôn trọng clip người dùng đã chọn nếu đọc được; nếu không →
    // chọn TẤT CẢ clip video (để chắc chắn có gì đó cho SED cắt).
    const sSel = await (await fp()).getActiveSequence();
    const sel = await sSel.getSelection();
    let honored = false;
    let selItems: any[] = [];
    try {
      const cur = await sel.getTrackItems?.();
      if (Array.isArray(cur) && cur.length > 0) {
        selItems = cur;
        honored = true;
      }
    } catch {
      honored = false;
    }
    // Đường Tab Tự động (requireSelection): KHÔNG fallback cắt cả sequence —
    // chưa chọn gì thì báo lỗi rõ để người dùng chọn clip trước (Recut lo việc cắt-toàn-bộ).
    if (opts?.requireSelection && !honored) {
      out.error = 'Chưa chọn clip nào — hãy chọn ít nhất 1 clip video trong sequence rồi bấm lại.';
      out.usedSelection = false;
      return out;
    }
    if (!honored) {
      const items = await allVideoItems();
      for (const it of items) sel.addItem(it, true); // arg2 = skipDuplicateCheck
      await sSel.setSelection(sel);
    }
    out.usedSelection = honored;
    // selForCut = selection thực sự đưa vào SED (scope='track' sẽ thay bằng cả track).
    // reselectTracks = target track để enumerate lại sau SED (scope='track').
    // span = [min start … max end] các clip SẮP cắt — ghi TRƯỚC SED vì ref cũ CHẾT sau.
    let selForCut: any = sel;
    let reselectTracks: { kind: 'video' | 'audio'; index: number }[] | null = null;
    let span: { start: number; end: number } | null = null;

    if (opts?.scope === 'track' && honored) {
      // scope='track' (Tab Tự động): MỞ RỘNG ra CẢ track (video + audio) chứa clip đã
      // chọn. Map bằng nodeId (chính xác, không lo trùng start-time giữa 2 track).
      // Q2: cắt MỌI track có clip được chọn. Q3: gồm cả audio. Q7: track khóa → báo lỗi.
      const selSpans = new Set<string>();
      for (const it of selItems) {
        const k = await spanKey(it);
        if (k) selSpans.add(k);
      }
      const tracks = await allTracks();
      const targets: { kind: 'video' | 'audio'; index: number; track: any }[] = [];
      const locked: string[] = [];
      for (const t of tracks) {
        let hit = false;
        for (const it of await itemsOf(t.track)) {
          const k = await spanKey(it);
          if (k && selSpans.has(k)) {
            hit = true;
            break;
          }
        }
        if (!hit) continue;
        // Q7 — track khóa: SED không cắt được → thu vào danh sách để báo lỗi rõ.
        if (await t.track.isLocked?.().catch(() => false)) {
          locked.push(trackLabel(t.kind, t.index));
          continue;
        }
        targets.push(t);
      }
      if (locked.length > 0) {
        out.error = `Track đang KHÓA: ${locked.join(', ')} — mở khóa (bấm ổ khóa ở đầu track) rồi cắt lại.`;
        out.scope = 'track';
        return out;
      }
      if (targets.length === 0) {
        out.error = 'Không xác định được track của clip đang chọn — thử chọn lại clip rồi bấm.';
        out.scope = 'track';
        return out;
      }
      // set scope/targetTracks SỚM (trước op rủi ro) → luôn có trong kết quả để chẩn đoán.
      out.scope = 'track';
      out.targetTracks = targets.map((t) => trackLabel(t.kind, t.index)); // báo cáo cả V+A
      // QUAN TRỌNG: SED (performSceneEditDetectionOnSelection) chỉ nhận item VIDEO —
      // thêm item AUDIO vào selection → "Illegal Parameter type". Nên selection cắt =
      // CHỈ item video trên các track video khớp. Audio LINKED tự bị cắt theo khi SED
      // razor video (Q3 qua linkage). targets (V+A) chỉ để BÁO CÁO.
      const videoTargets = targets.filter((t) => t.kind === 'video');
      if (videoTargets.length === 0) {
        out.error =
          'Clip đang chọn không có phần hình (video) để cắt — SED chỉ cắt được video. Hãy chọn clip có video.';
        return out;
      }
      // Gom item VIDEO trên target track (lọc Adjustment Layer — Q6).
      const vItemsToCut: any[] = [];
      let lo = Infinity;
      let hi = -Infinity;
      for (const t of videoTargets) {
        for (const it of await itemsOf(t.track)) {
          if (/adjustment\s*layer/i.test(it?.name ?? '')) continue;
          vItemsToCut.push(it);
          if (opts?.reselect) {
            const st = Number((await it.getStartTime?.())?.seconds ?? NaN);
            const en = await endOf(it);
            if (Number.isFinite(st)) lo = Math.min(lo, st);
            if (Number.isFinite(en)) hi = Math.max(hi, en);
          }
        }
      }
      out.vItemCount = vItemsToCut.length;
      // Dựng selection VIDEO-ONLY theo pattern NATIVE detectScenes (đã proven):
      // getSelection() trả object selection HỢP LỆ + BỀN (khác createEmptySelection-callback
      // vốn chỉ hợp lệ trong callback → "nullptr" khi dùng ngoài). addItem VIDEO → setSelection.
      // Lưu ý: selection có thể còn item CŨ của user (gồm audio A1) → nếu SED lỗi vì audio,
      // diag ở bước SED sẽ lộ ra để xử lý tiếp (clear).
      try {
        out.diagStep = 'start';
        const sedSel = await sSel.getSelection();
        out.diagStep = 'gotSel';
        for (const it of vItemsToCut) sedSel.addItem(it, true);
        out.diagStep = 'addedVideo';
        await sSel.setSelection(sedSel);
        out.diagStep = 'setSelection';
        selForCut = sedSel;
      } catch (e) {
        out.error = `[dựng selection @${out.diagStep}] ${e instanceof Error ? e.message : String(e)}`;
        return out;
      }
      // reselect CHỈ track video (audio linked đã cắt theo nhưng không tự chọn lại được).
      reselectTracks = videoTargets.map((t) => ({ kind: t.kind, index: t.index }));
      if (opts?.reselect && Number.isFinite(lo) && Number.isFinite(hi) && hi > lo)
        span = { start: lo, end: hi };
    } else {
      // scope='selection' (mặc định): ghi SPAN các clip SẮP cắt để reselect sau SED.
      out.scope = 'selection';
      if (opts?.reselect) {
        const src = honored ? selItems : await allVideoItems();
        let lo = Infinity;
        let hi = -Infinity;
        for (const it of src) {
          if (/adjustment\s*layer/i.test(it?.name ?? '')) continue; // Q10 — bỏ Adjustment Layer
          try {
            const st = Number((await it.getStartTime?.())?.seconds ?? NaN);
            const en = await endOf(it);
            if (Number.isFinite(st)) lo = Math.min(lo, st);
            if (Number.isFinite(en)) hi = Math.max(hi, en);
          } catch {
            /* item đọc lỗi → bỏ */
          }
        }
        if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) span = { start: lo, end: hi };
      }
    }

    out.diagStep = 'beforeSED';
    let ok: unknown;
    try {
      ok = await pp.SequenceUtils.performSceneEditDetectionOnSelection('ApplyCuts', selForCut);
    } catch (e) {
      out.error = `[SED] ${e instanceof Error ? e.message : String(e)}`;
      return out;
    }
    out.sedOk = ok;
    out.diagStep = 'afterSED';

    // SED `await` ở trên CHỈ resolve SAU khi cắt xong → cuts đã áp. Poll dưới chỉ
    // XÁC NHẬN số track-item ổn định (đề phòng cập nhật trễ): có cắt (cnt>before)
    // ổn định 1s → xong; không cắt → bỏ sau ~3s; trần ~10s. Timeout dài đã ở server.
    let prev = -1;
    let stable = 0;
    let polls = 0;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const cnt = (await allVideoItems()).length;
      polls = i + 1;
      if (cnt === prev) {
        stable++;
        if (stable >= (cnt > before ? 2 : 6)) break;
      } else {
        stable = 0;
        prev = cnt;
      }
    }
    out.sedPolls = polls;
    const after = (await allVideoItems()).length;
    out.after = after;
    out.added = after - before;
    out.sceneCount = after;

    // Sau SED: hoặc CHỌN LẠI clip mới trong span (Tab Tự động), hoặc DỌN selection.
    // DỌN (mặc định, đường Recut): trước SED ta đã chọn ~N clip; SED THAY chúng bằng
    // clip mới → selection giữ tham chiếu CHẾT → để nguyên dễ làm UXP native lỗi
    // (c0000005) lúc pipeline liền mạch. Bỏ chọn hết.
    try {
      const sClear = await (await fp()).getActiveSequence();
      if (opts?.reselect && span) {
        // CHỌN LẠI clip mới nằm trong span vừa cắt (ref cũ đã chết) — để người dùng
        // làm tiếp (đổ màu/tên…) NGAY trên đúng nhóm vừa cắt. start ∈ [lo, hi).
        // scope='track': enumerate ĐÚNG target track (video+audio); else: mọi video track.
        let fresh: any[] = [];
        if (reselectTracks) {
          const tracks = await allTracks();
          for (const rt of reselectTracks) {
            const t = tracks.find((x) => x.kind === rt.kind && x.index === rt.index);
            if (t) fresh.push(...(await itemsOf(t.track)));
          }
        } else {
          fresh = await allVideoItems();
        }
        const inSpan: any[] = [];
        for (const it of fresh) {
          try {
            const st = Number((await it.getStartTime?.())?.seconds ?? NaN);
            if (Number.isFinite(st) && st >= span.start - 1e-3 && st < span.end - 1e-3)
              inSpan.push(it);
          } catch {
            /* bỏ */
          }
        }
        // Dùng getSelection() (object BỀN) — KHÔNG createEmptySelection(seq) (bug
        // "Illegal Parameter type"). Sau SED getSelection có thể còn ref cũ → bọc
        // try riêng để reselect hỏng cũng KHÔNG chặn kết quả cắt.
        if (inSpan.length > 0 && typeof sClear.setSelection === 'function') {
          try {
            const reSel = await sClear.getSelection();
            for (const it of inSpan) reSel.addItem(it, true);
            await sClear.setSelection(reSel);
            out.reselected = inSpan.length;
          } catch (e2) {
            out.reselectErr = e2 instanceof Error ? e2.message : String(e2);
            out.reselected = 0;
          }
        } else {
          out.reselected = 0;
        }
      } else {
        const empty = pp.TrackItemSelection?.createEmptySelection?.(sClear);
        if (empty && typeof sClear.setSelection === 'function') {
          await sClear.setSelection(empty);
          out.selectionCleared = true;
        }
      }
    } catch (e) {
      out.selectionClearErr = e instanceof Error ? e.message : String(e);
    }
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  return out;
}

/**
 * Đọc SELECTION hiện tại của sequence đang mở → {count, names}. NHẸ — để Tab Tự
 * động POLL (~1.5s) hiển thị "đang chọn N clip" trước khi bấm "Cắt cảnh trên clip
 * đang chọn". Loại Adjustment Layer khỏi đếm (grade AL là việc khác). Không throw
 * (poll êm): mọi lỗi → {count:0}. Gọi qua RPC `auto.selectionInfo`.
 */
export async function selectionInfo(opts?: {
  withTracks?: boolean;
}): Promise<{ count: number; names: string[]; tracks?: string[]; trackItemCount?: number }> {
  if (!ppro) return { count: 0, names: [] };
  const pp = ppro as Record<string, any>;
  // Khóa SPAN (start|end) — map clip đã chọn ↔ track (item selection "mỏng", nodeId
  // rỗng, nhưng start/end luôn đọc được). Đối xứng recutSplitInPlace.
  const spanKey = async (it: any): Promise<string> => {
    try {
      const st = Number((await it.getStartTime?.())?.seconds ?? NaN);
      let en = Number((await it.getEndTime?.())?.seconds ?? NaN);
      if (!Number.isFinite(en)) {
        const ip = Number((await it.getInPoint?.())?.seconds ?? 0);
        const op = Number((await it.getOutPoint?.())?.seconds ?? 0);
        if (op > ip) en = st + (op - ip);
      }
      if (!Number.isFinite(st) || !Number.isFinite(en)) return '';
      return `${st.toFixed(3)}|${en.toFixed(3)}`;
    } catch {
      return '';
    }
  };
  const nameOf = async (it: any): Promise<string> => {
    try {
      const n = await it.getName?.();
      if (typeof n === 'string' && n) return n;
    } catch {
      /* bỏ */
    }
    return it?.name ?? '';
  };
  try {
    const proj = await pp.Project.getActiveProject();
    const seq = await proj?.getActiveSequence?.();
    if (!seq) return { count: 0, names: [] };
    const sel = await seq.getSelection?.();
    const items = (await sel?.getTrackItems?.()) ?? [];
    const names: string[] = [];
    const selSpans = new Set<string>();
    for (const it of items) {
      const nm = await nameOf(it);
      if (/adjustment\s*layer/i.test(nm)) continue; // bỏ Adjustment Layer
      if (nm) names.push(nm);
      if (opts?.withTracks) {
        const k = await spanKey(it);
        if (k) selSpans.add(k);
      }
    }
    // count = số item trong selection (kể cả tên rỗng); names chỉ để hiển thị.
    const rawCount = items.length;
    const res: { count: number; names: string[]; tracks?: string[]; trackItemCount?: number } = {
      count: rawCount,
      names: names.slice(0, 12),
    };
    // withTracks (scope='track'): dò các track (video+audio) chứa clip đã chọn +
    // đếm tổng clip trên các track đó → banner "sẽ cắt cả V2 · M clip". Chỉ chạy
    // khi người dùng bật scope 'track' (poll nặng hơn → tránh khi không cần).
    if (opts?.withTracks && selSpans.size > 0) {
      const tracks: string[] = [];
      let trackItemCount = 0;
      const scan = async (
        kind: 'video' | 'audio',
        countFn: string,
        trackFn: string
      ): Promise<void> => {
        const n = (await seq[countFn]?.()) ?? 0;
        for (let i = 0; i < n; i++) {
          const t = await seq[trackFn]?.(i);
          if (!t) continue;
          const its = (await t.getTrackItems?.(1, false)) ?? [];
          let hit = false;
          let cnt = 0;
          for (const it of its) {
            if (/adjustment\s*layer/i.test(it?.name ?? '')) continue;
            cnt++;
            if (!hit) {
              const k = await spanKey(it);
              if (k && selSpans.has(k)) hit = true;
            }
          }
          if (hit) {
            tracks.push(`${kind === 'video' ? 'V' : 'A'}${i + 1}`);
            trackItemCount += cnt;
          }
        }
      };
      await scan('video', 'getVideoTrackCount', 'getVideoTrack');
      await scan('audio', 'getAudioTrackCount', 'getAudioTrack');
      res.tracks = tracks;
      res.trackItemCount = trackItemCount;
    }
    return res;
  } catch {
    return { count: 0, names: [] };
  }
}

/**
 * SPEED P0 — Import FCPXML (có timeMap retime) vào Premiere + ĐỌC-LẠI getSpeed
 * từng clip để verify retime sống sót qua import. Gọi qua `_debug.fcpxmlImport`.
 * (Để lại sequence mới cho người dùng xem — KHÔNG dọn.)
 */
export async function fcpxmlImportProbe(path?: string): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  if (!path) return { error: '_debug.fcpxmlImport: cần truyền {path} tới file .fcpxml (đã bỏ đường dẫn cứng theo máy)' };
  const pp = ppro as Record<string, any>;
  const fcpxml = path;
  const out: Record<string, unknown> = { fcpxml };
  const proj = await pp.Project.getActiveProject();
  const seqs0 = (await proj.getSequences?.()) ?? [];
  out.before = seqs0.length;
  // RG2: time-box MỖI method (PPro26 import fcpxml có thể TREO ngầm) → không để
  // treo cả probe; báo rõ method nào treo/lỗi/không-tạo-seq.
  const HUNG = Symbol('hung');
  const box = async (p: Promise<unknown>, ms: number): Promise<unknown> => {
    let timer: any;
    const guard = new Promise((res) => {
      timer = setTimeout(() => res(HUNG), ms);
    });
    const r = await Promise.race([p.then((v) => v).catch((e) => e), guard]);
    clearTimeout(timer);
    return r;
  };
  const root = await proj.getRootItem?.();
  const variants: [string, () => Promise<unknown>][] = [
    ['importFiles[suppressUI]', async () => proj.importFiles([fcpxml], true, root, false)],
    ['importSequences[arr]', async () => proj.importSequences([fcpxml])],
    ['importSequences[str]', async () => proj.importSequences(fcpxml)],
  ];
  for (const [label, fn] of variants) {
    try {
      const boxed = await box(fn(), 10000);
      if (boxed === HUNG) {
        out[label] = 'TREO (>10s timeout)';
        continue;
      }
      if (boxed instanceof Error) {
        out[label] = 'THREW: ' + boxed.message.slice(0, 140);
        continue;
      }
      const p2 = await pp.Project.getActiveProject();
      const after = (await p2.getSequences?.()) ?? [];
      if (after.length > seqs0.length) {
        out.importedVia = label;
        out.after = after.length;
        const ns = after[after.length - 1];
        out.newSeqName = ns?.name ?? (await ns?.getName?.());
        const track = await ns.getVideoTrack?.(0);
        const items = (await track?.getTrackItems?.(1, false)) ?? [];
        const clips: any[] = [];
        for (const it of items) {
          clips.push({
            name: await it.getName?.().catch(() => '?'),
            speed: await it.getSpeed?.().catch(() => null),
            startSec: (await it.getStartTime?.().catch(() => null))?.seconds,
            durSec: (await it.getDuration?.().catch(() => null))?.seconds,
          });
        }
        out.clips = clips;
        break;
      }
      out[label] = 'no new seq';
    } catch (e) {
      out[label] = 'THREW: ' + (e instanceof Error ? e.message : String(e)).slice(0, 140);
    }
  }
  return out;
}

// Đuôi file video coi là "nguồn tách-cảnh" hợp lệ.
const VIDEO_EXT = new Set([
  'mp4',
  'mov',
  'mkv',
  'avi',
  'm4v',
  'mts',
  'm2ts',
  'mpg',
  'mpeg',
  'wmv',
  'webm',
  'mxf',
]);
const _isVideoPath = (p: string): boolean => {
  const dot = p.lastIndexOf('.');
  return dot >= 0 && VIDEO_EXT.has(p.slice(dot + 1).toLowerCase());
};

/**
 * RECUT — liệt kê VIDEO trong project (bin) để CHỌN nguồn tách-cảnh thay vì gõ
 * path tay (đóng bug "gõ sai path"). Đi đệ-quy bin (getRootItem→getItems; bin là
 * ProjectItem cần FolderItem.cast mới có getItems — đúng pattern PPro26), lấy path
 * qua ClipProjectItem.cast→getMediaFilePath() (TRẢ PROMISE → await). Lọc đuôi video
 * + CÓ path, DEDUP theo path (clip raw lặp gộp lại), forward-slash, sort tên.
 */
export async function listProjectVideos(): Promise<{ name: string; path: string }[]> {
  if (!ppro) return [];
  const pp = ppro as Record<string, any>;
  const proj = await pp.Project?.getActiveProject?.();
  const root = await proj?.getRootItem?.();
  if (!root) return [];
  const ClipPI = pp.ClipProjectItem as { cast?: (x: unknown) => any } | undefined;
  const Folder = pp.FolderItem as { cast?: (x: unknown) => any } | undefined;
  const seen = new Set<string>();
  const out: { name: string; path: string }[] = [];
  const CAP = 1000;
  const walk = async (item: any, depth: number): Promise<void> => {
    if (out.length >= CAP) return;
    let path = '';
    try {
      const clip = ClipPI?.cast?.(item);
      if (clip?.getMediaFilePath) path = (await clip.getMediaFilePath()) ?? '';
    } catch {
      /* không phải clip media */
    }
    if (path && _isVideoPath(path)) {
      const norm = String(path).split('\\').join('/');
      const key = norm.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        let name = '';
        try {
          name = item?.name ?? (await item?.getName?.()) ?? '';
        } catch {
          /* skip */
        }
        out.push({ name: name || norm.slice(norm.lastIndexOf('/') + 1), path: norm });
      }
    }
    // Đệ quy bin (cast FolderItem mới có getItems). depth ≤ 4 + CAP chống chạy lố.
    if (depth < 4) {
      try {
        let host: any = item;
        if (typeof host.getItems !== 'function') {
          const f = Folder?.cast?.(item);
          if (f?.getItems) host = f;
        }
        if (typeof host.getItems === 'function') {
          const kids = await host.getItems();
          if (Array.isArray(kids)) for (const k of kids) await walk(k, depth + 1);
        }
      } catch {
        /* bin lỗi → bỏ qua nhánh */
      }
    }
  };
  try {
    const items = await root.getItems();
    if (Array.isArray(items)) for (const it of items) await walk(it, 0);
  } catch {
    /* root lỗi → trả những gì có */
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/**
 * RECUT — picker file NATIVE (UXP localFileSystem) cho video CHƯA import vào
 * project. Trả nativePath (forward-slash) hoặc null nếu huỷ / không-UXP.
 * Manifest đã có quyền `localFileSystem: "request"`.
 */
export async function pickVideoFile(): Promise<string | null> {
  try {
    const uxp = require('uxp');
    const fs = uxp?.storage?.localFileSystem;
    if (!fs?.getFileForOpening) return null;
    const picked = await fs.getFileForOpening({
      allowMultiple: false,
      types: [...VIDEO_EXT],
    });
    const entry = Array.isArray(picked) ? picked[0] : picked;
    const native = entry?.nativePath;
    return native ? String(native).split('\\').join('/') : null;
  } catch {
    return null;
  }
}

/**
 * ADJ-LAYER probe — liệt kê item trong bin (nhận diện adjustment layer) + chữ
 * ký các action chèn của SequenceEditor. Gọi qua `_debug.adjLayerProbe`.
 */
export async function adjLayerProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as Record<string, any>;
  const out: Record<string, unknown> = {};
  const proj = await pp.Project?.getActiveProject?.();
  const root = await proj?.getRootItem?.();
  if (!root) return { error: 'no root item' };
  out.rootMembers = listMembers(root);
  // Tìm hàm lấy con của bin.
  let items: any[] = [];
  for (const fn of ['getItems', 'getChildItems', 'getItemsByType', 'children']) {
    try {
      const f = (root as any)[fn];
      if (typeof f === 'function') {
        const r = await f.call(root);
        if (Array.isArray(r) && r.length) {
          items = r;
          out.childGetter = fn;
          break;
        }
      } else if (Array.isArray(f)) {
        items = f;
        out.childGetter = fn + ' (prop)';
        break;
      }
    } catch (e) {
      out[`${fn}_err`] = e instanceof Error ? e.message : String(e);
    }
  }
  out.itemCount = items.length;
  const rows: any[] = [];
  const describe = async (it: any, depth: number): Promise<void> => {
    const o: any = { depth };
    try {
      o.name = it?.name ?? (await it?.getName?.());
    } catch {
      o.name = '?';
    }
    // type là PROPERTY trên ProjectItem PPro26 (không phải method).
    try {
      const t = (it as any).type;
      o.type = typeof t === 'function' ? await t.call(it) : t;
    } catch {
      /* skip */
    }
    // Adjustment layer = ProjectItem KHÔNG có media file path. Lấy path THẬT
    // qua cast ClipProjectItem (đúng pattern PPro26) + fallback method trực tiếp.
    let path = '';
    try {
      const ClipPI = pp.ClipProjectItem as { cast?: (x: unknown) => any } | undefined;
      const clip = ClipPI?.cast?.(it);
      if (clip?.getMediaFilePath) path = (await clip.getMediaFilePath()) ?? '';
    } catch {
      /* not a clip item */
    }
    if (!path) {
      for (const m of ['getMediaFilePath', 'getMediaPath', 'getFilePath']) {
        try {
          const f = (it as any)[m];
          if (typeof f === 'function') {
            const p = await f.call(it);
            if (typeof p === 'string' && p.length > 0) {
              path = p;
              break;
            }
          }
        } catch {
          /* skip */
        }
      }
    }
    o.hasPath = !!path;
    if (path) o.pathTail = path.slice(-40);
    rows.push(o);
    // Đệ quy vào bin (depth tối đa 2). Bin (TYPE_BIN) cần CAST FolderItem mới có
    // getItems (item từ getItems() là ProjectItem, không phải FolderItem).
    if (depth < 2) {
      try {
        let host: any = it;
        if (typeof host.getItems !== 'function') {
          const Folder = pp.FolderItem as { cast?: (x: unknown) => any } | undefined;
          const f = Folder?.cast?.(it);
          if (f?.getItems) host = f;
        }
        if (typeof host.getItems === 'function') {
          const kids = await host.getItems();
          o.childCount = Array.isArray(kids) ? kids.length : 0;
          if (Array.isArray(kids)) for (const k of kids) await describe(k, depth + 1);
        }
      } catch (e) {
        o.childErr = e instanceof Error ? e.message : String(e);
      }
    }
  };
  for (const it of items.slice(0, 60)) await describe(it, 0);
  out.items = rows;
  // Ứng viên adjustment layer: KHÔNG có media path + không phải bin.
  out.adjCandidates = rows.filter((r) => !r.hasPath && !/bin|folder/i.test(String(r.type ?? '')));
  // Chữ ký action chèn của SequenceEditor.
  try {
    const seq = await proj?.getActiveSequence?.();
    const ed = pp.SequenceEditor?.getEditor?.(seq);
    if (ed) {
      out.editorArities = {
        createOverwriteItemAction: ed.createOverwriteItemAction?.length,
        createInsertProjectItemAction: ed.createInsertProjectItemAction?.length,
        createAddItemAction: ed.createAddItemAction?.length,
      };
      out.vTrackCount = await seq?.getVideoTrackCount?.();
    }
  } catch (e) {
    out.editorErr = e instanceof Error ? e.message : String(e);
  }
  return out;
}

/**
 * TỰ RELOAD PANEL: nạp lại bundle JS của panel (để phiên sau tự động hoá quy trình
 * build→reload). Thử location.reload() của webview UXP. Trả về NGAY (reload xảy ra sau
 * timeout ngắn để response kịp về). `_debug.reloadPanel`.
 */
/**
 * PROBE LUT .cube: điều tra UXP có nạp được LUT file vào Lumetri không (Input LUT /
 * Creative Look). Dump member component Lumetri + param "Input LUT"/"Look" + class LUT
 * cấp module. Nếu truyền {path} .cube → thử các method apply/set LUT → đọc lại.
 * `_debug.lutProbe`.
 */
export async function lutProbe(path?: string): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as Record<string, any>;
  const out: Record<string, any> = { path: path ?? null };
  const freshItem = async (): Promise<{ proj: any; item: any }> => {
    const proj = await pp.Project.getActiveProject();
    const seq = await proj.getActiveSequence();
    const track = await seq.getVideoTrack(0);
    const items = await track.getTrackItems(1, false);
    return { proj, item: items[0] };
  };
  const lumOf = async (item: any): Promise<any> => {
    const chain = await item.getComponentChain();
    const n = await chain.getComponentCount();
    for (let i = 0; i < n; i++) {
      const c = await chain.getComponentAtIndex(i);
      if (/lumetri/i.test((await c.getMatchName()) ?? '')) return { chain, c };
    }
    return { chain, c: null };
  };
  const paramByName = async (comp: any, re: RegExp): Promise<any> => {
    const pc = await comp.getParamCount();
    for (let i = 0; i < pc; i++) {
      const p = await comp.getParam(i);
      const dn = ((await p.getDisplayName?.()) ?? p.displayName ?? '').toString();
      if (re.test(dn)) return { p, dn, i };
    }
    return null;
  };
  let appended = false;
  try {
    // Cấp MODULE: class/factory liên quan LUT/Look.
    out.moduleLutApi = listMembers(pp).filter((m: string) => /lut|look|lumetri|creative/i.test(m));
    for (const cls of out.moduleLutApi) {
      try {
        out[`mod_${cls}`] = listMembers(pp[cls]).filter((m: string) => /lut|look|apply|create|import|load|file|from/i.test(m));
      } catch {
        /* */
      }
    }

    let { proj, item } = await freshItem();
    let lo = await lumOf(item);
    if (!lo.c) {
      const comp = await pp.VideoFilterFactory.createComponent('AE.ADBE Lumetri');
      await proj.executeTransaction((c: any) => c.addAction(lo.chain.createAppendComponentAction(comp)), 'lut add lumetri');
      appended = true;
      ({ proj, item } = await freshItem());
      lo = await lumOf(item);
    }
    if (!lo.c) return out;
    const lum = lo.c;

    // Cấp COMPONENT: member liên quan LUT/Look/apply.
    out.compLutApi = listMembers(lum).filter((m: string) => /lut|look|apply|import|load|cube|file|creative/i.test(m));
    // Param "Input LUT" + "Look": member + có setter file không.
    for (const [key, re] of [['inputLut', /input lut/i], ['look', /^look$/i]] as [string, RegExp][]) {
      const pr = await paramByName(lum, re);
      if (pr) out[key + 'Param'] = { i: pr.i, dn: pr.dn, members: listMembers(pr.p).filter((m: string) => /lut|look|file|path|set|apply|value/i.test(m)) };
    }

    // Nếu có path → thử các method nạp LUT.
    if (path) {
      const attempts: any[] = [];
      const tryFns = ['applyLook', 'applyLUT', 'applyLut', 'setLook', 'setInputLUT', 'setLUT', 'loadLUT', 'importLUT'];
      for (const fn of tryFns) {
        if (typeof lum[fn] === 'function') {
          try {
            const r = await lum[fn](path);
            attempts.push({ fn, ok: true, ret: String(r).slice(0, 40) });
          } catch (e) {
            attempts.push({ fn, ok: false, err: (e instanceof Error ? e.message : String(e)).slice(0, 80) });
          }
        }
      }
      // Thử qua class module (vd pp.LumetriLook.createFromFile / pp.LUT.load).
      for (const cls of out.moduleLutApi as string[]) {
        const C = pp[cls];
        for (const fn of ['createFromFile', 'fromFile', 'load', 'import', 'create']) {
          if (C && typeof C[fn] === 'function') {
            try {
              const look = await C[fn](path);
              attempts.push({ via: `${cls}.${fn}`, ok: !!look, built: !!look });
            } catch (e) {
              attempts.push({ via: `${cls}.${fn}`, ok: false, err: (e instanceof Error ? e.message : String(e)).slice(0, 80) });
            }
          }
        }
      }
      out.applyAttempts = attempts;
    }
  } catch (e) {
    out.err = (e instanceof Error ? e.message : String(e)).slice(0, 200);
  } finally {
    if (appended) {
      try {
        const f = await freshItem();
        const lo = await lumOf(f.item);
        if (lo.c) await f.proj.executeTransaction((c: any) => c.addAction(lo.chain.createRemoveComponentAction(lo.c)), 'lut cleanup');
        out.cleaned = true;
      } catch {
        /* */
      }
    }
  }
  return out;
}

/**
 * PROBE BEAUTY BOX (effect third-party): (1) dump VideoFilterFactory + thử liệt kê
 * matchName mọi effect đã cài → lọc beauty/anarchy/smooth. (2) thử createComponent với
 * các matchName đoán (+ query nếu truyền) → cái nào tạo được. (3) nếu tạo được → append
 * lên clip[0], verify, rồi GỠ (cleanup). `_debug.beautyBoxProbe` (params: {query?}).
 */
export async function beautyBoxProbe(query?: string): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as Record<string, any>;
  const out: Record<string, any> = {};
  const VFF = pp.VideoFilterFactory;
  if (!VFF?.createComponent) return { error: 'VideoFilterFactory.createComponent không có' };
  out.vffMembers = listMembers(VFF);

  // (1) Thử các method liệt kê effect (tên hay gặp) → lọc beauty/anarchy/smooth/retouch.
  const listFns = listMembers(VFF).filter((m: string) => /list|all|names|matchname|filters|components|get/i.test(m));
  out.vffListCandidates = listFns;
  let allNames: string[] = [];
  for (const fn of ['getComponentMatchNames', 'getVideoFilterMatchNames', 'getMatchNames', 'getFilters', 'getComponents', 'getFilterNames']) {
    try {
      if (typeof VFF[fn] === 'function') {
        const r = await VFF[fn]();
        if (Array.isArray(r) && r.length) {
          allNames = r.map((x: any) => (typeof x === 'string' ? x : x?.matchName ?? x?.name ?? String(x)));
          out.listVia = fn;
          break;
        }
      }
    } catch (e) {
      out[`list_${fn}_err`] = (e instanceof Error ? e.message : String(e)).slice(0, 60);
    }
  }
  out.totalEffectsListed = allNames.length;
  if (allNames.length) {
    out.beautyMatches = allNames.filter((n) => /beaut|anarchy|smooth|retouch|skin/i.test(n));
    if (query) out.queryMatches = allNames.filter((n) => n.toLowerCase().includes(query.toLowerCase()));
  }

  // (2) Thử createComponent với các matchName ĐOÁN + query.
  const guesses = [
    query,
    'Digital Anarchy Beauty Box',
    'Beauty Box',
    'Digital Anarchy Beauty Box 5.0',
    'Digital Anarchy Beauty Box 5',
    'DA Beauty Box',
    'BeautyBox',
    ...(out.beautyMatches ?? []),
  ].filter((x): x is string => !!x);
  const created: any[] = [];
  let goodName: string | null = null;
  for (const name of [...new Set(guesses)]) {
    try {
      const comp = await VFF.createComponent(name);
      const ok = !!comp;
      created.push({ name, ok });
      if (ok && !goodName) goodName = name;
    } catch (e) {
      created.push({ name, ok: false, err: (e instanceof Error ? e.message : String(e)).slice(0, 60) });
    }
  }
  out.createAttempts = created;
  out.goodMatchName = goodName;

  // (3) Nếu tạo được → append lên clip[0] V1 + verify + gỡ.
  if (goodName) {
    try {
      const proj = await pp.Project.getActiveProject();
      const seq = await proj.getActiveSequence();
      const track = await seq.getVideoTrack(0);
      const items = await track.getTrackItems(1, false);
      const item = items[0];
      const comp = await VFF.createComponent(goodName);
      const chain = await item.getComponentChain();
      const before = await chain.getComponentCount();
      await proj.executeTransaction((c: any) => c.addAction(chain.createAppendComponentAction(comp)), 'bb apply');
      // verify
      const item2 = (await (await seq.getVideoTrack(0)).getTrackItems(1, false))[0];
      const ch2 = await item2.getComponentChain();
      const after = await ch2.getComponentCount();
      const names: string[] = [];
      for (let i = 0; i < after; i++) names.push((await (await ch2.getComponentAtIndex(i)).getMatchName()) ?? '');
      out.appended = after > before;
      out.chainAfter = names;
      // GỠ component vừa thêm (cái cuối)
      if (after > before) {
        const last = await ch2.getComponentAtIndex(after - 1);
        await proj.executeTransaction((c: any) => c.addAction(ch2.createRemoveComponentAction(last)), 'bb cleanup');
        out.cleaned = true;
      }
    } catch (e) {
      out.applyErr = (e instanceof Error ? e.message : String(e)).slice(0, 140);
    }
  }
  return out;
}

/**
 * PROBE PARAM BEAUTY BOX: tạo component Beauty Box → dump displayName + giá trị mọi
 * param (để biết tên chính xác 'Smoothing Amount'… mà set). Không append (khỏi dọn).
 * `_debug.beautyBoxParamProbe`.
 */
export async function beautyBoxParamProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as Record<string, any>;
  const out: Record<string, any> = {};
  const readVal = (v: any): string => {
    try {
      if (v == null) return String(v);
      if (typeof v === 'number') return `num:${v}`;
      const inner = v.value;
      if (typeof inner === 'number') return `${inner}`;
      if (inner && typeof inner === 'object') {
        const iv = inner.value;
        if (typeof iv === 'number') return `${iv}`;
        return `obj[${Object.keys(inner).slice(0, 6).join(',')}]`;
      }
      return typeof v;
    } catch {
      return '?';
    }
  };
  let appended = false;
  try {
    const proj = await pp.Project.getActiveProject();
    const seq = await proj.getActiveSequence();
    const track = await seq.getVideoTrack(0);
    const item = (await track.getTrackItems(1, false))[0];
    let chain = await item.getComponentChain();
    const findBB = async (ch: any): Promise<any> => {
      const n = await ch.getComponentCount();
      for (let i = 0; i < n; i++) {
        const c = await ch.getComponentAtIndex(i);
        if (/beauty|anarchy/i.test((await c.getMatchName()) ?? '')) return c;
      }
      return null;
    };
    let comp = await findBB(chain);
    if (!comp) {
      const created = await pp.VideoFilterFactory.createComponent('AE.Digital Anarchy Beauty Box');
      await proj.executeTransaction((c: any) => c.addAction(chain.createAppendComponentAction(created)), 'bbparam add');
      appended = true;
      const item2 = (await (await seq.getVideoTrack(0)).getTrackItems(1, false))[0];
      chain = await item2.getComponentChain();
      comp = await findBB(chain);
    }
    if (!comp) return { error: 'không thấy Beauty Box trên clip' };
    out.appendedForProbe = appended;
    const pc = await comp.getParamCount();
    out.paramCount = pc;
    const rows: any[] = [];
    for (let i = 0; i < pc; i++) {
      const p = await comp.getParam(i);
      const dn = ((await p.getDisplayName?.()) ?? p.displayName ?? `#${i}`).toString();
      let val = '?';
      try {
        val = readVal(await p.getStartValue?.());
      } catch (e) {
        val = 'ERR';
      }
      const facs = actionFactories(listMembers(p));
      rows.push({ i, dn, val, settable: facs.includes('createSetValueAction') });
    }
    out.params = rows;
  } catch (e) {
    out.err = (e instanceof Error ? e.message : String(e)).slice(0, 180);
  } finally {
    if (appended) {
      try {
        const proj = await pp.Project.getActiveProject();
        const seq = await proj.getActiveSequence();
        const item = (await (await seq.getVideoTrack(0)).getTrackItems(1, false))[0];
        const ch = await item.getComponentChain();
        const n = await ch.getComponentCount();
        for (let i = n - 1; i >= 0; i--) {
          const c = await ch.getComponentAtIndex(i);
          if (/beauty|anarchy/i.test((await c.getMatchName()) ?? '')) {
            await proj.executeTransaction((cc: any) => cc.addAction(ch.createRemoveComponentAction(c)), 'bbparam cleanup');
            break;
          }
        }
      } catch {
        /* */
      }
    }
  }
  return out;
}

export async function reloadPanel(): Promise<Record<string, unknown>> {
  const g = globalThis as any;
  const hasLoc = !!(g.location && typeof g.location.reload === 'function');
  setTimeout(() => {
    try {
      if (hasLoc) g.location.reload();
    } catch {
      /* */
    }
  }, 250);
  return { reloading: hasLoc, method: hasLoc ? 'location.reload' : 'none-available' };
}

/**
 * PROBE COLOR WHEELS / CURVES: trên Lumetri clip[0] → dump TOÀN BỘ param (index+tên+
 * HÌNH DẠNG giá trị getStartValue) để biết format của "Color Wheels & Match" (Lift/
 * Gamma/Gain) + Curves (là số / màu {r,g,b} / mảng điểm?). Sau đó THỬ set 1 wheel vùng
 * tối về teal + đọc lại → biết ghi được không & format nào. Tự dọn Lumetri nếu tự tạo.
 * `_debug.colorWheelsProbe`.
 */
export async function colorWheelsProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as Record<string, any>;
  const out: Record<string, any> = {};
  const shape = (v: any): string => {
    try {
      if (v === null || v === undefined) return String(v);
      if (typeof v === 'number') return `num:${v}`;
      if (typeof v !== 'object') return `${typeof v}:${v}`;
      const inner = v.value; // keyframe: .value là getter (JSON.stringify ra {})
      if (typeof inner === 'number') return `kf.num:${inner}`;
      if (inner && typeof inner === 'object') {
        const iv = inner.value;
        if (typeof iv === 'number') return `kf2.num:${iv}`;
        const rgb = ['red', 'green', 'blue', 'r', 'g', 'b'].filter((k) => inner[k] !== undefined);
        if (rgb.length) return `kf.color{${rgb.map((k) => k + '=' + inner[k]).join(',')}}`;
        return `kf.obj members[${listMembers(inner).slice(0, 12).join(',')}]`;
      }
      return `obj members[${listMembers(v).slice(0, 14).join(',')}]`;
    } catch (e) {
      return 'ERR:' + (e instanceof Error ? e.message : String(e)).slice(0, 40);
    }
  };
  const freshItem = async (): Promise<{ proj: any; item: any }> => {
    const proj = await pp.Project.getActiveProject();
    const seq = await proj.getActiveSequence();
    const track = await seq.getVideoTrack(0);
    const items = await track.getTrackItems(1, false);
    return { proj, item: items[0] };
  };
  const lumOf = async (item: any): Promise<any> => {
    const chain = await item.getComponentChain();
    const n = await chain.getComponentCount();
    for (let i = 0; i < n; i++) {
      const c = await chain.getComponentAtIndex(i);
      if (/lumetri/i.test((await c.getMatchName()) ?? '')) return { chain, c };
    }
    return { chain, c: null };
  };
  let appended = false;
  try {
    let { proj, item } = await freshItem();
    let lo = await lumOf(item);
    if (!lo.c) {
      const comp = await pp.VideoFilterFactory.createComponent('AE.ADBE Lumetri');
      await proj.executeTransaction((c: any) => c.addAction(lo.chain.createAppendComponentAction(comp)), 'cw add lumetri');
      appended = true;
      ({ proj, item } = await freshItem());
      lo = await lumOf(item);
    }
    if (!lo.c) return { error: 'no lumetri' };
    const lum = lo.c;
    const pc = await lum.getParamCount();
    out.paramCount = pc;
    const rows: any[] = [];
    for (let i = 0; i < pc; i++) {
      const p = await lum.getParam(i);
      const dn = ((await p.getDisplayName?.()) ?? p.displayName ?? `#${i}`).toString();
      let raw: any = '(no getStartValue)';
      try {
        raw = shape(await p.getStartValue?.());
      } catch (e) {
        raw = 'ERR:' + (e instanceof Error ? e.message : String(e)).slice(0, 40);
      }
      rows.push({ i, dn, val: raw, members: actionFactories(listMembers(p)) });
    }
    out.allParams = rows.map((r) => ({ i: r.i, dn: r.dn, val: r.val }));
    // Vùng quan tâm: từ "Color Wheels & Match" trở đi + Curves.
    const cwIdx = rows.findIndex((r) => /color wheels/i.test(r.dn));
    out.colorWheelsGroupIdx = cwIdx;
    out.wheelRegion = cwIdx >= 0 ? rows.slice(cwIdx, cwIdx + 14).map((r) => ({ i: r.i, dn: r.dn, val: r.val })) : [];
    out.curvesRegion = rows
      .filter((r) => /curve/i.test(r.dn))
      .map((r) => ({ i: r.i, dn: r.dn, val: r.val }));
    // Ứng viên wheel: param sau nhóm color-wheels có value dạng OBJECT (màu/vector).
    out.objValueParams = rows
      .filter((r) => typeof r.val === 'string' && r.val.startsWith('obj'))
      .map((r) => ({ i: r.i, dn: r.dn, val: r.val }));

    // THỬ SET các param vùng wheels theo INDEX với nhiều FORMAT → biết ghi được không & format nào.
    if (cwIdx >= 0) {
      const fmts: [string, any][] = [
        ['num', 0.2],
        ['rgb', { red: 0.3, green: 0.55, blue: 0.85 }],
        ['kf.rgb', { value: { red: 0.3, green: 0.55, blue: 0.85 } }],
      ];
      const attempts: any[] = [];
      for (let k = cwIdx; k < Math.min(cwIdx + 6, pc); k++) {
        const p = await lum.getParam(k);
        const dn = rows[k]?.dn ?? `#${k}`;
        let done = false;
        for (const [label, val] of fmts) {
          try {
            const kf = await p.createKeyframe(val);
            const act = p.createSetValueAction(kf);
            await proj.executeTransaction((c: any) => c.addAction(act), `cw set ${k}`);
            const after = shape(await (await lum.getParam(k)).getStartValue());
            attempts.push({ k, dn, fmt: label, ok: true, after });
            done = true;
            break;
          } catch (e) {
            attempts.push({ k, dn, fmt: label, ok: false, err: (e instanceof Error ? e.message : String(e)).slice(0, 50) });
          }
        }
        if (done) out.wheelWritable = true;
      }
      out.setAttempts = attempts;
    }
  } catch (e) {
    out.err = (e instanceof Error ? e.message : String(e)).slice(0, 180);
  } finally {
    if (appended) {
      try {
        const f = await freshItem();
        const lo = await lumOf(f.item);
        if (lo.c) await f.proj.executeTransaction((c: any) => c.addAction(lo.chain.createRemoveComponentAction(lo.c)), 'cw cleanup');
        out.cleaned = true;
      } catch {
        /* */
      }
    }
  }
  return out;
}

/**
 * SPIKE ĐỔ LOOK BẰNG ADJUSTMENT LAYER: tìm ProjectItem "Adjustment Layer" → chọn
 * track video TRỐNG cao nhất → đặt t=0 (createInsertProjectItemAction trong
 * lockedAccess) → KÉO DÀI out-point phủ hết sequence → đổ Lumetri ĐEN-TRẮNG (sat=0)
 * để CHỨNG MINH grade xuyên xuống các clip dưới. ĐỂ NGUYÊN trên timeline (Ctrl-Z gỡ).
 * `_debug.adjLayerPlaceProbe`.
 */
export async function adjLayerPlaceProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as Record<string, any>;
  const out: Record<string, any> = {};
  const num = (v: any): number =>
    v && typeof v === 'object' && 'value' in v ? Number(v.value) : Number(v);
  const secOf = (t: any): number => {
    try {
      if (t == null) return NaN;
      if (typeof t.seconds === 'number') return t.seconds;
      if (typeof t.ticks === 'number') return t.ticks / 254016000000;
      return num(t);
    } catch {
      return NaN;
    }
  };
  try {
    const proj = await pp.Project.getActiveProject();
    const seq = await proj.getActiveSequence();
    if (!seq) return { error: 'no active sequence' };
    const TickTime = pp.TickTime as { createWithSeconds?: (s: number) => any };

    // 1) Tìm ProjectItem "Adjustment Layer" (root + 1 cấp bin).
    const root = await proj.getRootItem();
    const collect = async (host: any, depth: number, acc: any[]): Promise<void> => {
      let kids: any[] = [];
      try {
        kids = (await host.getItems?.()) ?? [];
      } catch {
        /* */
      }
      for (const k of kids) {
        acc.push(k);
        if (depth < 1) {
          const Folder = pp.FolderItem as { cast?: (x: unknown) => any } | undefined;
          const f = Folder?.cast?.(k);
          if (f?.getItems) await collect(f, depth + 1, acc);
        }
      }
    };
    const all: any[] = [];
    await collect(root, 0, all);
    let adj: any = null;
    for (const it of all) {
      const nm = (it?.name ?? (await it?.getName?.()) ?? '').toString();
      if (/adjustment layer/i.test(nm)) {
        adj = it;
        break;
      }
    }
    out.adjFound = !!adj;
    if (!adj) {
      out.hint = 'Chưa có "Adjustment Layer" trong project — tạo tay: File → New → Adjustment Layer.';
      return out;
    }

    // 2) Chọn track video TRỐNG cao nhất (index lớn nhất có 0 item).
    const vcount = await seq.getVideoTrackCount();
    out.vTrackCount = vcount;
    const occ: number[] = [];
    for (let i = 0; i < vcount; i++) {
      const tr = await seq.getVideoTrack(i);
      const its = await tr.getTrackItems(1, true);
      occ.push(Array.isArray(its) ? its.length : -1);
    }
    out.trackOccupancy = occ; // vd [3,0,0] → V1 có 3 clip, V2/V3 trống
    let target = -1;
    for (let i = vcount - 1; i >= 0; i--) {
      if (occ[i] === 0) {
        target = i;
        break;
      }
    }
    // Không có track trống → THỬ THÊM 1 track video (dump API + quét signature).
    if (target < 0) {
      out.noEmptyTrack = true;
      out.seqTrackApi = listMembers(seq).filter((m: string) => /track/i.test(m));
      const ed0 = pp.SequenceEditor?.getEditor?.(seq);
      out.editorTrackApi = ed0 ? listMembers(ed0).filter((m: string) => /track/i.test(m)) : [];
      const tryAdd = async (label: string, fn: () => any): Promise<boolean> => {
        try {
          await fn();
          const nv = await seq.getVideoTrackCount();
          if (nv > vcount) {
            out.addTrackVia = label;
            return true;
          }
        } catch (e) {
          out[`add_${label}_err`] = (e instanceof Error ? e.message : String(e)).slice(0, 100);
        }
        return false;
      };
      let added = false;
      // a) seq.addTracks / addVideoTrack (nhiều signature Adobe hay dùng)
      if (typeof (seq as any).addTracks === 'function') {
        added =
          (await tryAdd('addTracks(1,vcount,0,0)', () => proj.lockedAccess(() => (seq as any).addTracks(1, vcount, 0, 0)))) ||
          (await tryAdd('addTracks(1)', () => proj.lockedAccess(() => (seq as any).addTracks(1))));
      }
      if (!added && typeof (seq as any).addVideoTrack === 'function')
        added = await tryAdd('addVideoTrack', () => proj.lockedAccess(() => (seq as any).addVideoTrack()));
      // b) SequenceEditor.createAddTracksAction(...) qua transaction
      if (!added) {
        const ed = pp.SequenceEditor?.getEditor?.(seq);
        for (const fac of (ed ? listMembers(ed) : []).filter((m: string) => /addtrack|addvideotrack|inserttrack/i.test(m))) {
          added = await tryAdd('editor.' + fac, () =>
            proj.lockedAccess(() => {
              const e2 = pp.SequenceEditor.getEditor(seq);
              const act = (e2 as any)[fac](1, vcount, 0, 0);
              return proj.executeTransaction((c: any) => c.addAction(act), 'spike add vtrack');
            })
          );
          if (added) break;
        }
      }
      if (added) {
        const nv = await seq.getVideoTrackCount();
        target = nv - 1; // track mới = trên cùng, trống
        out.addedTrack = true;
      } else {
        out.hint = 'Không có track video trống VÀ chưa tự thêm được track — cần thêm track tay hoặc dọn 1 track trên cùng.';
        return out;
      }
    }
    out.targetTrack = target;

    // 3) Đặt adjustment layer tại t=0 trên track đích (lockedAccess + insert).
    const ClipPI = pp.ClipProjectItem as { cast?: (i: unknown) => unknown } | undefined;
    const adjCast = ClipPI?.cast?.(adj) ?? adj;
    const tick0 = TickTime.createWithSeconds!(0);
    const box: { ok: unknown; err?: string } = { ok: null };
    proj.lockedAccess(() => {
      const ed = pp.SequenceEditor.getEditor(seq);
      // ai=-1 (adjustment layer video-only). limitShift=false (overwrite chồng).
      for (const [item, ai] of [
        [adjCast, -1],
        [adj, -1],
        [adjCast, 0],
      ] as [unknown, number][]) {
        try {
          const act = ed.createInsertProjectItemAction(item, tick0, target, ai, false);
          box.ok = proj.executeTransaction((c: any) => c.addAction(act), 'spike place adj');
          return;
        } catch (e) {
          box.err = (e instanceof Error ? e.message : String(e)).slice(0, 120);
        }
      }
    });
    out.placed = box.ok !== null;
    if (box.ok === null) {
      out.placeErr = box.err ?? 'insert build/exec fail';
      return out;
    }

    // 4) Lấy lại trackItem vừa đặt + KÉO DÀI out-point phủ hết sequence.
    const seqEndSec = secOf(await seq.getEndTime());
    out.seqEndSec = Math.round(seqEndSec * 100) / 100;
    let placed: any = null;
    {
      const tr = await seq.getVideoTrack(target);
      const its = await tr.getTrackItems(1, true);
      placed = Array.isArray(its) && its.length ? its[0] : null;
    }
    if (!placed) {
      out.readbackErr = 'không thấy trackItem sau khi đặt';
      return out;
    }
    out.placedStartSec = Math.round(secOf(await placed.getStartTime?.()) * 100) / 100;
    out.placedEndSec = Math.round(secOf(await placed.getEndTime?.()) * 100) / 100;
    out.placedFactories = actionFactories(listMembers(placed));
    // Thử kéo dài: tìm factory set-end/out.
    const endFac = out.placedFactories.find((f: string) => /createSetEnd|SetOutPoint|SetEndTime|SetDuration/i.test(f));
    out.endFactory = endFac ?? '(none)';
    if (endFac) {
      try {
        const endTick = TickTime.createWithSeconds!(seqEndSec);
        proj.lockedAccess(() => {
          const act = placed[endFac](endTick);
          proj.executeTransaction((c: any) => c.addAction(act), 'spike extend adj');
        });
        // đọc lại
        const tr2 = await seq.getVideoTrack(target);
        const its2 = await tr2.getTrackItems(1, true);
        const p2 = its2[0];
        out.extendedEndSec = Math.round(secOf(await p2.getEndTime?.()) * 100) / 100;
        out.extended = Math.abs(out.extendedEndSec - out.seqEndSec) < 0.5;
      } catch (e) {
        out.extendErr = (e instanceof Error ? e.message : String(e)).slice(0, 140);
      }
    }

    // 5) Đổ Lumetri ĐEN-TRẮNG (sat=0) lên adjustment layer → thấy cả timeline xám.
    try {
      const tr3 = await seq.getVideoTrack(target);
      const its3 = await tr3.getTrackItems(1, true);
      const p3 = its3[0];
      const chain = await p3.getComponentChain();
      const n = await chain.getComponentCount();
      let lum: any = null;
      for (let i = 0; i < n; i++) {
        const c = await chain.getComponentAtIndex(i);
        if (/lumetri/i.test((await c.getMatchName()) ?? '')) {
          lum = c;
          break;
        }
      }
      if (!lum) {
        const comp = await pp.VideoFilterFactory.createComponent('AE.ADBE Lumetri');
        await proj.executeTransaction(
          (c: any) => c.addAction(chain.createAppendComponentAction(comp)),
          'spike adj add lumetri'
        );
        const tr4 = await seq.getVideoTrack(target);
        const its4 = await tr4.getTrackItems(1, true);
        const ch4 = await its4[0].getComponentChain();
        const n4 = await ch4.getComponentCount();
        for (let i = 0; i < n4; i++) {
          const c = await ch4.getComponentAtIndex(i);
          if (/lumetri/i.test((await c.getMatchName()) ?? '')) {
            lum = c;
            break;
          }
        }
      }
      out.adjHasLumetri = !!lum;
      if (lum) {
        const pc = await lum.getParamCount();
        for (let i = 0; i < pc; i++) {
          const p = await lum.getParam(i);
          const dn = ((await p.getDisplayName?.()) ?? p.displayName ?? '').toString().toLowerCase();
          if (dn === 'saturation') {
            const kf = await p.createKeyframe(0); // đen trắng — dễ thấy nhất
            await proj.executeTransaction((c: any) => c.addAction(p.createSetValueAction(kf)), 'spike adj bw');
            out.appliedBW = true;
            break;
          }
        }
      }
    } catch (e) {
      out.gradeErr = (e instanceof Error ? e.message : String(e)).slice(0, 140);
    }

    out.verdict =
      out.placed && out.adjHasLumetri
        ? 'KHẢ THI — đã đặt adjustment layer + đổ Lumetri. Nhìn timeline: nếu clip dưới thành ĐEN-TRẮNG ⇒ grade xuyên xuống OK. (Ctrl-Z để gỡ)'
        : 'CHƯA trọn — xem các field lỗi ở trên.';
  } catch (e) {
    out.err = (e instanceof Error ? e.message : String(e)).slice(0, 200);
  }
  return out;
}

/**
 * ĐỔ LOOK LÊN CLIP ĐANG CHỌN (phương án 2): đọc selection timeline → với mỗi item
 * video đang chọn (vd Adjustment Layer user đặt sẵn) → ensure Lumetri + set các param
 * `recipe` (khớp displayName). Trả {applied, names, selectedCount}. Không chọn gì → applied 0
 * (server fallback per-clip). RPC `color.applyLookToSelection`.
 */
export async function applyLookToSelection(
  recipe: Record<string, number>
): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as Record<string, any>;
  const out: Record<string, any> = { applied: 0, names: [] as string[] };
  try {
    const proj = await pp.Project.getActiveProject();
    const seq = await proj?.getActiveSequence?.();
    if (!seq) return { error: 'no active sequence' };
    const sel = await seq.getSelection?.();
    const items = (await sel?.getTrackItems?.()) ?? [];
    out.selectedCount = items.length;
    if (!items.length) {
      out.hint = 'Chưa chọn clip nào — hãy click chọn Adjustment Layer (hoặc clip) trên timeline rồi ấn lại.';
      return out;
    }
    const wanted = recipe ?? {};
    const lumOf = async (item: any): Promise<any> => {
      const chain = await item.getComponentChain?.();
      if (!chain) return null;
      const n = await chain.getComponentCount();
      for (let i = 0; i < n; i++) {
        const c = await chain.getComponentAtIndex(i);
        if (/lumetri/i.test((await c.getMatchName()) ?? '')) return { chain, c };
      }
      return { chain, c: null };
    };
    for (const item of items) {
      try {
        let name = '?';
        try {
          name = (item?.name ?? (await item?.getProjectItem?.())?.name ?? '?').toString();
        } catch {
          /* */
        }
        let lo = await lumOf(item);
        if (!lo?.chain) continue; // không phải item video (audio) → bỏ
        if (!lo.c) {
          const comp = await pp.VideoFilterFactory.createComponent('AE.ADBE Lumetri');
          await proj.executeTransaction(
            (c: any) => c.addAction(lo.chain.createAppendComponentAction(comp)),
            'look-sel add lumetri'
          );
          lo = await lumOf(item);
        }
        if (!lo?.c) continue;
        const lum = lo.c;
        const pc = await lum.getParamCount();
        const setKeys = new Set<string>();
        const actions: any[] = [];
        for (let i = 0; i < pc; i++) {
          const p = await lum.getParam(i);
          const dn = ((await p.getDisplayName?.()) ?? p.displayName ?? '').toString().toLowerCase();
          const key = Object.keys(wanted).find((k) => k === dn && wanted[k] !== undefined && !setKeys.has(k));
          if (!key) continue;
          setKeys.add(key);
          try {
            const kf = await p.createKeyframe(wanted[key]);
            actions.push(p.createSetValueAction(kf));
          } catch {
            /* param không set được */
          }
        }
        if (actions.length) {
          await proj.executeTransaction(
            (c: any) => {
              for (const a of actions) c.addAction(a);
            },
            'look-sel set params'
          );
          out.applied++;
          out.names.push(name);
        }
      } catch (e) {
        out.itemErr = (e instanceof Error ? e.message : String(e)).slice(0, 100);
      }
    }
  } catch (e) {
    out.err = (e instanceof Error ? e.message : String(e)).slice(0, 160);
  }
  return out;
}

/**
 * Phase 1 — SPIKE LIVE INSERT: thử `SequenceEditor.createInsertProjectItemAction`
 * THẬT (chèn 1 ProjectItem có sẵn vào CUỐI active sequence trên V1) → read-back
 * số track-item tăng → TỰ GỠ (createRemoveItemsAction). Chèn ở CUỐI để không đè
 * clip nào; nếu gỡ lỗi thì clip nằm cuối (vô hại, Ctrl-Z được). Gọi `_debug.insertProbe`.
 */
export async function insertProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as Record<string, any>;
  const out: Record<string, unknown> = {};
  const freshProj = async (): Promise<any> => pp.Project?.getActiveProject?.();

  const countV0 = async (): Promise<number> => {
    try {
      const seq = await (await freshProj())?.getActiveSequence?.();
      const t = await seq?.getVideoTrack?.(0);
      const items = await t?.getTrackItems?.(1, true);
      return Array.isArray(items) ? items.length : -1;
    } catch {
      return -1;
    }
  };

  try {
    // Đếm TRƯỚC (riêng — chỉ trả number, an toàn).
    const before = await countV0();
    out.beforeCount = before;

    // ── KHỐI FRESH: lấy proj→seq→editor→item→time + BUILD + EXECUTE, KHÔNG await
    //    chen giữa lúc lấy object và lúc dùng (object UXP chết qua await). ──
    const proj = await freshProj();
    const seq = await proj?.getActiveSequence?.();
    if (!seq) return { error: 'no active sequence' };
    const editor = pp.SequenceEditor?.getEditor?.(seq);
    if (!editor?.createInsertProjectItemAction) {
      return { error: 'SequenceEditor.createInsertProjectItemAction không khả dụng' };
    }
    out.removeArity = editor.createRemoveItemsAction?.length;
    const t0 = await seq.getVideoTrack(0);
    const tItems0 = await t0.getTrackItems(1, true);
    if (!Array.isArray(tItems0) || !tItems0.length) {
      return { error: 'V1 chưa có clip nào để lấy ProjectItem mẫu' };
    }
    const pItemRaw = await tItems0[0].getProjectItem?.();
    if (!pItemRaw) return { error: 'getProjectItem() trả null trên clip mẫu' };
    // ClipProjectItem.cast — createInsertProjectItemAction kỳ vọng clip item.
    const ClipPI = pp.ClipProjectItem as { cast?: (i: unknown) => unknown } | undefined;
    const pItem = ClipPI?.cast?.(pItemRaw) ?? pItemRaw;
    out.insertItemName = pItemRaw.name ?? (await pItemRaw.getName?.());
    out.casted = !!ClipPI?.cast?.(pItemRaw);
    const endTime = await seq.getEndTime(); // chèn ở CUỐI → không đè

    // createInsertProjectItemAction(projectItem, time, vTrackIdx, aTrackIdx, limitShift)
    // GỐC RỄ #1 (Adobe community): factory đọc state lúc BUILD → phải nằm TRONG
    // proj.lockedAccess (nếu không: "Script action failed to execute").
    // GỐC RỄ #2: "Invalid parameter" → 1 trong (item/time/trackIdx) sai. BUILD chỉ
    // validate, KHÔNG mutate → quét MA TRẬN combo an toàn để tìm chữ ký đúng.
    out.usedLockedAccess = typeof proj.lockedAccess === 'function';
    const TickTime = pp.TickTime as { createWithSeconds?: (s: number) => unknown } | undefined;
    const tick0 = TickTime?.createWithSeconds?.(0);
    const tick2 = TickTime?.createWithSeconds?.(2);
    const itemVariants: [string, unknown][] = [
      ['cast', pItem],
      ['raw', pItemRaw],
    ];
    const timeVariants: [string, unknown][] = [
      ['end', endTime],
      ['t0', tick0],
      ['t2', tick2],
    ];
    const idxVariants: [string, number, number][] = [
      ['v0a0', 0, 0],
      ['v1a1', 1, 1],
      ['v0a-1', 0, -1],
    ];
    const matrix: Record<string, string> = {};
    interface Combo {
      item: unknown;
      time: unknown;
      vi: number;
      ai: number;
      name: string;
    }
    const box: { winner: Combo | null } = { winner: null };
    proj.lockedAccess(() => {
      const ed = pp.SequenceEditor.getEditor(seq);
      for (const [iN, iv] of itemVariants) {
        for (const [tN, tv] of timeVariants) {
          if (tv == null) continue;
          for (const [xN, vi, ai] of idxVariants) {
            const key = `${iN}|${tN}|${xN}`;
            try {
              ed.createInsertProjectItemAction(iv, tv, vi, ai, false);
              matrix[key] = 'OK';
              if (!box.winner) box.winner = { item: iv, time: tv, vi, ai, name: key };
            } catch (e) {
              matrix[key] = (e instanceof Error ? e.message : String(e)).slice(0, 40);
            }
          }
        }
      }
    });
    out.matrix = matrix;
    const winner = box.winner;
    if (!winner) {
      out.buildErr = 'không combo nào build được';
      return out;
    }
    out.winner = { vi: winner.vi, ai: winner.ai, combo: winner.name };

    // EXECUTE combo thắng (build lại + addAction TRONG lockedAccess).
    let ok: unknown;
    try {
      proj.lockedAccess(() => {
        const ed = pp.SequenceEditor.getEditor(seq);
        const act = ed.createInsertProjectItemAction(
          winner.item,
          winner.time,
          winner.vi,
          winner.ai,
          false
        );
        ok = proj.executeTransaction((c: any) => c.addAction(act), 'spike insert');
      });
    } catch (e) {
      out.execErr = (e instanceof Error ? e.message : String(e)).slice(0, 160);
      return out;
    }
    const after = await countV0();
    out.insertOk = ok;
    out.afterCount = after;
    out.inserted = after > before;

    // self-revert: gỡ track-item vừa chèn (cuối V1) qua removeLastItemInLock (đã xác minh).
    if (after > before) {
      try {
        out.revDiag = await removeLastItemInLock(pp, await freshProj());
        out.reverted = (await countV0()) === before;
        out.finalCount = await countV0();
      } catch (e) {
        out.revertErr = (e instanceof Error ? e.message : String(e)).slice(0, 120);
      }
    }
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  return out;
}

/**
 * Gỡ track-item CUỐI của V0, an toàn về vòng-đời object: acquire MỌI thứ
 * (seq→track→items→last→editor→selection) BÊN TRONG `await proj.lockedAccess(async)`
 * — lock giữ object hợp lệ suốt callback (né "script object no longer valid").
 * Chữ ký remove đã xác minh LIVE: createRemoveItemsAction(sel, ripple, MediaType).
 * Selection rỗng AN TOÀN qua `TrackItemSelection.createEmptySelection(cb)` (KHÔNG
 * đụng selection UI); fallback `seq.getSelection()`. Trả `{ diag }`.
 */
async function removeLastItemInLock(
  pp: Record<string, any>,
  proj: any
): Promise<Record<string, string>> {
  const diag: Record<string, string> = {};
  const TIS = pp.TrackItemSelection as Record<string, any> | undefined;
  const mediaVideo = pp.Constants?.MediaType?.VIDEO ?? 1;
  // TỔNG HỢP 2 phát hiện:
  //  (1) acquire seq/track/items/last BÊN TRONG `await lockedAccess(async)` — lock
  //      giữ TrackItem hợp lệ (acquire NGOÀI lock → "script object no longer valid").
  //  (2) BUILD action TRONG callback `createEmptySelection` — selection chỉ hợp lệ
  //      trong cb đó; Action đã-build thì bền để executeTransaction sau.
  try {
    await proj.lockedAccess(async () => {
      diag.step = 'acquire';
      const seq = await proj.getActiveSequence();
      const tr = await seq.getVideoTrack(0);
      const items = await tr.getTrackItems(1, true);
      const last = items[items.length - 1];
      const ed = pp.SequenceEditor.getEditor(seq);
      let rAct: any = null;
      diag.step = 'createEmpty';
      TIS?.createEmptySelection?.((sel: any) => {
        sel.addItem(last, true);
        rAct = ed.createRemoveItemsAction(sel, true, mediaVideo);
      });
      diag.builtAction = String(!!rAct);
      diag.step = 'execute';
      if (rAct) {
        await proj.executeTransaction((c: any) => c.addAction(rAct), 'remove last item');
        diag.step = 'done';
      } else {
        diag.err = 'rAct null (createEmptySelection cb không chạy?)';
      }
    });
  } catch (e) {
    diag.err = (e instanceof Error ? e.message : String(e)).slice(0, 70);
  }
  return diag;
}

/**
 * Dọn clip thừa: gỡ ĐÚNG 1 track-item cuối trên V0. Mỗi lần gọi giảm 1 clip.
 * Dùng để dọn leftover của các lần spike trước. `_debug.removeLastClip`.
 */
export async function removeLastClip(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as Record<string, any>;
  const out: Record<string, unknown> = {};
  const freshProj = async (): Promise<any> => pp.Project?.getActiveProject?.();
  const countV0 = async (): Promise<number> => {
    try {
      const seq = await (await freshProj())?.getActiveSequence?.();
      const t = await seq?.getVideoTrack?.(0);
      const items = await t?.getTrackItems?.(1, true);
      return Array.isArray(items) ? items.length : -1;
    } catch {
      return -1;
    }
  };
  try {
    const before = await countV0();
    out.before = before;
    if (before <= 0) return { ...out, error: 'V0 trống' };
    out.diag = await removeLastItemInLock(pp, await freshProj());
    out.after = await countV0();
    out.removed = (out.after as number) === before - 1;
  } catch (e) {
    out.error = (e instanceof Error ? e.message : String(e)).slice(0, 160);
  }
  return out;
}

/**
 * Chèn 1 ProjectItem media RAW vào sequence tại `timeTick` (TickTime) trên track 0/0.
 * Chữ ký đã xác minh: createInsertProjectItemAction(RAW item, time, 0, 0, false) TRONG
 * lockedAccess+executeTransaction. `time` PHẢI là TickTime đã RESOLVE (getEndTime trả
 * Promise → await TRƯỚC, không gọi sync trong lock). `seq`/`pItem`/`timeTick` fresh. Trả ok.
 */
/**
 * C14 — TEST GIẢ THUYẾT "màu clip ĐÓNG BĂNG lúc đặt": đặt projItem màu A → overwrite
 * 1 clip lên V2; đổi projItem màu B → overwrite lên V3. Nếu V2≠V3 màu → per-clip
 * điều khiển được qua (set màu projItem → overwrite). Gọi `_debug.colorPlaceProbe`.
 * (Để lại 2 clip test trên V2/V3 cho user xem; dọn bằng Ctrl+Z.)
 */
export async function colorPlaceProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as any;
  const out: Record<string, unknown> = {};
  const TickTime = pp.TickTime;
  try {
    const proj = await pp.Project.getActiveProject();
    const seq = await proj.getActiveSequence();
    const track = await seq.getVideoTrack(0);
    const items = await track.getTrackItems(1, false);
    const piRaw = await (Array.isArray(items) ? items[0] : null)?.getProjectItem();
    if (!piRaw) return { error: 'không lấy được projectItem' };
    const CPI = pp.ClipProjectItem;
    const pi = CPI?.cast?.(piRaw) ?? piRaw;
    out.vTrackCount = await seq.getVideoTrackCount?.();
    // thử overwrite lên V2 (idx1) màu A, V3 (idx2) màu B
    const place = async (colorIdx: number, vIdx: number, label: string): Promise<void> => {
      try {
        // 1) đổi màu projItem
        await proj.executeTransaction(
          (c: any) => c.addAction(pi.createSetColorLabelAction(colorIdx)),
          'set color ' + label
        );
      } catch (e) {
        out[label + '_color_err'] = String(e).slice(0, 90);
      }
      // 2) overwrite projItem lên track vIdx tại t=0. RAW item (cast → "Invalid parameter").
      const variants: [string, () => unknown][] = [
        ['v_a', () => pp.SequenceEditor.getEditor(seq).createOverwriteItemAction(piRaw, TickTime.createWithSeconds(0), vIdx, vIdx)],
        ['v_neg', () => pp.SequenceEditor.getEditor(seq).createOverwriteItemAction(piRaw, TickTime.createWithSeconds(0), vIdx, -1)],
        ['v_only', () => pp.SequenceEditor.getEditor(seq).createOverwriteItemAction(piRaw, TickTime.createWithSeconds(0), vIdx)],
      ];
      for (const [vn, build] of variants) {
        try {
          let ok: unknown;
          proj.lockedAccess(() => {
            const act = build();
            ok = proj.executeTransaction((c: any) => c.addAction(act), 'overwrite ' + label);
          });
          out[label + '_ok_' + vn] = ok;
          break; // 1 variant thành công là đủ
        } catch (e) {
          out[label + '_err_' + vn] = (e instanceof Error ? e.message : String(e)).slice(0, 90);
        }
      }
    };
    await place(11, 1, 'A_magenta_V2'); // MAGENTA lên V2
    await place(5, 2, 'B_color_V3'); // màu khác lên V3
    out.note = 'Xem V2 vs V3: 2 clip có KHÁC MÀU không? (Ctrl+Z để dọn)';
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  return out;
}

/**
 * C15 — TEST ĐO SAI SỐ đổ-màu-thay-clip: lấy N clip V1 đầu → đọc TICK gốc
 * (start/in/out) → mỗi clip: set in/out nguồn (createSetInOutPointsAction, TickTime
 * GỐC → frame-exact) + màu riêng → overwrite VIDEO-ONLY (aTrackIdx=-1) đè lại →
 * đọc lại so tick → báo sai số (giây/frame). Gọi `_debug.colorReplaceProbe`.
 */
export async function colorReplaceProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as any;
  const out: Record<string, unknown> = {};
  const N = 5;
  try {
    const proj = await pp.Project.getActiveProject();
    const seq = await proj.getActiveSequence();
    const track = await seq.getVideoTrack(0);
    const items = await track.getTrackItems(1, false);
    const fps = (await seq.getVideoTrack?.(0)) ? 30 : 30; // chỉ để quy frame; sai số tính giây
    const orig: any[] = [];
    for (let i = 0; i < Math.min(N, items.length); i++) {
      const it = items[i];
      const st = await it.getStartTime();
      const ip = await it.getInPoint();
      const op = await it.getOutPoint();
      orig.push({ st, ip, op, sSec: Number(st?.seconds ?? 0), iSec: Number(ip?.seconds ?? 0), oSec: Number(op?.seconds ?? 0) });
    }
    const piRaw = await items[0].getProjectItem();
    const CPI = pp.ClipProjectItem;
    const pi = CPI?.cast?.(piRaw) ?? piRaw; // CAST có createSetInOutPointsAction; RAW thì overwrite
    out.hasSetInOut = typeof pi.createSetInOutPointsAction === 'function';
    out.hasSetColor = typeof pi.createSetColorLabelAction === 'function';
    const colors = [11, 5, 2, 14, 3]; // 5 màu phân biệt để mắt thấy
    for (let i = 0; i < orig.length; i++) {
      const o = orig[i];
      try {
        await proj.executeTransaction((c: any) => {
          c.addAction(pi.createSetInOutPointsAction(o.ip, o.op));
          c.addAction(pi.createSetColorLabelAction(colors[i % colors.length]));
        }, 'set src in/out + color ' + i);
      } catch (e) {
        out['set' + i + '_err'] = String(e).slice(0, 90);
        continue;
      }
      // overwrite VIDEO-ONLY (aTrackIdx=-1) lên V1 (vIdx=0) tại start gốc
      const tries: [string, () => unknown][] = [
        ['vneg', () => pp.SequenceEditor.getEditor(seq).createOverwriteItemAction(piRaw, o.st, 0, -1)],
        ['v0', () => pp.SequenceEditor.getEditor(seq).createOverwriteItemAction(piRaw, o.st, 0, 0)],
      ];
      let done = false;
      for (const [vn, build] of tries) {
        try {
          proj.lockedAccess(() => {
            const act = build();
            proj.executeTransaction((c: any) => c.addAction(act), 'overwrite recolor ' + i);
          });
          out['ow' + i] = vn;
          done = true;
          break;
        } catch (e) {
          out['ow' + i + '_' + vn + '_err'] = (e instanceof Error ? e.message : String(e)).slice(0, 80);
        }
      }
      if (!done) out['ow' + i + '_fail'] = true;
    }
    // đọc lại so tick
    const seq2 = await (await pp.Project.getActiveProject()).getActiveSequence();
    const t2 = await seq2.getVideoTrack(0);
    const after = await t2.getTrackItems(1, false);
    const drift: any[] = [];
    let maxd = 0;
    for (let i = 0; i < orig.length && i < after.length; i++) {
      const a = after[i];
      const sd = Math.abs(Number((await a.getStartTime())?.seconds ?? 0) - orig[i].sSec);
      const idd = Math.abs(Number((await a.getInPoint())?.seconds ?? 0) - orig[i].iSec);
      const od = Math.abs(Number((await a.getOutPoint())?.seconds ?? 0) - orig[i].oSec);
      maxd = Math.max(maxd, sd, idd, od);
      drift.push({ i, startDiff: +sd.toFixed(4), inDiff: +idd.toFixed(4), outDiff: +od.toFixed(4) });
    }
    out.drift = drift;
    out.maxDriftSec = +maxd.toFixed(4);
    out.maxDriftFrames = +(maxd * fps).toFixed(2);
    out.note = 'Xem V1 5 clip đầu có 5 MÀU khác nhau không + audio A1 còn nguyên? (Ctrl+Z dọn)';
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  return out;
}

/**
 * SPIKE A (GATE audio) — probe ĐẶT clip AUDIO lên track audio A2 + MUTE A1.
 * Test: import WAV → tìm theo tên → overwrite AUDIO-ONLY (vTrackIdx=-1, aTrackIdx=1=A2)
 * tại t=0 → đọc lại số item A2 → test setMute(A1) round-trip. Quyết định cả hướng
 * tính năng tách-âm (đặt stem lên A2/A3/A4). Gọi `_debug.audioPlaceProbe`.
 */
export async function audioPlaceProbe(wavPath: string): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as any;
  const out: Record<string, any> = { wavPath };
  const fp = async (): Promise<any> => await pp.Project.getActiveProject();
  const base = (wavPath.split(/[\\/]/).pop() ?? '').replace(/\.[^.]+$/, '');
  const rootItems = async (): Promise<any[]> => {
    const r = await (await fp()).getRootItem();
    const it = await r.getItems();
    return Array.isArray(it) ? it : [];
  };
  try {
    const seq0 = await (await fp()).getActiveSequence();
    if (!seq0) return { error: 'Không có sequence đang mở.' };
    out.audioTrackCount = await seq0.getAudioTrackCount?.();
    // 1) import WAV vào root
    const before = (await rootItems()).length;
    await (await fp()).importFiles([wavPath], true, await (await fp()).getRootItem(), false);
    const items = await rootItems();
    out.rootItems = `${before}->${items.length}`;
    let clip: any = null;
    for (const it of items) {
      const nm = it?.name ?? '';
      if (typeof nm === 'string' && nm.includes(base)) clip = it;
    }
    out.foundClip = clip?.name ?? '(none)';
    if (!clip) {
      out.error = 'imported wav not found';
      return out;
    }
    // 2) ĐẶT lên A2 (audio track idx 1), AUDIO-ONLY (vTrackIdx=-1). Thử raw rồi cast.
    const CPI = pp.ClipProjectItem;
    const cast = CPI?.cast?.(clip) ?? clip;
    const T0 = pp.TickTime.createWithSeconds(0);
    const tries: [string, any, number, number][] = [
      ['raw_a1', clip, -1, 1],
      ['cast_a1', cast, -1, 1],
    ];
    let placed = '';
    for (const [name, item, vi, ai] of tries) {
      try {
        const projP = await fp();
        const seqP = await projP.getActiveSequence();
        projP.lockedAccess(() => {
          const ed = pp.SequenceEditor.getEditor(seqP);
          const act = ed.createOverwriteItemAction(item, T0, vi, ai);
          projP.executeTransaction((c: any) => c.addAction(act), 'audio place ' + name);
        });
        placed = name;
        break;
      } catch (e) {
        out['err_' + name] = (e instanceof Error ? e.message : String(e)).slice(0, 90);
      }
    }
    out.placed = placed || 'FAILED';
    // 3) đọc lại số item trên A2 (thử mediaType audio=2, fallback 1)
    const seqR = await (await fp()).getActiveSequence();
    const a2 = await seqR.getAudioTrack(1);
    for (const mt of [2, 1]) {
      try {
        const its = await a2.getTrackItems(mt, false);
        if (Array.isArray(its)) {
          out.a2Items = its.length;
          out.a2MediaType = mt;
          break;
        }
      } catch {
        /* thử mediaType khác */
      }
    }
    // 4) MUTE A1 round-trip (isMuted property + setMute method)
    const a1 = await seqR.getAudioTrack(0);
    out.a1MutedBefore = a1.isMuted;
    try {
      await a1.setMute(true);
      out.a1MutedAfter = (await (await seqR.getAudioTrack(0))).isMuted;
      await (await (await fp()).getActiveSequence()).getAudioTrack(0).setMute(false); // trả lại
    } catch (e) {
      out.muteErr = (e instanceof Error ? e.message : String(e)).slice(0, 90);
    }
    out.note = 'A2 có 1 clip audio test? (Ctrl+Z dọn). placed=cách đặt thành công.';
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  return out;
}

/**
 * PRODUCTION — đặt các stem audio lên track timeline + mute A1.
 * Mỗi stem {path, track}: import WAV → tìm theo tên → overwrite AUDIO-ONLY
 * (vTrackIdx=-1, aTrackIdx=track) tại t=0. Cuối: mute A1 (track 0) nếu muteTrack0.
 * (Verified Spike A: overwrite audio-only RAW item OK; setMute trên track đã-await OK.)
 */
export async function placeAudioStems(
  stems: { path: string; track: number }[],
  muteTrack0 = true
): Promise<{ placed: number; total: number; muted: boolean; errors: string[] }> {
  if (!ppro) return { placed: 0, total: 0, muted: false, errors: ['not in UXP'] };
  const pp = ppro as any;
  const errors: string[] = [];
  const fp = async (): Promise<any> => await pp.Project.getActiveProject();
  const rootItems = async (): Promise<any[]> => {
    const r = await (await fp()).getRootItem();
    const it = await r.getItems();
    return Array.isArray(it) ? it : [];
  };
  const T0 = pp.TickTime.createWithSeconds(0);
  let placed = 0;
  for (const stem of stems) {
    try {
      const base = (stem.path.split(/[\\/]/).pop() ?? '').replace(/\.[^.]+$/, '');
      await (await fp()).importFiles([stem.path], true, await (await fp()).getRootItem(), false);
      const items = await rootItems();
      let clip: any = null;
      for (const it of items) {
        const nm = it?.name ?? '';
        if (typeof nm === 'string' && nm.includes(base)) clip = it; // lấy bản khớp cuối (mới import)
      }
      if (!clip) {
        errors.push(`${base}: import không thấy`);
        continue;
      }
      const projP = await fp();
      const seqP = await projP.getActiveSequence();
      projP.lockedAccess(() => {
        const ed = pp.SequenceEditor.getEditor(seqP);
        const act = ed.createOverwriteItemAction(clip, T0, -1, stem.track); // audio-only lên aTrack
        projP.executeTransaction((c: any) => c.addAction(act), 'place stem A' + (stem.track + 1));
      });
      placed++;
    } catch (e) {
      errors.push(`A${stem.track + 1}: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`);
    }
  }
  let muted = false;
  if (muteTrack0) {
    try {
      const a1 = await (await (await fp()).getActiveSequence()).getAudioTrack(0);
      await a1.setMute(true);
      muted = true;
    } catch (e) {
      errors.push(`mute A1: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`);
    }
  }
  return { placed, total: stems.length, muted, errors };
}

/**
 * XẾP CỐT TRUYỆN bằng REINSERT (né bug Adobe DVAPR-4264156: createMoveAction làm clip
 * VÔ HÌNH khi dời qua clip cùng-source). Thay vì DỜI clip, ĐẶT LẠI từ projectItem nguồn
 * theo thứ tự mới qua createOverwriteItemAction (như lúc thả ban đầu → HIỆN ĐÚNG, và đặt
 * video item ở (vTrack0,aTrack0) → V+A LINKED, hết desync).
 *
 * `newOrder` = hoán vị: newOrder[k] = chỉ số GỐC (theo start) của clip ở vị trí ĐẦU RA k.
 * Đọc V1 trackItems (projectItem + in/out + dur) RỒI overwrite-đặt lần lượt từ cursor 0.
 * Overwrite ĐÈ nội dung cũ → dựng lại track theo thứ tự mới. Giữ in/out (best-effort
 * setInPoint/setOutPoint trên projectItem; clip chưa cắt thì full = đúng sẵn).
 */
export async function reorderReinsert(
  newOrder: number[]
): Promise<{ placed: number; total: number; errors: string[]; log: string[] }> {
  const log: string[] = [];
  if (!ppro) return { placed: 0, total: 0, errors: ['not in UXP'], log };
  const pp = ppro as any;
  const errors: string[] = [];
  const fp = async (): Promise<any> => await pp.Project.getActiveProject();
  const proj = await fp();
  const seq = await proj.getActiveSequence();
  if (!seq) return { placed: 0, total: 0, errors: ['không có sequence'], log };
  // 1) Đọc V1 trackItems → TÊN (để khớp master clip trong bin) + in/out + start.
  //    getProjectItem() trả ref trong-sequence KHÔNG đặt lại được ("Invalid parameter");
  //    phải overwrite từ MASTER CLIP trong project root (giống placeAudioStems đã chạy).
  const v1 = await seq.getVideoTrack(0);
  const itemsRaw = await v1.getTrackItems(1, false);
  const orig: { name: string; start: number; inSec: number; outSec: number }[] = [];
  for (const it of Array.isArray(itemsRaw) ? itemsRaw : []) {
    try {
      const pi = await it.getProjectItem();
      const nm = (pi?.name as string) ?? (await it.getName?.()) ?? '';
      const st = await it.getStartTime();
      const inP = await it.getInPoint();
      const outP = await it.getOutPoint();
      orig.push({ name: nm, start: st?.seconds ?? 0, inSec: inP?.seconds ?? 0, outSec: outP?.seconds ?? 0 });
    } catch (e) {
      errors.push(`đọc clip: ${(e instanceof Error ? e.message : String(e)).slice(0, 50)}`);
    }
  }
  orig.sort((a, b) => a.start - b.start);
  // gom MASTER CLIP trong project (đệ quy bin con) để khớp theo tên.
  const allRoot: any[] = [];
  const collect = async (item: any): Promise<void> => {
    const kids = await item.getItems?.().catch?.(() => null);
    if (Array.isArray(kids)) {
      for (const k of kids) {
        allRoot.push(k);
        await collect(k);
      }
    }
  };
  await collect(await proj.getRootItem());
  const findMaster = (nm: string): any => {
    const base = (nm || '').replace(/\.[^.]+$/, '');
    return (
      allRoot.find((x) => (x?.name ?? '') === nm) ||
      allRoot.find((x) => typeof x?.name === 'string' && x.name.includes(base) && base.length > 0) ||
      null
    );
  };
  log.push(`đọc ${orig.length} clip V1, bin có ${allRoot.length} item (newOrder ${newOrder.length})`);
  if (!orig.length) return { placed: 0, total: newOrder.length, errors: ['V1 trống'], log };
  // 2) Đặt lại theo thứ tự mới — overwrite từ MASTER CLIP (V+A linked) tại cursor.
  let cursor = 0;
  let placed = 0;
  const placeOne = (master: any, atSec: number): string | null => {
    const variants: [string, number, number][] = [
      ['v_a', 0, 0],
      ['v_neg', 0, -1],
    ];
    let lastErr = '';
    for (const [name, vi, ai] of variants) {
      try {
        const t = pp.TickTime.createWithSeconds(atSec);
        proj.lockedAccess(() => {
          const ed = pp.SequenceEditor.getEditor(seq);
          const act = ed.createOverwriteItemAction(master, t, vi, ai);
          proj.executeTransaction((c: any) => c.addAction(act), 'reinsert ' + name);
        });
        return name;
      } catch (e) {
        lastErr = (e instanceof Error ? e.message : String(e)).slice(0, 50);
      }
    }
    errors.push(`đặt @${atSec.toFixed(0)}s: ${lastErr}`);
    return null;
  };
  let usedVariant = '';
  for (const idx of newOrder) {
    const o = orig[idx];
    if (!o) {
      errors.push(`idx ${idx} ngoài phạm vi`);
      continue;
    }
    const master = findMaster(o.name);
    if (!master) {
      errors.push(`không thấy master "${o.name}" trong bin`);
      continue;
    }
    const v = placeOne(master, cursor);
    if (v) {
      placed++;
      usedVariant = v;
      cursor += Math.max(0.04, o.outSec - o.inSec);
    }
  }
  log.push(`đặt ${placed}/${newOrder.length} clip (overwrite '${usedVariant}', cursor cuối ${cursor.toFixed(0)}s)`);
  return { placed, total: newOrder.length, errors, log };
}

/**
 * TỈA PHẦN THỪA bằng REINSERT (né bug Adobe createMoveAction): CLEAR V1+A1 (createRemoveItemsAction)
 * rồi ĐẶT LẠI từng clip từ master + TỈA in/out tại chỗ (createSetInPoint/OutPoint — giữ start).
 * `plan` = THỨ TỰ HIỆN TẠI (không đảo), mỗi mục {name, inSec, outSec} = đoạn GIỮ LẠI (giây nguồn).
 */
export async function trimReinsert(
  plan: { name: string; inSec: number; outSec: number }[]
): Promise<{ placed: number; total: number; errors: string[]; log: string[] }> {
  const log: string[] = [];
  if (!ppro) return { placed: 0, total: 0, errors: ['not in UXP'], log };
  const pp = ppro as any;
  const errors: string[] = [];
  const proj = await pp.Project.getActiveProject();
  const seq = await proj.getActiveSequence();
  if (!seq) return { placed: 0, total: 0, errors: ['không có sequence'], log };
  // master clips trong bin (đệ quy) để overwrite.
  const allRoot: any[] = [];
  const collect = async (item: any): Promise<void> => {
    const kids = await item.getItems?.().catch?.(() => null);
    if (Array.isArray(kids)) for (const k of kids) { allRoot.push(k); await collect(k); }
  };
  await collect(await proj.getRootItem());
  const findMaster = (nm: string): any => {
    const base = (nm || '').replace(/\.[^.]+$/, '');
    return allRoot.find((x) => (x?.name ?? '') === nm) ||
      allRoot.find((x) => typeof x?.name === 'string' && base.length > 0 && x.name.includes(base)) || null;
  };
  // 1) CLEAR V1+A1 — ĐỌC item NGOÀI lock (getTrackItems TRONG lock trả 0 trước transaction đầu —
  //    bug UXP đã quan sát; listClips/SED đọc NGOÀI lock chạy tốt). Chỉ remove-transaction trong lock.
  const TIS = pp.TrackItemSelection;
  const mVideo = pp.Constants?.MediaType?.VIDEO ?? 1;
  const mAudio = pp.Constants?.MediaType?.AUDIO ?? 2;
  try {
    const vt0 = await seq.getVideoTrack(0);
    const vits = (((await vt0.getTrackItems(1, false)) as any[]) || []).filter((x: any) => x);
    const at0 = await seq.getAudioTrack(0);
    let aits: any[] = [];
    try { aits = (((await at0.getTrackItems(1, false)) as any[]) || []).filter((x: any) => x); } catch { /* */ }
    if (!aits.length) { try { aits = (((await at0.getTrackItems(2, false)) as any[]) || []).filter((x: any) => x); } catch { /* */ } }
    log.push(`CLEAR đọc(ngoài lock): V ${vits.length} A ${aits.length}`);
    const buildRemove = (ed: any, items: any[], mt: number, rip: boolean): any => {
      let act: any = null;
      let err = '';
      if (TIS?.createEmptySelection) {
        TIS.createEmptySelection((sel: any) => {
          try {
            for (const it of items) sel.addItem(it, true);
            act = ed.createRemoveItemsAction(sel, rip, mt);
          } catch (e) {
            err = (e instanceof Error ? e.message : String(e)).slice(0, 50);
          }
        });
      } else {
        err = 'no createEmptySelection';
      }
      if (!act) log.push(`buildRemove FAIL mt=${mt}: ${err || 'act null'}`);
      return act;
    };
    await proj.lockedAccess(async () => {
      const ed = pp.SequenceEditor.getEditor(seq);
      if (vits.length) {
        const a = buildRemove(ed, vits, mVideo, true); // ripple=true (như verified removeLast)
        if (a) await proj.executeTransaction((c: any) => c.addAction(a), 'clear V1');
      }
      if (aits.length) {
        const a = buildRemove(ed, aits, mAudio, true);
        if (a) await proj.executeTransaction((c: any) => c.addAction(a), 'clear A1');
      }
    });
    // đọc lại NGOÀI lock để xác nhận đã gỡ.
    const vAfter = (((await (await seq.getVideoTrack(0)).getTrackItems(1, false)) as any[]) || []).filter((x: any) => x).length;
    log.push(`CLEAR sau: V còn ${vAfter}`);
  } catch (e) {
    errors.push(`clear: ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`);
  }
  // 2) ĐẶT + TỈA: mỗi clip 1 lockedAccess(async) — acquire seq/track FRESH trong lock (object-
  //    lifetime). Place (overwrite từ master) → tìm clip vừa đặt tại cursor → setInPoint/OutPoint
  //    (giữ start). Track đã trống nên tìm-tại-cursor chắc chắn đúng.
  let cursor = 0;
  let placed = 0;
  let trimErr = 0;
  for (const o of plan) {
    const m = findMaster(o.name);
    if (!m) { errors.push(`không thấy master "${o.name}"`); continue; }
    const atSec = cursor;
    try {
      await proj.lockedAccess(async () => {
        const seqL = await proj.getActiveSequence();
        const ed = pp.SequenceEditor.getEditor(seqL);
        await proj.executeTransaction(
          (c: any) => c.addAction(ed.createOverwriteItemAction(m, pp.TickTime.createWithSeconds(atSec), 0, 0)),
          'place trim'
        );
        // tìm clip V vừa đặt tại atSec + tỉa in/out (linked → audio theo).
        const vt = await seqL.getVideoTrack(0);
        const its = (await vt.getTrackItems(1, false)) || [];
        let best: any = null;
        let bd = 0.4;
        for (const it of its) {
          const st = await it.getStartTime();
          const d = Math.abs((st?.seconds ?? -999) - atSec);
          if (d < bd) { bd = d; best = it; }
        }
        if (best && typeof best.createSetInPointAction === 'function') {
          try {
            await proj.executeTransaction((c: any) => {
              c.addAction(best.createSetInPointAction(pp.TickTime.createWithSeconds(o.inSec)));
              c.addAction(best.createSetOutPointAction(pp.TickTime.createWithSeconds(o.outSec)));
            }, 'trim placed');
          } catch {
            trimErr++;
          }
        }
      });
      placed++;
      cursor += Math.max(0.04, o.outSec - o.inSec);
    } catch (e) {
      errors.push(`đặt "${o.name}": ${(e instanceof Error ? e.message : String(e)).slice(0, 50)}`);
    }
  }
  log.push(`đặt+tỉa ${placed}/${plan.length} clip (trimErr ${trimErr}), cursor cuối ${cursor.toFixed(0)}s`);
  return { placed, total: plan.length, errors, log };
}

/**
 * CHỐNG TRÙNG — ZOOM-IN per-clip: append Transform (AE.ADBE Geometry2 — gate xác
 * nhận tạo được) → set "Scale" = 100+varied (zoom vào, cắt mép nhẹ, KHÔNG viền đen).
 * Mỗi clip một mức zoom khác → fingerprint khung khác nhau. Windowed (startIndex/
 * endIndex) chống crash tích lũy. Set value qua createKeyframe+createSetValueAction
 * (cơ chế đã proven feature màu). Trả {applied, total, lastIndex, errors}.
 */
export async function applyZoomJitter(opts?: {
  startIndex?: number;
  endIndex?: number;
  zoom?: boolean;
  zoomPct?: number;
  flip?: boolean;
  flipRatio?: number;
  delayMs?: number;
}): Promise<{
  applied: number;
  total: number;
  zoomed: number;
  flipped: number;
  lastIndex: number;
  errors: string[];
}> {
  if (!ppro)
    return { applied: 0, total: 0, zoomed: 0, flipped: 0, lastIndex: -1, errors: ['not in UXP'] };
  const pp = ppro as any;
  const VFF = pp.VideoFilterFactory;
  const startIndex = Math.max(0, opts?.startIndex ?? 0);
  const doZoom = opts?.zoom !== false;
  const zoomPct = Math.max(1, Math.min(12, opts?.zoomPct ?? 5));
  const doFlip = opts?.flip === true;
  const flipEvery = Math.max(1, Math.round(100 / Math.max(1, Math.min(100, opts?.flipRatio ?? 50))));
  const delayMs = Math.max(0, opts?.delayMs ?? 30);
  const errors: string[] = [];
  let applied = 0;
  let zoomed = 0;
  let flipped = 0;
  let lastIndex = startIndex - 1;
  const freshTrack = async (): Promise<any[]> => {
    const seq = await (await pp.Project.getActiveProject()).getActiveSequence();
    const t = await seq.getVideoTrack(0);
    const its = await t.getTrackItems(1, false);
    return Array.isArray(its) ? its : [];
  };
  // ZOOM dùng MOTION NỘI TẠI (luôn có sẵn trên mọi clip). Param "Scale" tìm được
  // qua p.displayName (Geometry2 append-thêm KHÔNG lộ displayName → không set được).
  const findMotion = async (item: any): Promise<any> => {
    const chain = await item.getComponentChain();
    const n = await chain.getComponentCount();
    for (let i = 0; i < n; i++) {
      const c = await chain.getComponentAtIndex(i);
      const mn = ((await c.getMatchName?.()) ?? '').toLowerCase();
      if (mn.includes('motion')) return c;
    }
    return null;
  };
  const scaleParam = async (comp: any): Promise<any> => {
    const pc = await comp.getParamCount();
    for (let i = 0; i < pc; i++) {
      const p = await comp.getParam(i);
      const dn = ((await p.getDisplayName?.()) ?? p.displayName ?? '').toLowerCase();
      if (dn === 'scale' && p.createSetValueAction && p.createKeyframe) return p;
    }
    return null;
  };
  // FLIP: thử effect "Horizontal Flip" (no-param, sạch nhất). Trả true nếu append được.
  const FLIP_MN = ['AE.ADBE HORIZONTAL FLIP', 'AE.ADBE Flipo', 'AE.ADBE Flip'];
  const hasFlip = async (item: any): Promise<boolean> => {
    const chain = await item.getComponentChain();
    const n = await chain.getComponentCount();
    for (let i = 0; i < n; i++) {
      const mn = ((await (await chain.getComponentAtIndex(i)).getMatchName?.()) ?? '').toLowerCase();
      if (mn.includes('flip')) return true;
    }
    return false;
  };
  const addFlip = async (item: any, proj: any): Promise<boolean> => {
    if (await hasFlip(item)) return true;
    for (const mn of FLIP_MN) {
      try {
        const comp = await VFF.createComponent(mn);
        if (!comp) continue;
        const chain = await item.getComponentChain();
        await proj.executeTransaction(
          (cc: any) => cc.addAction(chain.createAppendComponentAction(comp)),
          'antidup flip'
        );
        return true;
      } catch {
        /* thử matchname kế */
      }
    }
    return false;
  };
  const total = (await freshTrack()).length;
  const n = Math.min(total, opts?.endIndex ?? Number.MAX_SAFE_INTEGER);
  for (let i = startIndex; i < n; i++) {
    try {
      let touched = false;
      if (doZoom) {
        const proj = await pp.Project.getActiveProject();
        const it = (await freshTrack())[i];
        if (it) {
          const comp = await findMotion(it);
          const sp = comp ? await scaleParam(comp) : null;
          if (sp) {
            const scale = 100 + 1 + ((i * 7) % (zoomPct * 10)) / 10; // 101..100+zoomPct, varied
            const kf = await sp.createKeyframe(scale);
            await proj.executeTransaction(
              (c: any) => c.addAction(sp.createSetValueAction(kf)),
              'antidup zoom ' + i
            );
            zoomed++;
            touched = true;
          } else errors.push(`#${i}: no scale param`);
        }
      }
      if (doFlip && i % flipEvery === 0) {
        const proj = await pp.Project.getActiveProject();
        const it = (await freshTrack())[i];
        if (it) {
          if (await addFlip(it, proj)) {
            flipped++;
            touched = true;
          } else if (!errors.some((e) => e.includes('flip-unavailable'))) {
            errors.push(`#${i}: flip-unavailable (matchname?)`);
          }
        }
      }
      if (touched) {
        applied++;
        lastIndex = i;
      }
    } catch (e) {
      errors.push(`#${i}: ${(e instanceof Error ? e.message : String(e)).slice(0, 70)}`);
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return { applied, total, zoomed, flipped, lastIndex, errors };
}

function insertProjectItemAtSync(
  pp: Record<string, any>,
  proj: any,
  seq: any,
  pItem: any,
  timeTick: any
): unknown {
  let ok: unknown;
  proj.lockedAccess(() => {
    const ed = pp.SequenceEditor.getEditor(seq);
    const act = ed.createInsertProjectItemAction(pItem, timeTick, 0, 0, false);
    ok = proj.executeTransaction((c: any) => c.addAction(act), 'assemble insert');
  });
  return ok;
}

/**
 * Phase 1b — SPIKE PIPELINE: import 1 file → tìm ProjectItem → insert vào cuối V0 →
 * read-back. Dùng media-path của clip ĐÃ-CÓ (test idempotent + né cần file ngoài).
 * Báo: importFiles trả gì, root trước/sau, tìm được item không, V0 trước/sau.
 * `_debug.importInsertProbe`. (Để lại 1 clip thừa → dọn bằng undo sau.)
 */
export async function importInsertProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as Record<string, any>;
  const out: Record<string, unknown> = {};
  const freshProj = async (): Promise<any> => pp.Project?.getActiveProject?.();
  const countV0 = async (): Promise<number> => {
    try {
      const seq = await (await freshProj())?.getActiveSequence?.();
      const t = await seq?.getVideoTrack?.(0);
      const items = await t?.getTrackItems?.(1, true);
      return Array.isArray(items) ? items.length : -1;
    } catch {
      return -1;
    }
  };
  const rootCount = async (): Promise<number> => {
    try {
      const root = await (await freshProj())?.getRootItem?.();
      const items = await root?.getItems?.();
      return Array.isArray(items) ? items.length : -1;
    } catch {
      return -1;
    }
  };
  try {
    // 1) media-path từ clip có sẵn (qua ClipProjectItem.cast).
    const proj0 = await freshProj();
    const seq0 = await proj0.getActiveSequence();
    if (!seq0) return { error: 'no active sequence' };
    const t0 = await seq0.getVideoTrack(0);
    const items0 = await t0.getTrackItems(1, true);
    if (!items0?.length) return { error: 'V0 trống' };
    const sampleRaw = await items0[0].getProjectItem();
    const ClipPI = pp.ClipProjectItem as { cast?: (i: unknown) => any } | undefined;
    const sampleClip = ClipPI?.cast?.(sampleRaw);
    // getMediaFilePath() trả Promise trên PPro26 → PHẢI await.
    const mediaPath = await sampleClip?.getMediaFilePath?.();
    out.mediaPath = mediaPath ? String(mediaPath) : null;
    if (!mediaPath) return { ...out, error: 'không lấy được media path từ clip mẫu' };

    // 2) importFiles([path]) — đo arity + return shape + root trước/sau.
    const rootBefore = await rootCount();
    const projI = await freshProj();
    out.importArity = projI.importFiles?.length ?? null;
    let ret: unknown;
    try {
      ret = await projI.importFiles([mediaPath]);
    } catch (e) {
      // thử chữ ký 3-tham-số (paths, suppressUI, asNumberedStills)
      try {
        ret = await (await freshProj()).importFiles([mediaPath], true, false);
        out.importSig = '3-arg';
      } catch (e2) {
        out.importErr = (e2 instanceof Error ? e2.message : String(e2)).slice(0, 80);
        out.importErr1 = (e instanceof Error ? e.message : String(e)).slice(0, 80);
        return out;
      }
    }
    out.retType =
      ret === undefined ? 'undefined' : Array.isArray(ret) ? `array[${ret.length}]` : typeof ret;
    out.rootBefore = rootBefore;
    out.rootAfter = await rootCount();

    // 3) tìm ProjectItem để chèn: ưu tiên return array; fallback search root theo path.
    let pItem: any = null;
    let foundVia = 'none';
    if (Array.isArray(ret) && ret[0]) {
      pItem = ret[0];
      foundVia = 'importReturn';
    } else {
      const root = await (await freshProj()).getRootItem();
      const rootItems = await root.getItems();
      for (const it of rootItems) {
        try {
          const c = ClipPI?.cast?.(it);
          const p = await c?.getMediaFilePath?.();
          if (p && String(p) === String(mediaPath)) {
            pItem = it;
            foundVia = 'rootSearch';
            break;
          }
        } catch {
          /* bỏ qua item không phải clip */
        }
      }
    }
    out.foundVia = foundVia;
    out.foundItemName = pItem ? (pItem.name ?? (await pItem.getName?.())) : null;
    if (!pItem) return { ...out, error: 'không tìm được ProjectItem sau import' };

    // 4) insert FRESH vào cuối V0 + read-back.
    const v0Before = await countV0();
    out.v0Before = v0Before;
    const projX = await freshProj();
    const seqX = await projX.getActiveSequence();
    // refetch ProjectItem FRESH (cùng path) ngay trước insert nếu lấy qua search/return cũ.
    let pItemFresh = pItem;
    try {
      const rootX = await projX.getRootItem();
      const rx = await rootX.getItems();
      for (const it of rx) {
        const c = ClipPI?.cast?.(it);
        const p = await c?.getMediaFilePath?.();
        if (p && String(p) === String(mediaPath)) {
          pItemFresh = it;
          break;
        }
      }
    } catch {
      /* dùng pItem cũ */
    }
    const endTick = await seqX.getEndTime(); // getEndTime trả Promise → await TRƯỚC lock
    try {
      out.insertOk = insertProjectItemAtSync(pp, projX, seqX, pItemFresh, endTick);
    } catch (e) {
      out.insertErr = (e instanceof Error ? e.message : String(e)).slice(0, 100);
    }
    out.v0After = await countV0();
    out.inserted = (out.v0After as number) === v0Before + 1;
  } catch (e) {
    out.error = (e instanceof Error ? e.message : String(e)).slice(0, 160);
  }
  return out;
}

// Chuẩn hoá path để so khớp: backslash→slash (split/join — an toàn với bundler,
// regex /\\/g từng bị mangle thành xoá ký tự), gộp slash đôi, bỏ slash cuối, lowercase.
const _normPath = (s: string): string =>
  String(s).split('\\').join('/').replace(/\/+/g, '/').replace(/\/$/, '').toLowerCase();

/**
 * Resolve các media-path YÊU CẦU → Map normPath→ProjectItem RAW. Quét project (root +
 * bin ≤3 cấp) nhưng **DỪNG SỚM** khi đã tìm đủ tất cả `wanted` (tránh quét hết bin
 * phình → trước đây TREO). FolderItem.cast nhận diện bin (clip không bị coi là folder).
 * getMediaFilePath trả Promise → await. Cap số item quét chặn project bất thường.
 */
async function resolveItemsByPath(
  pp: Record<string, any>,
  proj: any,
  wanted: string[]
): Promise<Map<string, any>> {
  const ClipPI = pp.ClipProjectItem as { cast?: (i: unknown) => any } | undefined;
  const FolderI = pp.FolderItem as { cast?: (i: unknown) => any } | undefined;
  const want = new Set(wanted.map(_normPath));
  const map = new Map<string, any>();
  let scanned = 0;
  const CAP = 2000;
  const root = await proj.getRootItem();
  // GỐC RỄ: bin (vd "NERF") là raw ProjectItem KHÔNG có getItems — phải
  // FolderItem.cast(it) rồi mới .getItems(). Recurse vào CAST, không phải raw.
  // Bounded depth≤3 + cap → an toàn (clip không cast được folder nên không bùng nổ).
  const walk = async (folder: any, depth: number): Promise<void> => {
    if (depth > 3 || scanned > CAP || want.size === 0) return;
    const items = (await folder.getItems?.()) ?? [];
    for (const it of items) {
      if (want.size === 0 || scanned++ > CAP) return;
      try {
        const clip = ClipPI?.cast?.(it);
        if (clip) {
          const p = await clip.getMediaFilePath?.();
          const np = p ? _normPath(p) : '';
          if (np && want.has(np)) {
            map.set(np, it);
            want.delete(np); // tìm thấy → bỏ khỏi danh sách cần (để dừng sớm)
          }
          continue;
        }
        // không phải clip → thử cast BIN rồi recurse vào cast (raw bin thiếu getItems).
        const subFolder = FolderI?.cast?.(it) ?? (typeof it.getItems === 'function' ? it : null);
        if (subFolder) await walk(subFolder, depth + 1);
      } catch {
        /* bỏ qua item không đọc được */
      }
    }
  };
  await walk(root, 0);
  return map;
}

/**
 * PRODUCTION — Dựng clip THẲNG vào timeline: với mỗi path, dedup (tái dùng ProjectItem
 * nếu đã có trong project; chỉ `importFiles` khi chưa có → tránh nhân bản bin) → insert
 * nối tiếp vào CUỐI V0 của active sequence (chữ ký đã xác minh LIVE). Read-back số clip.
 * Pipeline đã verify end-to-end (`_debug.importInsertProbe`: 24→25).
 *
 * AN TOÀN: KHÔNG tự-revert qua API (per-clip remove bị chặn PPro26). Caller nên chụp
 * checkpoint TRƯỚC; khôi phục = Premiere undo. Trả per-clip + tổng số trước/sau.
 */
export async function insertClipsByPath(
  paths: string[],
  opts?: { dryResolve?: boolean }
): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const pp = ppro as Record<string, any>;
  const freshProj = async (): Promise<any> => pp.Project?.getActiveProject?.();
  const countV0 = async (): Promise<number> => {
    try {
      const seq = await (await freshProj())?.getActiveSequence?.();
      const t = await seq?.getVideoTrack?.(0);
      const items = await t?.getTrackItems?.(1, true);
      return Array.isArray(items) ? items.length : -1;
    } catch {
      return -1;
    }
  };
  const out: Record<string, unknown> = { requested: paths?.length ?? 0 };
  const clips: Record<string, unknown>[] = [];
  out.clips = clips;
  try {
    if (!Array.isArray(paths) || !paths.length) return { ...out, error: 'paths rỗng' };
    const seq0 = await (await freshProj())?.getActiveSequence?.();
    if (!seq0) return { ...out, error: 'no active sequence' };
    const before = await countV0();
    out.before = before;

    // dedup: resolve path ĐÃ-CÓ (dừng sớm); import path CÒN THIẾU rồi resolve lại.
    const uniq = [...new Set(paths.map((p) => p))];
    const map = await resolveItemsByPath(pp, await freshProj(), uniq);
    const missing = uniq.filter((p) => !map.has(_normPath(p)));
    if (opts?.dryResolve) {
      // chẩn đoán cấu trúc root: item nào, cast-clip?, getItems?, path?
      const ClipPI = pp.ClipProjectItem as { cast?: (i: unknown) => any } | undefined;
      const rootInfo: Record<string, unknown>[] = [];
      try {
        const root = await (await freshProj()).getRootItem();
        const items = (await root.getItems?.()) ?? [];
        rootInfo.push({ rootItemCount: items.length });
        for (const it of items.slice(0, 8)) {
          const clip = ClipPI?.cast?.(it);
          rootInfo.push({
            name: it.name ?? (await it.getName?.()),
            isClip: !!clip,
            hasGetItems: typeof it.getItems === 'function',
            path: clip ? _normPath(String((await clip.getMediaFilePath?.()) ?? '')) : null,
          });
        }
      } catch (e) {
        rootInfo.push({ scanErr: (e instanceof Error ? e.message : String(e)).slice(0, 60) });
      }
      return {
        ...out,
        dryResolve: true,
        mapSize: map.size,
        mapKeys: [...map.keys()].slice(0, 5),
        missing,
        wantNorm: uniq.map(_normPath),
        rootInfo,
      };
    }
    out.importedCount = 0;
    if (missing.length) {
      // GỐC RỄ (user chỉ ra): importFiles MẶC ĐỊNH hiện HỘP THOẠI Import của Premiere
      // → chặn/treo. PHẢI truyền suppressUI=TRUE. Chữ ký (Adobe docs):
      //   importFiles(filePaths, suppressUI, targetBin, asNumberedStills): boolean
      for (const p of missing) {
        try {
          const projImp = await freshProj();
          const rootBin = await projImp.getRootItem();
          await projImp.importFiles([p], true, rootBin, false);
          out.importedCount = (out.importedCount as number) + 1;
        } catch {
          /* path lỗi → ghi nhận khi insert */
        }
      }
      const map2 = await resolveItemsByPath(pp, await freshProj(), missing);
      for (const [k, v] of map2) map.set(k, v);
    }

    let okCount = 0;
    for (const path of paths) {
      const rec: Record<string, unknown> = { path };
      clips.push(rec);
      try {
        const pItem = map.get(_normPath(path));
        if (!pItem) {
          rec.error = 'không tìm/import được ProjectItem';
          continue;
        }
        rec.itemName = pItem.name ?? (await pItem.getName?.());
        // insert FRESH vào cuối V0 (seq/endTick fresh; pItem từ map ổn định).
        const cBefore = await countV0();
        const projX = await freshProj();
        const seqX = await projX.getActiveSequence();
        const endTick = await seqX.getEndTime(); // Promise → await TRƯỚC lock
        insertProjectItemAtSync(pp, projX, seqX, pItem, endTick);
        const cAfter = await countV0();
        rec.inserted = cAfter === cBefore + 1;
        if (cAfter === cBefore + 1) okCount++;
      } catch (e) {
        rec.error = (e instanceof Error ? e.message : String(e)).slice(0, 100);
      }
    }
    out.after = await countV0();
    out.insertedCount = okCount;
    out.allInserted = okCount === paths.length;
  } catch (e) {
    out.error = (e instanceof Error ? e.message : String(e)).slice(0, 160);
  }
  return out;
}

/**
 * SPIKES S1/S5/S4 — kiểm 3 ẩn số chốt phạm vi MVP recut:
 *  S1: `color`/Lumetri Exposure SET value có PERSIST không (đọc lại)?
 *  S5: Transform `Scale` SET value persist không → quyết flip/crop làm được trong Premiere?
 *  S4: API chèn audio clip vào track theo thời gian (cho import stem ngược).
 * Tự KHÔI PHỤC giá trị + DỌN component đã append. Gọi qua `_debug.spikeProbe`.
 */
export async function spikeProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const out: Record<string, unknown> = {};
  const pp = ppro as Record<string, any>;
  const Proj = pp.Project;
  const VFF = pp.VideoFilterFactory;
  const num = (v: any): number =>
    v && typeof v === 'object' && 'value' in v ? Number(v.value) : Number(v);

  const freshItem = async (): Promise<{ proj: any; item: any }> => {
    const proj = await Proj.getActiveProject();
    const seq = await proj.getActiveSequence();
    const track = await seq.getVideoTrack(0);
    const items = await track.getTrackItems(1, false);
    return { proj, item: items[0] };
  };
  const chainComps = async (item: any): Promise<{ chain: any; comps: any[] }> => {
    const chain = await item.getComponentChain();
    const n = await chain.getComponentCount();
    const comps: any[] = [];
    for (let i = 0; i < n; i++) {
      const c = await chain.getComponentAtIndex(i);
      comps.push({ c, mn: await c.getMatchName(), dn: await c.getDisplayName() });
    }
    return { chain, comps };
  };
  const paramByName = async (comp: any, re: RegExp): Promise<any> => {
    const pc = await comp.getParamCount();
    for (let i = 0; i < pc; i++) {
      const p = await comp.getParam(i);
      const dn = (await p.getDisplayName?.()) ?? p.displayName ?? '';
      if (re.test(dn)) return { p, dn };
    }
    return null;
  };
  const find = (comps: any[], re: RegExp): any =>
    comps.find((c) => re.test(c.mn ?? '') || re.test(c.dn ?? ''));

  // ===== S1: Lumetri Exposure persist =====
  try {
    let { proj, item } = await freshItem();
    let { chain, comps } = await chainComps(item);
    let lum = find(comps, /lumetri/i);
    let appended = false;
    if (!lum) {
      const comp = await VFF.createComponent('AE.ADBE Lumetri');
      await proj.executeTransaction(
        (c: any) => c.addAction(chain.createAppendComponentAction(comp)),
        'spike S1 add lumetri'
      );
      appended = true;
      ({ proj, item } = await freshItem());
      ({ chain, comps } = await chainComps(item));
      lum = find(comps, /lumetri/i);
    }
    out.S1_lumetriFound = !!lum;
    if (lum) {
      const ex = await paramByName(lum.c, /exposure/i);
      out.S1_exposureParam = ex?.dn ?? '(none)';
      if (ex) {
        const before = num(await ex.p.getStartValue());
        out.S1_before = before;
        const kf = await ex.p.createKeyframe(0.85);
        await proj.executeTransaction(
          (c: any) => c.addAction(ex.p.createSetValueAction(kf)),
          'spike S1 set exposure'
        );
        const f2 = await freshItem();
        const cc2 = await chainComps(f2.item);
        const lum2 = find(cc2.comps, /lumetri/i);
        const ex2 = lum2 && (await paramByName(lum2.c, /exposure/i));
        out.S1_after = ex2 ? num(await ex2.p.getStartValue()) : 'n/a';
        out.S1_persist = out.S1_after === 0.85;
        // khôi phục giá trị gốc
        if (ex2) {
          const kf0 = await ex2.p.createKeyframe(before);
          await f2.proj.executeTransaction(
            (c: any) => c.addAction(ex2.p.createSetValueAction(kf0)),
            'spike S1 restore'
          );
        }
      }
    }
    if (appended) {
      const f3 = await freshItem();
      const cc3 = await chainComps(f3.item);
      const lum3 = find(cc3.comps, /lumetri/i);
      if (lum3)
        await f3.proj.executeTransaction(
          (c: any) => c.addAction(cc3.chain.createRemoveComponentAction(lum3.c)),
          'spike S1 rm lumetri'
        );
      out.S1_cleaned = true;
    }
  } catch (e) {
    out.S1_err = (e instanceof Error ? e.message : String(e)).slice(0, 180);
  }

  // ===== S5: Transform Scale persist (flip/crop) =====
  try {
    const { proj, item } = await freshItem();
    const { chain } = await chainComps(item);
    const comp = await VFF.createComponent('AE.ADBE Transform');
    out.S5_transformCreated = !!comp;
    await proj.executeTransaction(
      (c: any) => c.addAction(chain.createAppendComponentAction(comp)),
      'spike S5 add transform'
    );
    const f = await freshItem();
    const cc = await chainComps(f.item);
    const tr = find(cc.comps, /transform/i);
    out.S5_transformFound = !!tr;
    if (tr) {
      const pcount = await tr.c.getParamCount();
      const names: string[] = [];
      for (let i = 0; i < Math.min(pcount, 30); i++) {
        const p = await tr.c.getParam(i);
        names.push((await p.getDisplayName?.()) ?? p.displayName ?? `#${i}`);
      }
      out.S5_transformParams = names;
      const sc = (await paramByName(tr.c, /scale width/i)) ?? (await paramByName(tr.c, /scale/i));
      out.S5_scaleParam = sc?.dn ?? '(none)';
      if (sc) {
        out.S5_before = num(await sc.p.getStartValue());
        const kf = await sc.p.createKeyframe(-100);
        await f.proj.executeTransaction(
          (c: any) => c.addAction(sc.p.createSetValueAction(kf)),
          'spike S5 set scale -100'
        );
        const f2 = await freshItem();
        const cc2 = await chainComps(f2.item);
        const tr2 = find(cc2.comps, /transform/i);
        const sc2 =
          tr2 &&
          ((await paramByName(tr2.c, /scale width/i)) ?? (await paramByName(tr2.c, /scale/i)));
        out.S5_after = sc2 ? num(await sc2.p.getStartValue()) : 'n/a';
        out.S5_persist = out.S5_after === -100;
      }
    }
    const f4 = await freshItem();
    const cc4 = await chainComps(f4.item);
    const tr4 = find(cc4.comps, /transform/i);
    if (tr4)
      await f4.proj.executeTransaction(
        (c: any) => c.addAction(cc4.chain.createRemoveComponentAction(tr4.c)),
        'spike S5 rm transform'
      );
    out.S5_cleaned = true;
  } catch (e) {
    out.S5_err = (e instanceof Error ? e.message : String(e)).slice(0, 180);
  }

  // ===== S4: API chèn audio clip (dump khả năng) =====
  try {
    const proj = await Proj.getActiveProject();
    const seq = await proj.getActiveSequence();
    const atrack = await seq.getAudioTrack(0);
    out.S4_audioTrackInsertApi = listMembers(atrack).filter((m) =>
      /insert|overwrite|append|add|clip|item|action/i.test(m)
    );
    const root = await proj.getRootItem();
    const items = await root.getItems();
    const aClip = items.find((it: any) => /\.(wav|mp3|m4a|aac)$/i.test(it?.name ?? ''));
    out.S4_audioAssetInProject = aClip?.name ?? '(none)';
    out.S4_sequenceEditorApi = listMembers(pp.SequenceEditor).filter((m) =>
      /insert|overwrite|append|clip|action/i.test(m)
    );
  } catch (e) {
    out.S4_err = (e instanceof Error ? e.message : String(e)).slice(0, 180);
  }

  return out;
}

/**
 * PROBE khả thi "Auto" của Premiere (Semantic Auto Tone / Auto WB) qua UXP.
 * Trên clip[0] V1: tìm/ tạo Lumetri → dump (a) action-factory cấp COMPONENT,
 * (b) mọi param + action-factory của các param nghi là 'auto/semantic/tone/balance',
 * (c) snapshot slider Basic (exposure/contrast/shadows/highlights) TRƯỚC → thử vài
 * cách kích hoạt (button-press / execute / set semanticautotone=1) → snapshot SAU.
 * Nếu slider ĐỔI sau khi fire ⇒ UXP gọi được Auto. Tự KHÔI PHỤC + dọn. `_debug.autoToneProbe`.
 */
export async function autoToneProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const out: Record<string, any> = {};
  const pp = ppro as Record<string, any>;
  const Proj = pp.Project;
  const VFF = pp.VideoFilterFactory;
  const num = (v: any): number =>
    v && typeof v === 'object' && 'value' in v ? Number(v.value) : Number(v);
  const freshItem = async (): Promise<{ proj: any; item: any }> => {
    const proj = await Proj.getActiveProject();
    const seq = await proj.getActiveSequence();
    const track = await seq.getVideoTrack(0);
    const items = await track.getTrackItems(1, false);
    return { proj, item: items[0] };
  };
  const lumOf = async (item: any): Promise<any> => {
    const chain = await item.getComponentChain();
    const n = await chain.getComponentCount();
    for (let i = 0; i < n; i++) {
      const c = await chain.getComponentAtIndex(i);
      if (/lumetri/i.test((await c.getMatchName()) ?? '')) return { chain, c };
    }
    return { chain, c: null };
  };
  const dumpParams = async (comp: any): Promise<any[]> => {
    const pc = await comp.getParamCount();
    const rows: any[] = [];
    for (let i = 0; i < pc; i++) {
      const p = await comp.getParam(i);
      const dn = ((await p.getDisplayName?.()) ?? p.displayName ?? `#${i}`).toString();
      let val: any = null;
      try {
        val = num(await p.getStartValue?.());
      } catch {
        /* */
      }
      rows.push({ i, dn, val, factories: actionFactories(listMembers(p)) });
    }
    return rows;
  };
  const basics = async (comp: any): Promise<Record<string, number>> => {
    const rows = await dumpParams(comp);
    const pick: Record<string, number> = {};
    for (const key of ['exposure', 'contrast', 'shadows', 'highlights', 'whites', 'blacks', 'temperature']) {
      const r = rows.find((x) => x.dn.toLowerCase() === key);
      if (r) pick[key] = r.val;
    }
    return pick;
  };

  let appended = false;
  try {
    let { proj, item } = await freshItem();
    let lo = await lumOf(item);
    if (!lo.c) {
      const comp = await VFF.createComponent('AE.ADBE Lumetri');
      await proj.executeTransaction(
        (c: any) => c.addAction(lo.chain.createAppendComponentAction(comp)),
        'autoTone add lumetri'
      );
      appended = true;
      ({ proj, item } = await freshItem());
      lo = await lumOf(item);
    }
    out.lumetriFound = !!lo.c;
    if (!lo.c) return out;

    // (a) action-factory cấp COMPONENT (tìm createAutoTone/createExecute…)
    out.componentFactories = actionFactories(listMembers(lo.c));
    // (b) mọi param + ứng viên auto/semantic/tone/balance
    const rows = await dumpParams(lo.c);
    out.paramCount = rows.length;
    out.candidates = rows
      .filter((r) => /auto|semantic|tone|balance|wb/i.test(r.dn))
      .map((r) => ({ i: r.i, dn: r.dn, val: r.val, factories: r.factories }));
    // gộp tập action-factory lạ (ngoài createSetValueAction) để biết có 'button' không
    const allFac = new Set<string>();
    for (const r of rows) for (const f of r.factories) allFac.add(f);
    out.allParamFactories = [...allFac].sort();

    // (c) snapshot TRƯỚC
    out.before = await basics(lo.c);

    // Thử kích hoạt: 1) param semanticautotone/auto qua factory 'button/press/execute/trigger/apply',
    //                2) nếu không có → thử setValue(1) cho param semanticautotone.
    const attempts: any[] = [];
    const cand = rows.filter((r) => /semantic|auto ?tone|^auto$|auto white/i.test(r.dn));
    for (const r of cand) {
      const p = await lo.c.getParam(r.i);
      const btn = r.factories.find((f: string) => /button|press|execute|trigger|apply/i.test(f));
      try {
        if (btn) {
          await proj.executeTransaction((c: any) => c.addAction(p[btn]()), 'autoTone fire ' + r.dn);
          attempts.push({ param: r.dn, via: btn, ok: true });
        } else if (typeof p.createKeyframe === 'function' && typeof p.createSetValueAction === 'function') {
          const kf = await p.createKeyframe(1);
          await proj.executeTransaction((c: any) => c.addAction(p.createSetValueAction(kf)), 'autoTone set ' + r.dn);
          attempts.push({ param: r.dn, via: 'setValue(1)', ok: true });
        } else {
          attempts.push({ param: r.dn, via: 'no-trigger', ok: false });
        }
      } catch (e) {
        attempts.push({ param: r.dn, via: btn ?? 'setValue', ok: false, err: (e instanceof Error ? e.message : String(e)).slice(0, 100) });
      }
    }
    out.attempts = attempts;

    // (c) snapshot SAU (đọc từ item tươi)
    const f2 = await freshItem();
    const lo2 = await lumOf(f2.item);
    out.after = lo2.c ? await basics(lo2.c) : null;
    out.changed =
      out.after && Object.keys(out.before).some((k) => Math.abs((out.after[k] ?? 0) - (out.before[k] ?? 0)) > 1e-4);
  } catch (e) {
    out.err = (e instanceof Error ? e.message : String(e)).slice(0, 200);
  } finally {
    // Dọn: nếu tự append Lumetri thì gỡ (giữ project sạch). Không thì để nguyên (user Ctrl-Z).
    if (appended) {
      try {
        const f = await freshItem();
        const lo = await lumOf(f.item);
        if (lo.c)
          await f.proj.executeTransaction(
            (c: any) => c.addAction(lo.chain.createRemoveComponentAction(lo.c)),
            'autoTone cleanup'
          );
        out.cleaned = true;
      } catch {
        /* */
      }
    }
  }
  return out;
}

/**
 * GATE chống-trùng hình học: clip[0] V1 — liệt kê component (matchname) + test
 * Motion(nội tại).Scale SET→persist (=zoom/crop per-clip) + thử tạo effect Transform
 * (flip qua Scale Width âm). Quyết per-clip flip/zoom có làm trên timeline được không.
 * Tự khôi phục Scale. Gọi `_debug.geomProbe`.
 */
export async function geomProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const out: Record<string, any> = {};
  const pp = ppro as any;
  const Proj = pp.Project;
  const VFF = pp.VideoFilterFactory;
  const num = (v: any): number =>
    v && typeof v === 'object' && 'value' in v ? Number(v.value) : Number(v);
  const freshItem = async (): Promise<{ proj: any; item: any }> => {
    const proj = await Proj.getActiveProject();
    const seq = await proj.getActiveSequence();
    const tr = await seq.getVideoTrack(0);
    const items = await tr.getTrackItems(1, false);
    return { proj, item: items[0] };
  };
  const chainComps = async (item: any): Promise<any[]> => {
    const chain = await item.getComponentChain();
    const n = await chain.getComponentCount();
    const comps: any[] = [];
    for (let i = 0; i < n; i++) {
      const c = await chain.getComponentAtIndex(i);
      comps.push({ c, mn: await c.getMatchName(), dn: await c.getDisplayName() });
    }
    return comps;
  };
  const paramByName = async (comp: any, re: RegExp): Promise<any> => {
    const pc = await comp.getParamCount();
    for (let i = 0; i < pc; i++) {
      const p = await comp.getParam(i);
      const dn = (await p.getDisplayName?.()) ?? p.displayName ?? '';
      if (re.test(dn)) return { p, dn };
    }
    return null;
  };
  const listParams = async (comp: any): Promise<string[]> => {
    const pc = await comp.getParamCount();
    const names: string[] = [];
    for (let i = 0; i < Math.min(pc, 40); i++) {
      const p = await comp.getParam(i);
      names.push((await p.getDisplayName?.()) ?? `#${i}`);
    }
    return names;
  };
  const find = (comps: any[], re: RegExp): any =>
    comps.find((c) => re.test(c.mn ?? '') || re.test(c.dn ?? ''));
  try {
    const { item } = await freshItem();
    const comps = await chainComps(item);
    out.components = comps.map((c) => `${c.dn} [${c.mn}]`);
    const motion = find(comps, /motion/i);
    out.motionFound = !!motion;
    if (motion) {
      out.motionParams = await listParams(motion.c);
      const sc = await paramByName(motion.c, /^scale$/i);
      out.motionScaleParam = sc?.dn ?? '(none)';
      if (sc) {
        out.motionScaleBefore = num(await sc.p.getStartValue());
        try {
          const f2 = await freshItem();
          const m2 = find(await chainComps(f2.item), /motion/i);
          const sc2 = await paramByName(m2.c, /^scale$/i);
          const kf = await sc2.p.createKeyframe(105);
          await f2.proj.executeTransaction(
            (c: any) => c.addAction(sc2.p.createSetValueAction(kf)),
            'geom set motion scale 105'
          );
          const f3 = await freshItem();
          const m3 = find(await chainComps(f3.item), /motion/i);
          const sc3 = await paramByName(m3.c, /^scale$/i);
          out.motionScaleAfter = num(await sc3.p.getStartValue());
          out.motionScalePersist = Math.abs(Number(out.motionScaleAfter) - 105) < 0.5;
          // khôi phục
          const kf0 = await sc3.p.createKeyframe(Number(out.motionScaleBefore));
          await f3.proj.executeTransaction(
            (c: any) => c.addAction(sc3.p.createSetValueAction(kf0)),
            'geom restore scale'
          );
        } catch (e) {
          out.motionScaleErr = (e instanceof Error ? e.message : String(e)).slice(0, 150);
        }
      }
    }
    // thử tạo effect Transform/flip (matchname ứng viên) — chỉ kiểm tạo được không.
    for (const mn of ['AE.ADBE Geometry2', 'AE.ADBE Transform', 'AE.ADBE FreeForm']) {
      try {
        const comp = await VFF.createComponent(mn);
        out['create_' + mn] = comp ? 'OK' : 'null';
      } catch (e) {
        out['create_' + mn] = (e instanceof Error ? e.message : String(e)).slice(0, 50);
      }
    }
  } catch (e) {
    out.error = (e instanceof Error ? e.message : String(e)).slice(0, 200);
  }
  return out;
}

export async function importProbe(path?: string): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const FCPXML = path ?? 'E:\\T11\\_recut_test_recut.fcpxml';
  const out: Record<string, unknown> = { fcpxml: FCPXML };
  const pp = ppro as Record<string, any>;

  // helper-class members (có thể chứa importer tĩnh)
  for (const n of ['ProjectUtils', 'SequenceUtils']) {
    try {
      out[`static_${n}`] = listMembers(pp[n]);
    } catch (e) {
      out[`static_${n}_err`] = e instanceof Error ? e.message : String(e);
    }
  }

  const freshProj = async (): Promise<any> => await pp.Project.getActiveProject();
  const seqList = async (): Promise<any[]> => {
    try {
      const p = await freshProj();
      const s = await p.getSequences?.();
      return Array.isArray(s) ? s : [];
    } catch {
      return [];
    }
  };
  const count = async (): Promise<number> => (await seqList()).length;

  // arity + root accessor
  try {
    const p0 = await freshProj();
    out.importSequencesArity = p0.importSequences?.length ?? null;
    out.importFilesArity = p0.importFiles?.length ?? null;
    out.createSeqFromMediaArity = p0.createSequenceFromMedia?.length ?? null;
    out.hasGetRootItem = typeof p0.getRootItem;
    out.hasRootItemProp = typeof p0.rootItem;
  } catch (e) {
    out.arityErr = e instanceof Error ? e.message : String(e);
  }

  const tryVariant = async (label: string, fn: (proj: any) => Promise<unknown>): Promise<void> => {
    const before = await count();
    try {
      const proj = await freshProj();
      const ret = await fn(proj);
      const after = await count();
      const added = after > before;
      out[label] =
        `before=${before} after=${after}${added ? ' ✓✓ SEQ ADDED' : ''} ret=` +
        (ret === undefined
          ? 'undefined'
          : Array.isArray(ret)
            ? `array[${ret.length}]`
            : typeof ret);
      if (added) {
        try {
          const seqs = await seqList();
          const ns = seqs[seqs.length - 1];
          out[`${label}_newName`] = ns?.name ?? (await ns?.getName?.());
          const projC = await freshProj();
          await projC.deleteSequence?.(ns);
          out[`${label}_cleaned`] = (await count()) === before;
        } catch (e) {
          out[`${label}_cleanupErr`] = (e instanceof Error ? e.message : String(e)).slice(0, 100);
        }
      }
    } catch (e) {
      out[label] = `THREW: ${(e instanceof Error ? e.message : String(e)).slice(0, 140)}`;
    }
  };

  // DUMP THUẦN (không mutate) — nắm API cho native Scene Edit Detection:
  //  createSequenceFromMedia(name, clipItems[], bin?) + performSceneEditDetectionOnSelection(op, selection)
  void FCPXML;
  void tryVariant;
  try {
    const proj = await freshProj();
    const root = await proj.getRootItem?.();
    out.rootItemMembers = listMembers(root);
    // cách liệt kê item con của root (tìm clip đã import)
    for (const fn of ['getItems', 'getChildItems', 'children', 'getItemCount']) {
      try {
        const r = await (root as any)?.[fn]?.();
        out[`root_${fn}`] = Array.isArray(r) ? `array[${r.length}]` : typeof r;
      } catch (e) {
        out[`root_${fn}_err`] = (e instanceof Error ? e.message : String(e)).slice(0, 60);
      }
    }
  } catch (e) {
    out.rootErr = e instanceof Error ? e.message : String(e);
  }
  try {
    const proj = await freshProj();
    const seq = await proj.getActiveSequence?.();
    if (seq) {
      out.seqSelectMembers = listMembers(seq).filter((m) =>
        /select|track|item|subseq|caption/i.test(m)
      );
      // thử lấy selection hiện có
      for (const fn of ['getSelection', 'getSelectedTrackItems']) {
        try {
          const sel = await (seq as any)?.[fn]?.();
          out[`seq_${fn}`] = sel === undefined ? 'undefined' : listMembers(sel);
        } catch (e) {
          out[`seq_${fn}_err`] = (e instanceof Error ? e.message : String(e)).slice(0, 60);
        }
      }
    }
  } catch (e) {
    out.seqErr = e instanceof Error ? e.message : String(e);
  }
  // SequenceEditor + TrackItemSelection classes
  for (const n of ['SequenceEditor', 'TrackItemSelection', 'VideoClipTrackItem']) {
    try {
      out[`static_${n}`] = listMembers(pp[n]);
    } catch (e) {
      out[`static_${n}_err`] = e instanceof Error ? e.message : String(e);
    }
  }
  out.SED_APPLYCUT = pp.SequenceUtils?.SEQUENCE_OPERATION_APPLYCUT;
  out.SED_CREATEMARKER = pp.SequenceUtils?.SEQUENCE_OPERATION_CREATEMARKER;
  out.SED_CREATESUBCLIP = pp.SequenceUtils?.SEQUENCE_OPERATION_CREATESUBCLIP;
  return out;
}

/**
 * C15 — Probe param audio (Volume/Level) + keyframe: trả displayName/startValue
 * mọi param, members của keyframe object, và set Level rồi đọc lại để hiểu
 * value-semantics. Tự khôi phục. Gọi qua _debug.audioProbe.
 */
export async function audioProbe(): Promise<Record<string, unknown>> {
  if (!ppro) return { error: 'not in UXP' };
  const out: Record<string, unknown> = {};
  const pp = ppro as Record<string, unknown>;
  const Proj = pp.Project as { getActiveProject: () => Promise<unknown> };
  const volLevel = async (): Promise<{
    proj: {
      executeTransaction: (
        cb: (c: { addAction: (a: unknown) => void }) => void,
        l: string
      ) => Promise<boolean>;
    };
    lp: Record<string, (...a: unknown[]) => unknown> & { displayName?: string };
    vol: { getParamCount?: () => Promise<number>; getParam?: (i: number) => Promise<unknown> };
  } | null> => {
    const proj = (await Proj.getActiveProject()) as {
      getActiveSequence: () => Promise<unknown>;
      executeTransaction: (
        cb: (c: { addAction: (a: unknown) => void }) => void,
        l: string
      ) => Promise<boolean>;
    };
    const seq = (await proj.getActiveSequence()) as {
      getAudioTrack: (i: number) => Promise<unknown>;
    };
    const track = (await seq.getAudioTrack(0)) as {
      getTrackItems: (t: number, b: boolean) => Promise<unknown[]>;
    };
    const items = await track.getTrackItems(1, false);
    const item = items[0] as { getComponentChain: () => Promise<unknown> };
    const chain = (await item.getComponentChain()) as {
      getComponentCount: () => Promise<number>;
      getComponentAtIndex: (i: number) => Promise<unknown>;
    };
    const count = await chain.getComponentCount();
    for (let i = 0; i < count; i++) {
      const c = (await chain.getComponentAtIndex(i)) as {
        getMatchName: () => Promise<string>;
        getDisplayName: () => Promise<string>;
        getParamCount?: () => Promise<number>;
        getParam?: (i: number) => Promise<unknown>;
      };
      const dn = await c.getDisplayName();
      if (/volume/i.test(dn) && !/channel/i.test(dn)) {
        const pc = (await c.getParamCount?.()) ?? 0;
        let lp: unknown = null;
        for (let j = 0; j < pc; j++) {
          const p = (await c.getParam?.(j)) as { displayName?: string };
          if (/level/i.test(p?.displayName ?? '')) {
            lp = p;
            break;
          }
        }
        if (!lp) lp = await c.getParam?.(0);
        return { proj, lp: lp as never, vol: c };
      }
    }
    return null;
  };

  try {
    const a = await volLevel();
    if (!a) return { error: 'no Volume component' };
    const pc = (await a.vol.getParamCount?.()) ?? 0;
    const params: unknown[] = [];
    for (let i = 0; i < pc; i++) {
      const p = (await a.vol.getParam?.(i)) as {
        displayName?: string;
        getStartValue?: () => Promise<number>;
      };
      let sv: unknown;
      try {
        sv = await p.getStartValue?.();
      } catch (e) {
        sv = `err:${String(e).slice(0, 30)}`;
      }
      params.push({ i, displayName: p?.displayName, startValue: sv });
    }
    out.volParams = params;
    out.levelDisplayName = (a.lp as { displayName?: string }).displayName;
    out.levelBefore = await (a.lp.getStartValue as () => Promise<number>)?.();
    // tạo keyframe -6 → dump members + thử đọc value
    const kf = await a.lp.createKeyframe(-6);
    out.keyframeMembers = listMembers(kf);
    out.keyframeValueProp = (kf as { value?: unknown }).value;
    // set value
    const act = a.lp.createSetValueAction(kf);
    await a.proj.executeTransaction((c) => c.addAction(act), 'probe setLevel -6');
    // đọc lại FRESH
    const b = await volLevel();
    out.levelAfterSet = await (b?.lp.getStartValue as () => Promise<number>)?.();
    // khôi phục
    if (b && typeof out.levelBefore === 'number') {
      const kf0 = await b.lp.createKeyframe(out.levelBefore as number);
      await b.proj.executeTransaction(
        (c) => c.addAction(b.lp.createSetValueAction(kf0)),
        'probe restore'
      );
      const c2 = await volLevel();
      out.levelRestored = await (c2?.lp.getStartValue as () => Promise<number>)?.();
    }
  } catch (e) {
    out.err = e instanceof Error ? e.message : String(e);
  }
  return out;
}
