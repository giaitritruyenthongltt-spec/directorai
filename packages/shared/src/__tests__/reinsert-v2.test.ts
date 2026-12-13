import { describe, expect, it } from 'vitest';
import { sha256HexUtf8 } from '../reinsert-v2.js';

describe('UXP-safe SHA-256', () => {
  it.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['DirectorAI — dữ liệu UTF-8', '68333074a4fcc9397c155f5af67d88b514d8178e2bce96e5f42074a6a001a405'],
    ['Nerf 🎬 AI', 'dd2084e3c23ad5336f873c47f74155e43e2897daa4381af6e0f4d025e4318860'],
  ])('matches the standard digest for %#', (input, expected) => {
    expect(sha256HexUtf8(input)).toBe(expected);
  });
});
