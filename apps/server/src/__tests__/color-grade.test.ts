import { describe, it, expect } from 'vitest';
import { computeCorrection, median, type ColorSignal } from '../director-tools.js';

// mốc trung tính/chuẩn để test 1 clip lệch từng trục
const TARGET: ColorSignal = {
  brightness: 0.5,
  shadow: 0.1,
  highlight: 0.9,
  black: 0.04,
  white: 0.96,
  warmth: 0.0,
  tint: 0.0,
  saturation: 0.4,
};
const at = (over: Partial<ColorSignal> = {}): ColorSignal => ({ ...TARGET, ...over });

describe('median', () => {
  it('lẻ + chẵn', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBe(0);
  });
});

describe('computeCorrection — cân màu đa trục (MVP)', () => {
  it("mode 'off' → recipe rỗng (không cân)", () => {
    const r = computeCorrection(at({ brightness: 0.2 }), TARGET, 'off');
    expect(r).toEqual({});
  });

  it('clip Ở CHUẨN → mọi delta ~0, saturation ~100', () => {
    const r = computeCorrection(at(), TARGET, 'moderate');
    expect(r.exposure).toBe(0);
    expect(r.blacks).toBe(0);
    expect(r.whites).toBe(0);
    expect(r.temperature).toBe(0);
    expect(r.tint).toBe(0);
    expect(r.saturation).toBeCloseTo(100, 5);
  });

  it('v2 — lớp CÂN đặt shadows/highlights = 0 (identity: không cộng dồn + ghi đè sạch khi chạy lại)', () => {
    const r = computeCorrection(at({ brightness: 0.2, shadow: 0.35, highlight: 0.6 }), TARGET, 'strong');
    expect(r.shadows).toBe(0);
    expect(r.highlights).toBe(0);
  });

  it('clip TỐI hơn chuẩn → exposure LÊN (cap ±1.5 moderate, cứu footage tối)', () => {
    const dark = computeCorrection(at({ brightness: 0.2 }), TARGET, 'moderate');
    expect(dark.exposure!).toBeGreaterThan(0);
    expect(dark.exposure!).toBeLessThanOrEqual(1.5);
    const veryDark = computeCorrection(at({ brightness: 0.0 }), TARGET, 'moderate');
    expect(veryDark.exposure!).toBeCloseTo(1.5, 3); // đụng trần rộng
  });

  it('ĐIỂM ĐEN bị đục (black cao) → blacks GIẢM (căng dải)', () => {
    const r = computeCorrection(at({ black: 0.3 }), TARGET, 'moderate');
    expect(r.blacks!).toBeLessThan(0);
  });

  it('ĐIỂM TRẮNG bệt (white thấp) → whites TĂNG (căng dải, cứu mờ)', () => {
    const r = computeCorrection(at({ white: 0.6 }), TARGET, 'moderate');
    expect(r.whites!).toBeGreaterThan(0);
  });

  it('clip ẤM (ám vàng) → temperature về LẠNH (âm), cap ±35', () => {
    const warm = computeCorrection(at({ warmth: 0.5 }), TARGET, 'moderate');
    expect(warm.temperature!).toBeLessThan(0);
    expect(warm.temperature!).toBeGreaterThanOrEqual(-35);
  });

  it('clip ÁM XANH-LÁ → tint về MAGENTA (dương)', () => {
    const green = computeCorrection(at({ tint: -0.5 }), TARGET, 'moderate');
    expect(green.tint!).toBeGreaterThan(0);
    expect(green.tint!).toBeLessThanOrEqual(30);
  });

  it('clip NHẠT (ít bão hoà) → saturation BOOST >100', () => {
    const flat = computeCorrection(at({ saturation: 0.2 }), TARGET, 'moderate');
    expect(flat.saturation!).toBeGreaterThan(100);
    expect(flat.saturation!).toBeLessThanOrEqual(130); // cap +30 moderate
  });

  it("mode 'strong' cân mạnh hơn 'moderate'", () => {
    const mod = computeCorrection(at({ brightness: 0.1 }), TARGET, 'moderate');
    const strong = computeCorrection(at({ brightness: 0.1 }), TARGET, 'strong');
    expect(strong.exposure!).toBeGreaterThan(mod.exposure!);
  });

  it('strength 0.5 (outlier) → cân bằng NỬA strength 1 (khi chưa đụng trần)', () => {
    // warmth 0.2 → delta 16 < cap 25 → không clamp → half đúng bằng nửa.
    const full = computeCorrection(at({ warmth: 0.2 }), TARGET, 'moderate', 1);
    const half = computeCorrection(at({ warmth: 0.2 }), TARGET, 'moderate', 0.5);
    expect(Math.abs(half.temperature!)).toBeCloseTo(Math.abs(full.temperature!) / 2, 3);
  });

  it('sig có trục NaN → recipe hữu hạn, không đẩy NaN xuống Lumetri', () => {
    const bad = { ...at({ brightness: 0.2 }), tint: NaN } as unknown as ColorSignal;
    const r = computeCorrection(bad, TARGET, 'moderate');
    for (const v of Object.values(r)) expect(Number.isFinite(v as number)).toBe(true);
    expect(r.tint).toBe(0); // trục NaN → 0
    expect(r.exposure!).toBeGreaterThan(0); // trục sáng vẫn cân
  });

  it('mọi param trong dải Lumetri hợp lệ', () => {
    const r = computeCorrection(at({ brightness: 0, warmth: -1, tint: -1, saturation: 0.03 }), TARGET, 'strong');
    expect(r.exposure!).toBeGreaterThanOrEqual(-5);
    expect(r.exposure!).toBeLessThanOrEqual(5);
    expect(Math.abs(r.temperature!)).toBeLessThanOrEqual(100);
    expect(r.saturation!).toBeGreaterThanOrEqual(0);
    expect(r.saturation!).toBeLessThanOrEqual(200);
  });
});
