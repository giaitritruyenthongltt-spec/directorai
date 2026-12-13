// @vitest-environment jsdom
/**
 * HelpButton — render + toggle (Phase 6.6b). "?" mở/đóng popover hướng dẫn;
 * click chặn bubble (để không toggle <label> bao ngoài). Test mở/đóng + nội dung.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { HelpButton } from '../HelpButton.js';

afterEach(cleanup);

describe('HelpButton', () => {
  it('popover ẩn ban đầu; click "?" hiện title + lines + example', () => {
    render(
      <HelpButton title="Chế độ Tự động" lines={['Dòng 1', 'Dòng 2']} example="vd minh hoạ" />
    );
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Hướng dẫn: Chế độ Tự động/ }));
    expect(screen.getByRole('tooltip')).toBeTruthy();
    expect(screen.getByText('Dòng 1')).toBeTruthy();
    expect(screen.getByText('Dòng 2')).toBeTruthy();
    expect(screen.getByText(/vd minh hoạ/)).toBeTruthy();
  });

  it('bấm "Đã hiểu" đóng popover', () => {
    render(<HelpButton title="X" lines={['a']} />);
    fireEvent.click(screen.getByRole('button', { name: /Hướng dẫn: X/ }));
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.click(screen.getByText('Đã hiểu'));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('không có example → không render khối Ví dụ', () => {
    render(<HelpButton title="Y" lines={['chỉ có dòng']} />);
    fireEvent.click(screen.getByRole('button', { name: /Hướng dẫn: Y/ }));
    expect(screen.queryByText(/Ví dụ:/)).toBeNull();
  });
});
