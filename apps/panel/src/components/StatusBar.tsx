import React, { useEffect, useState } from 'react';
import type { ConnectionState } from '../bridge/ws-client.js';
import { wsClient } from '../bridge/ws-client.js';
import { isInUXP, readActiveContext } from '../bridge/uxp-api.js';
import { Icon } from './Icon.js';
import './StatusBar.css';

interface Props {
  connState: ConnectionState;
}

interface ActiveContextView {
  project: string;
  projectPath: string;
  sequence: string;
  sequenceId: string;
}

interface ControlStatusView {
  serverRuntime?: { channel?: string; sourceCommit?: string };
  panelRuntime?: { channel?: string; sourceCommit?: string };
}

const emptyContext: ActiveContextView = {
  project: '—',
  projectPath: '',
  sequence: '—',
  sequenceId: '',
};

function shortIdentity(value: string, length = 8): string {
  return value ? value.slice(0, length) : '—';
}

/**
 * Thanh trạng thái — lấy tên dự án + sequence từ MÁY CHỦ qua WS (không
 * gọi UXP trực tiếp, vì Premiere 26 trả về Promise nên gọi sync sẽ luôn
 * cho "No project"). Cập nhật mỗi 3 giây khi đã kết nối.
 */
export function StatusBar({ connState }: Props): React.ReactElement {
  const [context, setContext] = useState<ActiveContextView>(emptyContext);
  const [runtime, setRuntime] = useState<{ channel: string; commit: string }>({
    channel: '—',
    commit: '',
  });

  useEffect(() => {
    if (connState !== 'connected') {
      setContext(emptyContext);
      setRuntime({ channel: '—', commit: '' });
      return;
    }
    let alive = true;
    let latestPoll = 0;
    const poll = async (): Promise<void> => {
      const pollId = ++latestPoll;
      const isCurrent = (): boolean => alive && pollId === latestPoll;
      // D5 — Trong UXP: đọc THẲNG active project/sequence từ panel (server
      // không tự-forward về chính panel đang hỏi → trước đây rơi "mock").
      if (isInUXP) {
        const ctx = await readActiveContext();
        if (ctx && isCurrent()) {
          setContext(ctx);
        }
      } else {
        try {
          const seq = await wsClient.call<{ id?: string; name?: string } | null>(
            'project.getActiveSequence'
          );
          const proj = await wsClient.call<{
            path?: string;
            metadata?: { name?: string };
          }>('project.get');
          if (isCurrent()) {
            setContext({
              project: proj?.metadata?.name ?? 'Chưa có dự án',
              projectPath: String(proj?.path ?? ''),
              sequence: seq?.name ?? 'Chưa có sequence',
              sequenceId: String(seq?.id ?? ''),
            });
          }
        } catch {
          if (isCurrent()) setContext(emptyContext);
        }
      }
      try {
        const status = await wsClient.call<ControlStatusView>('_control.status');
        const server = status.serverRuntime;
        const panel = status.panelRuntime;
        const match =
          server?.channel &&
          panel?.channel === server.channel &&
          server?.sourceCommit &&
          panel?.sourceCommit === server.sourceCommit;
        if (isCurrent()) {
          setRuntime({
            channel: match ? String(server.channel) : 'mismatch',
            commit: match ? String(server.sourceCommit) : '',
          });
        }
      } catch {
        if (isCurrent()) setRuntime({ channel: '—', commit: '' });
      }
    };
    void poll();
    const t = setInterval(() => void poll(), 3000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [connState]);

  const connLabel =
    connState === 'connected' ? 'sẵn sàng' : connState === 'connecting' ? 'đang kết nối' : 'ngắt';

  return (
    <div className="status-bar">
      <span className="status-item">
        <Icon name={isInUXP ? 'zap' : 'layers'} size={12} /> {isInUXP ? 'Premiere' : 'Giả lập'}
      </span>
      <span className="status-sep">|</span>
      <span className="status-item" title="Dự án đang mở">
        <Icon name="folder" size={12} /> {context.project}
      </span>
      <span className="status-sep">|</span>
      <span
        className="status-item"
        title={`Project: ${context.projectPath || context.project}\nSequence GUID: ${context.sequenceId || '—'}`}
      >
        <Icon name="film" size={12} /> {context.sequence} [{shortIdentity(context.sequenceId)}]
      </span>
      <span className="status-sep">|</span>
      <span
        className="status-item"
        title={`Runtime fingerprint: ${runtime.channel}/${runtime.commit || '—'}`}
      >
        {runtime.channel}/{shortIdentity(runtime.commit, 7)}
      </span>
      <span className="status-sep">|</span>
      <span className="status-item" style={{ opacity: 0.6 }}>
        {connLabel}
      </span>
    </div>
  );
}
