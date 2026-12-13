// @vitest-environment jsdom
/**
 * WorkflowDiagram — component test (Phase 6.6b). Covers the P5b parameterization:
 * custom steps/title, collapse toggle, defaultCollapsed, and the DirectorTab
 * backward-compat default (no props => 4-step "Sơ đồ vận hành").
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { WorkflowDiagram, type Step } from '../WorkflowDiagram.js';

afterEach(cleanup);

const STEPS: readonly Step[] = [
  { icon: 'film', title: 'B1 Nguồn', desc: 'lấy clip' },
  { icon: 'sparkles', title: 'B2 Việc', desc: 'chọn module' },
  { icon: 'eye', title: 'B3 Xem', desc: 'mô phỏng' },
];

describe('WorkflowDiagram', () => {
  it('renders custom title + every step when expanded', () => {
    render(<WorkflowDiagram steps={STEPS} title="Cách dùng" />);
    expect(screen.getByText('Cách dùng')).toBeTruthy();
    for (const s of STEPS) {
      expect(screen.getByText(s.title)).toBeTruthy();
      expect(screen.getByText(s.desc)).toBeTruthy();
    }
  });

  it('collapses and re-expands when the header is clicked', () => {
    render(<WorkflowDiagram steps={STEPS} title="Cách dùng" defaultCollapsed={false} />);
    expect(screen.getByText('B1 Nguồn')).toBeTruthy();
    const header = screen.getByRole('button', { name: /Cách dùng/i });
    fireEvent.click(header); // collapse
    expect(screen.queryByText('B1 Nguồn')).toBeNull();
    fireEvent.click(header); // expand again
    expect(screen.getByText('B1 Nguồn')).toBeTruthy();
  });

  it('honors defaultCollapsed (steps hidden initially)', () => {
    render(<WorkflowDiagram steps={STEPS} defaultCollapsed />);
    expect(screen.queryByText('B1 Nguồn')).toBeNull();
  });

  it('falls back to the default director flow when no steps given (DirectorTab compat)', () => {
    render(<WorkflowDiagram />);
    expect(screen.getByText('Sơ đồ vận hành')).toBeTruthy();
    expect(screen.getByText('1. Mô tả')).toBeTruthy();
    expect(screen.getByText('4. AI thực thi')).toBeTruthy();
  });
});
