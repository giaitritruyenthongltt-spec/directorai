import { describe, it, expect } from 'vitest';
import { sceneKind, decideTransition, planTransitions } from '../director-tools.js';

const DIP_BLACK = 'AE.ADBE Dip To Black';
const DIP_WHITE = 'AE.ADBE Dip To White';
const DISSOLVE = 'ADBE Additive Dissolve';

describe('sceneKind — quy nhãn taxonomy → loại cảnh', () => {
  it('nhận diện đúng các loại Nerf', () => {
    expect(sceneKind('giới thiệu vũ khí')).toBe('intro');
    expect(sceneKind('diễn / tĩnh')).toBe('calm');
    expect(sceneKind('bắn nhau')).toBe('combat');
    expect(sceneKind('nổ / cao trào')).toBe('climax');
    expect(sceneKind('hành động / di chuyển')).toBe('motion');
    expect(sceneKind('hài')).toBe('other');
    expect(sceneKind('')).toBe('other');
  });
});

describe('decideTransition — per-pair (flash + dissolve, KHÔNG dip-black)', () => {
  it('combat → combat = HARD CUT', () => {
    expect(decideTransition('bắn nhau', 'cận chiến')).toBeNull();
  });
  it('vào đấu súng/cao trào → flash (Dip to White) ngắn', () => {
    expect(decideTransition('giới thiệu vũ khí', 'bắn nhau')?.matchName).toBe(DIP_WHITE);
    expect(decideTransition('hành động / di chuyển', 'nổ / cao trào')?.matchName).toBe(DIP_WHITE);
    expect(decideTransition('hành động / di chuyển', 'nổ / cao trào')!.durationSec).toBeLessThanOrEqual(0.2);
  });
  it('đã ở peak → peak = HARD CUT (không flash chồng)', () => {
    expect(decideTransition('bắn nhau', 'nổ / cao trào')).toBeNull();
  });
  it('tĩnh → tĩnh → mờ chồng', () => {
    expect(decideTransition('diễn / tĩnh', 'diễn / tĩnh')?.matchName).toBe(DISSOLVE);
  });
  it('motion → intro (giới thiệu lẻ) = HARD CUT — KHÔNG còn dip-black sai', () => {
    expect(decideTransition('hành động / di chuyển', 'giới thiệu vũ khí')).toBeNull();
  });
});

describe('planTransitions — block-aware (dip-black hiếm + cap)', () => {
  it('dip-black CHỈ cuối mạch hành động dài (≥3), KHÔNG theo intro lẻ', () => {
    // motion lẻ → intro KHÔNG ra dip-black
    const p1 = planTransitions(['hành động', 'giới thiệu', 'giới thiệu']);
    expect(p1.every((d) => d?.matchName !== DIP_BLACK)).toBe(true);
    // mạch hành động 3 clip rồi rẽ tĩnh → 1 dip-black
    const p2 = planTransitions(['bắn nhau', 'bắn nhau', 'hành động', 'diễn / tĩnh']);
    const dips = p2.filter((d) => d?.matchName === DIP_BLACK).length;
    expect(dips).toBe(1);
  });

  it('cap maxDipBlack — chọn mạch dài nhất', () => {
    // hai mạch hành động dài; cap=1 → chỉ 1 dip-black
    const labels = [
      'bắn', 'bắn', 'bắn', 'tĩnh', // run 3 → cand
      'bắn', 'bắn', 'bắn', 'bắn', 'tĩnh', // run 4 → cand (dài hơn)
    ];
    const p = planTransitions(labels, { maxDipBlack: 1 });
    expect(p.filter((d) => d?.matchName === DIP_BLACK).length).toBe(1);
  });

  it('chuỗi THẬT (sequence "60", 27 clip): ~2 transition, KHÔNG 4 fade-đen sai', () => {
    const real = [
      'giới thiệu vũ khí', 'giới thiệu vũ khí', 'hành động / di chuyển', 'giới thiệu vũ khí',
      'giới thiệu vũ khí', 'giới thiệu vũ khí', 'hài', 'giới thiệu vũ khí', 'giới thiệu vũ khí',
      'giới thiệu vũ khí', 'giới thiệu vũ khí', 'giới thiệu vũ khí', 'giới thiệu vũ khí',
      'hành động / di chuyển', 'giới thiệu vũ khí', 'giới thiệu vũ khí', 'giới thiệu vũ khí',
      'giới thiệu vũ khí', 'giới thiệu vũ khí', 'hành động / di chuyển', 'hành động / di chuyển',
      'giới thiệu vũ khí', 'hành động / di chuyển', 'bắn nhau', 'bắn nhau',
      'hành động / di chuyển', 'giới thiệu vũ khí',
    ];
    const p = planTransitions(real);
    const dips = p.filter((d) => d?.matchName === DIP_BLACK).length;
    const flashes = p.filter((d) => d?.matchName === DIP_WHITE).length;
    const total = p.filter(Boolean).length;
    // mạch [22,23,24,25]=4 (motion,combat,combat,motion) kết thúc → 1 dip-black
    expect(dips).toBe(1);
    // vào đấu súng 22→23 → 1 flash
    expect(flashes).toBe(1);
    // tổng ~2 (so với 4 fade-đen sai của rule cũ)
    expect(total).toBe(2);
    // dip-black đúng ở ranh giới 25 (kết mạch), flash ở 22 (vào đấu súng)
    expect(p[25]?.matchName).toBe(DIP_BLACK);
    expect(p[22]?.matchName).toBe(DIP_WHITE);
  });
});
