/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports */

import {
  normalizeReinsertSourcePath,
  type ReinsertPairedSegmentV2,
} from '@directorai/shared';
import {
  executeReinsertPairedPlanV2,
  type ExecuteReinsertPairedPlanV2Request,
  type ExecuteReinsertPairedPlanV2Result,
  type ReinsertV2ClearActionDiagnostics,
  type ReinsertV2ExecutionHost,
  type ReinsertV2Readback,
} from './reinsert-v2-executor.js';

type TrackKind = 'video' | 'audio';

export function resolveTrackItemTypeClip(pp: any): number {
  const constants = pp?.Constants?.TrackItemType ?? pp?.TrackItemType ?? {};
  return Number(constants.CLIP ?? 1);
}

export async function clearPairedTargetTracksAtomicallyInLock(
  pp: any,
  project: any,
  videoTracks: readonly number[],
  audioTracks: readonly number[],
  loadItems: (kind: TrackKind, index: number, sequence: any, includeEmptyTrackItems: false) => Promise<any[]>
): Promise<ReinsertV2ClearActionDiagnostics> {
  const TIS = pp.TrackItemSelection;
  if (typeof TIS?.createEmptySelection !== 'function') throw new Error('TrackItemSelection.createEmptySelection is unavailable.');
  const diagnostics = {
    inputClipCounts: { video: 0, audio: 0 },
    addedClipCounts: { video: 0, audio: 0 },
    removalActionCount: 0,
    transactionAccepted: false,
  };

  const active = await project.getActiveSequence();
  const selections: { kind: TrackKind; items: any[] }[] = [];
  for (const index of videoTracks) selections.push({ kind: 'video', items: await loadItems('video', index, active, false) });
  for (const index of audioTracks) selections.push({ kind: 'audio', items: await loadItems('audio', index, active, false) });

  project.lockedAccess(() => {
    const editor = pp.SequenceEditor.getEditor(active);
    const result = project.executeTransaction((compound: any) => {
      for (const selection of selections) {
        if (!selection.items.length) continue;
        diagnostics.inputClipCounts[selection.kind] += selection.items.length;
        let action: any = null;
        TIS.createEmptySelection((value: any) => {
          for (const item of selection.items) {
            if (value.addItem(item, true) === false) {
              throw new Error(`Could not add a ${selection.kind} TrackItem to the removal selection.`);
            }
            diagnostics.addedClipCounts[selection.kind]++;
          }
          const constants = pp.Constants?.MediaType ?? pp.MediaType ?? {};
          // Premiere expects the UXP enum value itself. Coercing host enum wrappers through
          // Number(...) produces an invalid parameter even when the property is present.
          const mediaType = selection.kind === 'video' ? constants.VIDEO : constants.AUDIO;
          if (mediaType === undefined || mediaType === null) {
            throw new Error(`${selection.kind} Constants.MediaType is unavailable.`);
          }
          action = editor.createRemoveItemsAction(value, false, mediaType, false);
        });
        if (!action) throw new Error(`Could not build non-ripple ${selection.kind} removal action.`);
        compound.addAction(action);
        diagnostics.removalActionCount++;
      }
    }, 'DirectorAI Reinsert V2 clear paired targets');
    if (result === false) throw new Error('Paired target clear transaction returned false.');
    diagnostics.transactionAccepted = true;
  });
  return diagnostics;
}

export function placePairAtomicallyInLock(
  pp: any,
  project: any,
  active: any,
  master: any,
  segment: ReinsertPairedSegmentV2
): void {
  project.lockedAccess(() => {
    const editor = pp.SequenceEditor.getEditor(active);
    const result = project.executeTransaction((compound: any) => {
      compound.addAction(
        editor.createOverwriteItemAction(
          master,
          pp.TickTime.createWithTicks(segment.timelineStartTicks),
          segment.videoTrack,
          segment.audioTrack
        )
      );
    }, `DirectorAI Reinsert V2 place ${segment.segmentId.slice(0, 12)}`);
    if (result === false) throw new Error(`${segment.segmentId}: overwrite transaction returned false.`);
  });
}

export function rangePairAtomicallyInLock(
  pp: any,
  project: any,
  video: any,
  audio: any,
  segment: ReinsertPairedSegmentV2
): void {
  project.lockedAccess(() => {
    const sourceIn = pp.TickTime.createWithTicks(segment.sourceInTicks);
    const sourceOut = pp.TickTime.createWithTicks(segment.sourceOutTicks);
    const timelineStart = pp.TickTime.createWithTicks(segment.timelineStartTicks);
    const timelineEnd = pp.TickTime.createWithTicks(segment.timelineEndTicks);
    const result = project.executeTransaction((compound: any) => {
      for (const item of [video, audio]) {
        compound.addAction(item.createSetInPointAction(sourceIn));
        compound.addAction(item.createSetOutPointAction(sourceOut));
        compound.addAction(item.createSetStartAction(timelineStart));
        compound.addAction(item.createSetEndAction(timelineEnd));
      }
    }, `DirectorAI Reinsert V2 range pair ${segment.segmentId.slice(0, 12)}`);
    if (result === false) throw new Error(`${segment.segmentId}: range transaction returned false.`);
  });
}

function loadPPro(): any {
  if (typeof require !== 'function') return null;
  try {
    return require('premierepro');
  } catch {
    return null;
  }
}

function tickString(value: any): string {
  return String(value?.ticks ?? '');
}

class UxpReinsertV2Host implements ReinsertV2ExecutionHost {
  constructor(private readonly pp: any) {}

  private async project(): Promise<any> {
    const project = await this.pp.Project.getActiveProject();
    if (!project) throw new Error('No active Premiere project.');
    return project;
  }

  private async sequence(): Promise<any> {
    const sequence = await (await this.project()).getActiveSequence();
    if (!sequence) throw new Error('No active Premiere sequence.');
    return sequence;
  }

  private trackItemTypeClip(): number {
    return resolveTrackItemTypeClip(this.pp);
  }

  private async track(kind: TrackKind, index: number, sequence?: any): Promise<any> {
    const seq = sequence ?? (await this.sequence());
    const count = Number(
      kind === 'video'
        ? await seq.getVideoTrackCount?.()
        : await seq.getAudioTrackCount?.()
    );
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      throw new Error(`${kind} track ${index} is outside the active sequence.`);
    }
    return kind === 'video' ? await seq.getVideoTrack(index) : await seq.getAudioTrack(index);
  }

  private async items(kind: TrackKind, index: number, sequence?: any, includeEmptyTrackItems = false): Promise<any[]> {
    const track = await this.track(kind, index, sequence);
    const value = await track.getTrackItems(this.trackItemTypeClip(), includeEmptyTrackItems);
    return Array.isArray(value) ? value.filter(Boolean) : [];
  }

  private async projectItemIdentity(projectItem: any): Promise<{ id: string; path: string }> {
    const id = await (async (): Promise<string> => {
      try {
        return String((await projectItem?.getId?.()) ?? projectItem?.id ?? '');
      } catch {
        return String(projectItem?.id ?? '');
      }
    })();
    const path = await (async (): Promise<string> => {
      try {
        const clip = this.pp.ClipProjectItem?.cast?.(projectItem) ?? projectItem;
        return String((await clip?.getMediaFilePath?.()) ?? '');
      } catch {
        return '';
      }
    })();
    return { id, path: normalizeReinsertSourcePath(path) };
  }

  private async collectProjectItems(project: any): Promise<any[]> {
    const root = await project.getRootItem();
    const found: any[] = [];
    const walk = async (parent: any): Promise<void> => {
      let children: any[] = [];
      try {
        const value = await parent.getItems?.();
        if (Array.isArray(value)) children = value;
      } catch {
        return;
      }
      for (const child of children) {
        found.push(child);
        await walk(child);
      }
    };
    await walk(root);
    return found;
  }

  private async findMaster(project: any, segment: ReinsertPairedSegmentV2): Promise<any> {
    const expectedPath = normalizeReinsertSourcePath(segment.sourcePath);
    const matches: any[] = [];
    for (const item of await this.collectProjectItems(project)) {
      const identity = await this.projectItemIdentity(item);
      if (identity.id === segment.projectItemId && identity.path === expectedPath) matches.push(item);
    }
    if (matches.length !== 1) {
      throw new Error(`${segment.segmentId}: expected exactly one ProjectItem identity, found ${matches.length}.`);
    }
    return matches[0];
  }

  private async findPlacedItem(
    kind: TrackKind,
    trackIndex: number,
    segment: ReinsertPairedSegmentV2,
    sequence?: any
  ): Promise<any> {
    const expectedPath = normalizeReinsertSourcePath(segment.sourcePath);
    const matches: any[] = [];
    for (const item of await this.items(kind, trackIndex, sequence)) {
      const start = await item.getStartTime?.();
      if (tickString(start) !== segment.timelineStartTicks) continue;
      const identity = await this.projectItemIdentity(await item.getProjectItem?.());
      if (identity.id === segment.projectItemId && identity.path === expectedPath) matches.push(item);
    }
    if (matches.length !== 1) {
      throw new Error(`${segment.segmentId}: expected one ${kind} TrackItem after overwrite, found ${matches.length}.`);
    }
    return matches[0];
  }

  private async readback(segment: ReinsertPairedSegmentV2): Promise<ReinsertV2Readback> {
    const sequence = await this.sequence();
    const video = await this.findPlacedItem('video', segment.videoTrack, segment, sequence);
    const audio = await this.findPlacedItem('audio', segment.audioTrack, segment, sequence);
    const [videoPi, videoIn, videoOut, videoStart, videoEnd, audioIn, audioOut, audioStart, audioEnd] =
      await Promise.all([
        video.getProjectItem?.(),
        video.getInPoint?.(),
        video.getOutPoint?.(),
        video.getStartTime?.(),
        video.getEndTime?.(),
        audio.getInPoint?.(),
        audio.getOutPoint?.(),
        audio.getStartTime?.(),
        audio.getEndTime?.(),
      ]);
    const identity = await this.projectItemIdentity(videoPi);
    return {
      projectItemId: identity.id,
      sourcePath: identity.path,
      videoTrack: segment.videoTrack,
      audioTrack: segment.audioTrack,
      videoSourceInTicks: tickString(videoIn),
      videoSourceOutTicks: tickString(videoOut),
      audioSourceInTicks: tickString(audioIn),
      audioSourceOutTicks: tickString(audioOut),
      videoTimelineStartTicks: tickString(videoStart),
      videoTimelineEndTicks: tickString(videoEnd),
      audioTimelineStartTicks: tickString(audioStart),
      audioTimelineEndTicks: tickString(audioEnd),
    };
  }

  async getActiveProjectPath(): Promise<string> {
    return String((await this.project()).path ?? '');
  }

  async getActiveSequenceId(): Promise<string> {
    return String((await this.sequence()).guid?.toString?.() ?? '');
  }

  async getTicksPerFrame(): Promise<string> {
    return String((await this.sequence()).getTimebase ? await (await this.sequence()).getTimebase() : '');
  }

  async countSecondaryAudioClips(): Promise<number> {
    const sequence = await this.sequence();
    const count = Number(await sequence.getAudioTrackCount?.());
    let clips = 0;
    for (let index = 1; index < count; index++) clips += (await this.items('audio', index, sequence)).length;
    return clips;
  }

  async getTargetClipCounts(videoTracks: readonly number[], audioTracks: readonly number[]): Promise<{ video: number; audio: number }> {
    const sequence = await this.sequence();
    let video = 0;
    let audio = 0;
    for (const index of videoTracks) video += (await this.items('video', index, sequence)).length;
    for (const index of audioTracks) audio += (await this.items('audio', index, sequence)).length;
    return { video, audio };
  }

  async getLockedTargetTracks(videoTracks: readonly number[], audioTracks: readonly number[]): Promise<readonly string[]> {
    const sequence = await this.sequence();
    const locked: string[] = [];
    for (const [kind, indexes] of [['video', videoTracks], ['audio', audioTracks]] as const) {
      for (const index of indexes) {
        const track = await this.track(kind, index, sequence);
        const value = typeof track.isLocked === 'function' ? await track.isLocked() : track.isLocked;
        if (value === true) locked.push(`${kind === 'video' ? 'V' : 'A'}${index + 1}`);
      }
    }
    return locked;
  }

  async fingerprintOutOfScope(videoTracks: readonly number[], audioTracks: readonly number[]): Promise<string> {
    const sequence = await this.sequence();
    const excludedVideo = new Set(videoTracks);
    const excludedAudio = new Set(audioTracks);
    const rows: Record<string, string | number>[] = [];
    for (const kind of ['video', 'audio'] as const) {
      const count = Number(kind === 'video' ? await sequence.getVideoTrackCount?.() : await sequence.getAudioTrackCount?.());
      for (let index = 0; index < count; index++) {
        if ((kind === 'video' ? excludedVideo : excludedAudio).has(index)) continue;
        for (const item of await this.items(kind, index, sequence)) {
          const [start, end, inPoint, outPoint, pi] = await Promise.all([
            item.getStartTime?.(), item.getEndTime?.(), item.getInPoint?.(), item.getOutPoint?.(), item.getProjectItem?.(),
          ]);
          const identity = await this.projectItemIdentity(pi);
          rows.push({ kind, track: index, projectItemId: identity.id, sourcePath: identity.path, start: tickString(start), end: tickString(end), in: tickString(inPoint), out: tickString(outPoint) });
        }
      }
    }
    rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return JSON.stringify(rows);
  }

  async clearTargetTracksAtomically(videoTracks: readonly number[], audioTracks: readonly number[]): Promise<ReinsertV2ClearActionDiagnostics> {
    const project = await this.project();
    return await clearPairedTargetTracksAtomicallyInLock(
      this.pp,
      project,
      videoTracks,
      audioTracks,
      async (kind, index, sequence, includeEmptyTrackItems) => await this.items(kind, index, sequence, includeEmptyTrackItems)
    );
  }

  async placeAndRangePair(segment: ReinsertPairedSegmentV2): Promise<ReinsertV2Readback> {
    const project = await this.project();
    const active = await project.getActiveSequence();
    const master = await this.findMaster(project, segment);
    placePairAtomicallyInLock(this.pp, project, active, master, segment);

    const activeAfterPlace = await project.getActiveSequence();
    const video = await this.findPlacedItem('video', segment.videoTrack, segment, activeAfterPlace);
    const audio = await this.findPlacedItem('audio', segment.audioTrack, segment, activeAfterPlace);
    for (const [label, item] of [['video', video], ['audio', audio]] as const) {
      for (const method of ['createSetInPointAction', 'createSetOutPointAction', 'createSetStartAction', 'createSetEndAction']) {
        if (typeof item?.[method] !== 'function') throw new Error(`${segment.segmentId}: ${label}.${method} is unavailable.`);
      }
    }
    rangePairAtomicallyInLock(this.pp, project, video, audio, segment);
    return await this.readback(segment);
  }

  async getSequenceEndTicks(): Promise<string> {
    return tickString(await (await this.sequence()).getEndTime?.());
  }
}

export async function executeReinsertPairedPlanV2InUXP(
  request: ExecuteReinsertPairedPlanV2Request
): Promise<ExecuteReinsertPairedPlanV2Result> {
  const pp = loadPPro();
  if (!pp) throw new Error('Reinsert V2 requires the Premiere UXP runtime.');
  return await executeReinsertPairedPlanV2(new UxpReinsertV2Host(pp), request);
}
