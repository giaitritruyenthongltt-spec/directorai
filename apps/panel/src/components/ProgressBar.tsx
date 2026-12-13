/**
 * HUD tiến độ op DÀI (non-modal). Subscribe wsClient.onProgress, theo dõi op
 * đang chạy gần nhất → hiện TÊN VIỆT + nhãn pha + %/indeterminate + ELAPSED +
 * nút Hủy. Khi xong → flash xanh "✓" tự ẩn; Hủy → "đã hủy" tự ẩn; LỖI → đỏ,
 * GIỮ lại + nút Đóng (để đọc lỗi). Idle = render rỗng (0 overhead).
 *
 * Dùng CHUNG cho mọi op server bọc ProgressBus (analyze/đổ-màu/cắt SED/Demucs/
 * dựng-plan) — KHÔNG bar riêng từng tab (chống trùng).
 */
import React, { useEffect, useState } from 'react';
import { wsClient } from '../bridge/ws-client.js';
import type { ProgressEvent } from '@directorai/shared';
import './ProgressBar.css';

// method → tên thân thiện (tiếng Việt). Thiếu thì hiện method thô.
const OP_NAMES: Record<string, string> = {
  'recut.analyzeTimeline': 'Phân tích cảnh quay',
  'recut.applyTimelineColors': 'Đổ màu + ghi tên',
  'recut.splitInPlace': 'Cắt cảnh trên sequence',
  'context.buildEditPlan': 'Dựng kế hoạch (AI)',
  'recut.runPipeline': 'Pipeline chống trùng',
  'auto.runRough': 'Dựng thô tự động',
  'auto.filterBad': 'Lọc clip kém',
  'auto.trimDead': 'Tỉa phần thừa',
  'auto.reorderByStory': 'Xếp cốt truyện',
  'auto.renameByScene': 'Đổi tên cảnh',
  'auto.transitions': 'Thêm chuyển cảnh',
  'auto.colorByScene': 'Sửa màu',
};

type Status = 'running' | 'completed' | 'cancelled' | 'error';

interface ActiveOp {
  readonly opId: string;
  readonly method: string;
  readonly total?: number;
  readonly done: number;
  readonly label?: string;
  readonly startedAt: number;
  readonly status: Status;
  readonly error?: string;
}

function reduceEvent(prev: ActiveOp | null, evt: ProgressEvent): ActiveOp | null {
  switch (evt.kind) {
    case 'start':
      return {
        opId: evt.opId,
        method: evt.method,
        total: evt.total,
        done: 0,
        startedAt: evt.startedAt,
        status: 'running',
      };
    case 'update':
      if (!prev || prev.opId !== evt.opId) return prev;
      return {
        ...prev,
        done: evt.done,
        total: evt.total ?? prev.total,
        label: evt.label ?? prev.label,
      };
    case 'end':
      if (!prev || prev.opId !== evt.opId) return prev;
      return { ...prev, status: evt.status, error: evt.error };
  }
}

export function ProgressBar(): React.ReactElement | null {
  const [op, setOp] = useState<ActiveOp | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [nowTick, setNowTick] = useState(0); // ép re-render mỗi giây cho elapsed

  useEffect(() => {
    const unsub = wsClient.onProgress((evt) => setOp((prev) => reduceEvent(prev, evt)));
    return unsub;
  }, []);

  // Đồng hồ elapsed: chỉ chạy khi đang running.
  useEffect(() => {
    if (op?.status !== 'running') return;
    const id = setInterval(() => setNowTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [op?.status, op?.opId]);

  // Tự ẩn khi xong/hủy (giữ flash ~1.8s). LỖI thì GIỮ tới khi user Đóng.
  useEffect(() => {
    if (!op || op.status === 'running' || op.status === 'error') return;
    const id = setTimeout(() => setOp(null), 1800);
    return () => clearTimeout(id);
  }, [op?.status, op?.opId]);

  if (!op) return null;
  void nowTick; // dùng để re-render elapsed

  const friendly = OP_NAMES[op.method] ?? op.method;
  const pct =
    op.total && op.total > 0 ? Math.min(100, Math.round((op.done / op.total) * 100)) : null;
  const elapsed = Math.max(0, Math.round((Date.now() - op.startedAt) / 1000));
  const elapsedStr = elapsed >= 60 ? `${Math.floor(elapsed / 60)}p${elapsed % 60}s` : `${elapsed}s`;

  const onCancel = async (): Promise<void> => {
    if (cancelling) return;
    setCancelling(true);
    try {
      await wsClient.cancelOp(op.opId);
    } catch {
      /* lỗi hủy nuốt — chi tiết ở chat log */
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div className={`progress-bar status-${op.status}`}>
      <div className="progress-meta">
        <span className="progress-method">
          {op.status === 'completed' ? '✓ ' : op.status === 'error' ? '✕ ' : ''}
          {friendly}
        </span>
        {op.status === 'error' ? (
          <span className="progress-label" title={op.error}>
            Lỗi: {op.error ?? 'không rõ'}
          </span>
        ) : (
          op.label && <span className="progress-label">{op.label}</span>
        )}
        <span className="progress-pct">
          {op.status === 'running' && pct !== null
            ? `${pct}% · ${elapsedStr}`
            : op.status === 'running'
              ? `${op.done > 0 ? op.done + ' · ' : ''}${elapsedStr}`
              : op.status === 'completed'
                ? 'Xong'
                : op.status === 'cancelled'
                  ? 'Đã hủy'
                  : ''}
        </span>
      </div>
      {op.status !== 'error' && (
        <div className="progress-track">
          <div
            className={`progress-fill ${op.status === 'running' && pct === null ? 'indeterminate' : ''}`}
            style={pct !== null ? { width: `${op.status === 'completed' ? 100 : pct}%` } : undefined}
          />
        </div>
      )}
      {op.status === 'running' ? (
        <button
          type="button"
          className="progress-cancel"
          onClick={() => void onCancel()}
          disabled={cancelling}
        >
          {cancelling ? '…' : 'Hủy'}
        </button>
      ) : op.status === 'error' ? (
        <button type="button" className="progress-cancel" onClick={() => setOp(null)}>
          Đóng
        </button>
      ) : null}
    </div>
  );
}
