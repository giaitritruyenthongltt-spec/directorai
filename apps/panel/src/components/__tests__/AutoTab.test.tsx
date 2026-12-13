// @vitest-environment jsdom
/**
 * AutoTab — render smoke test. Tab Tự động ĐÃ rebuild thành timeline-driven (dựng
 * thô từ clip trên timeline): 6 việc rõ ràng + pipeline 1 nút, KHÔNG còn module
 * checklist / kế-hoạch-Gemini cũ. Mock ws-client (disconnected) + uxp-api để on-mount
 * effect (poll active sequence) không gọi gì thật. Khẳng định cấu trúc mới render.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';

const noop = (): void => undefined;
// Banner poll auto.seqGuard qua wsClient.call → mock trả null (không có Premiere trong jsdom).
vi.mock('../../bridge/ws-client.js', () => ({
  wsClient: {
    state: 'disconnected',
    onStateChange: (_l: unknown) => noop,
    call: vi.fn(async () => null),
  },
}));

import { render, screen, cleanup } from '@testing-library/react';
import { AutoTab } from '../AutoTab.js';

afterEach(cleanup);

describe('AutoTab (timeline-driven rebuild)', () => {
  it('renders header + active-sequence banner', () => {
    render(<AutoTab />);
    expect(screen.getByText(/Tự động — Dựng thô/)).toBeTruthy();
    expect(screen.getByText(/Đang thao tác trên:/)).toBeTruthy();
  });

  it('renders the 1-button pipeline section', () => {
    render(<AutoTab />);
    expect(screen.getByText(/Dựng thô tự động \(1 nút/)).toBeTruthy();
  });

  it('renders group A (build cut) + group B (decorate) sections', () => {
    render(<AutoTab />);
    // 🅰️ DỰNG: gộp lọc+tỉa+xếp thành 1 section
    expect(screen.getByText('🅰️ Dựng bản cắt (1 lượt)')).toBeTruthy();
    // 🅱️ TRANG TRÍ: giữ 3 việc lẻ (không phá hủy)
    expect(screen.getByText('🏷️ Đổi tên + đổ màu theo cảnh')).toBeTruthy();
    expect(screen.getByText('🎞️ Thêm chuyển cảnh')).toBeTruthy();
    // Phương án B — cân màu & đổ look tách thành 2 section độc lập
    expect(screen.getByText(/🎚️ Cân màu chuẩn/)).toBeTruthy();
    expect(screen.getByText(/🎨 Đổ look/)).toBeTruthy();
  });
});
