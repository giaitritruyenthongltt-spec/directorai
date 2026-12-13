import { describe, expect, it } from 'vitest';
import type { PProTrack } from '../uxp-ppro.js';
import {
  frameRateFromFps,
  frameRateFromFrameDuration,
  frameRateFromTimebase,
  getClipTrackItems,
  matchesSyntheticTrackItemId,
  syntheticTrackItemId,
  translateTrack,
} from '../uxp-translate.js';

describe('UXP clip inventory contract', () => {
  it('uses TrackItemType.CLIP and excludes empty track items', async () => {
    const calls: [number, boolean][] = [];
    const track = {
      getTrackItems: async (typeFilter: number, includeEmptyTrackItems: boolean) => {
        calls.push([typeFilter, includeEmptyTrackItems]);
        return [];
      },
    } as unknown as PProTrack;

    await expect(getClipTrackItems(track)).resolves.toEqual([]);
    expect(calls).toEqual([[1, false]]);
  });

  it('keeps fallback clip identity stable across rename', () => {
    expect(syntheticTrackItemId('video-0', '254016000000')).toBe('video-0:254016000000');
    expect(matchesSyntheticTrackItemId('video-0:254016000000', 'video-0', '254016000000')).toBe(
      true
    );
    expect(
      matchesSyntheticTrackItemId('video-0:254016000000:legacy-name.mp4', 'video-0', '254016000000')
    ).toBe(true);
  });
});

describe('UXP sequence frame-rate translation', () => {
  it.each([
    [1001 / 24000, 24000, 1001],
    [1 / 24, 24, 1],
    [1 / 25, 25, 1],
    [1001 / 30000, 30000, 1001],
    [1 / 30, 30, 1],
    [1001 / 60000, 60000, 1001],
    [1 / 60, 60, 1],
  ])('maps frame duration %d to %d/%d', (duration, numerator, denominator) => {
    expect(frameRateFromFrameDuration(duration)).toEqual({ numerator, denominator });
  });

  it('falls back safely when Premiere returns an invalid duration', () => {
    expect(frameRateFromFrameDuration(0)).toEqual({ numerator: 30, denominator: 1 });
  });

  it.each([
    ['10594584000', 24000, 1001],
    ['10160640000', 25, 1],
    ['8475667200', 30000, 1001],
    ['8467200000', 30, 1],
    ['4237833600', 60000, 1001],
    ['4233600000', 60, 1],
  ])('maps Premiere timebase %s ticks/frame to %d/%d', (timebase, numerator, denominator) => {
    expect(frameRateFromTimebase(timebase)).toEqual({ numerator, denominator });
  });

  it('uses the documented FrameRate.value without integer rounding', () => {
    expect(frameRateFromFps(29.97002997002997)).toEqual({ numerator: 30000, denominator: 1001 });
  });
});

describe('UXP track translation', () => {
  it('keeps a known video track even when optional host accessors reject', async () => {
    const track = {
      name: '',
      getMediaType: async () => {
        throw new Error('unsupported');
      },
      isMuted: async () => {
        throw new Error('unsupported');
      },
      isLocked: async () => {
        throw new Error('unsupported');
      },
      getTrackItems: async () => {
        throw new Error('unsupported');
      },
    } as unknown as PProTrack;

    await expect(translateTrack(track, 0, undefined, 'video')).resolves.toEqual({
      id: 'video-0',
      index: 0,
      kind: 'video',
      name: 'V1',
      muted: false,
      locked: false,
      clips: [],
    });
  });

  it('uses the sequence audio-loop hint when getMediaType is unavailable', async () => {
    const track = {
      name: 'Voice',
      getMediaType: async () => 'unknown',
      isMuted: async () => false,
      isLocked: async () => false,
      getTrackItems: async () => [],
    } as unknown as PProTrack;

    await expect(translateTrack(track, 2, undefined, 'audio')).resolves.toMatchObject({
      id: 'audio-2',
      index: 2,
      kind: 'audio',
      name: 'Voice',
    });
  });
});
