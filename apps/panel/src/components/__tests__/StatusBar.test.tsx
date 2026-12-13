// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { readActiveContext, call } = vi.hoisted(() => ({
  readActiveContext: vi.fn(),
  call: vi.fn(async (method: string) => {
    if (method === '_control.status') {
      return {
        serverRuntime: {
          channel: 'dev-d',
          sourceCommit: '8b53de54e56c0a477bc9eb3255509f8837870fbd',
        },
        panelRuntime: {
          channel: 'dev-d',
          sourceCommit: '8b53de54e56c0a477bc9eb3255509f8837870fbd',
        },
      };
    }
    throw new Error(`Unexpected method: ${method}`);
  }),
}));

vi.mock('../../bridge/uxp-api.js', () => ({
  isInUXP: true,
  readActiveContext,
}));

vi.mock('../../bridge/ws-client.js', () => ({
  wsClient: { call },
}));

import { StatusBar } from '../StatusBar.js';

const oldContext = {
  project: 'Anh Thang 2026.prproj',
  projectPath: 'D:\\old\\Anh Thang 2026.prproj',
  sequence: 'Sequence 13',
  sequenceId: 'old-sequence-guid',
};

const cleanContext = {
  project: 'I021_CLEAN_BASELINE_v001.prproj',
  projectPath: 'D:\\jobs\\I021_CLEAN_BASELINE_v001.prproj',
  sequence: 'DIRECTORAI I021 CLEAN BASELINE',
  sequenceId: '49c4e6fb-80e5-4e55-ab55-f86135cbc90b',
};

beforeEach(() => {
  vi.useFakeTimers();
  readActiveContext.mockReset();
  call.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('StatusBar active context', () => {
  it('refreshes an externally changed sequence and shows GUID plus runtime fingerprint', async () => {
    readActiveContext.mockResolvedValueOnce(oldContext).mockResolvedValue(cleanContext);
    render(<StatusBar connState="connected" />);

    await act(async () => undefined);
    expect(screen.getByText(/Sequence 13 \[old-sequ\]/)).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    expect(screen.getByText(/DIRECTORAI I021 CLEAN BASELINE \[49c4e6fb\]/)).toBeTruthy();
    expect(screen.getByText('dev-d/8b53de5')).toBeTruthy();
  });

  it('does not let an older overlapping poll overwrite the latest context', async () => {
    let resolveOld: ((value: typeof oldContext) => void) | undefined;
    readActiveContext
      .mockImplementationOnce(
        () => new Promise<typeof oldContext>((resolve) => { resolveOld = resolve; })
      )
      .mockResolvedValue(cleanContext);

    render(<StatusBar connState="connected" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.getByText(/DIRECTORAI I021 CLEAN BASELINE \[49c4e6fb\]/)).toBeTruthy();

    await act(async () => {
      resolveOld?.(oldContext);
      await Promise.resolve();
    });
    expect(screen.queryByText(/Sequence 13 \[old-sequ\]/)).toBeNull();
    expect(screen.getByText(/DIRECTORAI I021 CLEAN BASELINE \[49c4e6fb\]/)).toBeTruthy();
  });
});
