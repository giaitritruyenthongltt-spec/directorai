// @vitest-environment jsdom
/**
 * ColorLookPicker — render + interaction (Phase 6.6b). Controlled component:
 * 12 look gallery + auto-checkbox + intensity. Test selection, auto-disable, slider.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ColorLookPicker, LOOKS, type ColorLookValue } from '../ColorLookPicker.js';

afterEach(cleanup);

const base: ColorLookValue = { look: 'teal_orange', intensity: 60, auto: false };

describe('ColorLookPicker', () => {
  it('LOOKS có 12 mẫu khớp effect-library', () => {
    expect(LOOKS).toHaveLength(12);
    expect(LOOKS.map((l) => l.id)).toContain('teal_orange');
  });

  it('render 12 nút look + chọn 1 look gọi onChange', () => {
    const onChange = vi.fn();
    render(<ColorLookPicker value={base} onChange={onChange} />);
    const looks = screen.getAllByRole('button');
    expect(looks).toHaveLength(12);
    fireEvent.click(screen.getByText('Hoàng hôn'));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ look: 'sunset_glow' }));
  });

  it('bật "Tự động theo cảnh" → vô hiệu hoá các nút look', () => {
    const onChange = vi.fn();
    const { rerender } = render(<ColorLookPicker value={base} onChange={onChange} />);
    const checkbox = screen.getByRole('checkbox');
    expect(screen.getAllByRole('button')[0]!.hasAttribute('disabled')).toBe(false);
    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ auto: true }));
    rerender(<ColorLookPicker value={{ ...base, auto: true }} onChange={onChange} />);
    expect(screen.getAllByRole('button')[0]!.hasAttribute('disabled')).toBe(true);
  });

  it('kéo cường độ gọi onChange với intensity mới', () => {
    const onChange = vi.fn();
    render(<ColorLookPicker value={base} onChange={onChange} />);
    fireEvent.change(screen.getByRole('slider'), { target: { value: '85' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ intensity: 85 }));
  });
});
