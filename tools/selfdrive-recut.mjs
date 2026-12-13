/**
 * SELF-DRIVE runner — tự chạy pipeline "Tách & Tái dựng" qua WebSocket RPC :7778,
 * KHÔNG cần người dùng click panel. Đọc kết quả + ops.log để chẩn đoán.
 *
 * An toàn: chỉ GỌI method có sẵn (recut.*). Panel UXP thật trong Premiere thực thi.
 * Yêu cầu: Premiere + project đã mở, panel DirectorAI đã đăng ký với server.
 *
 * Cách chạy:  node tools/selfdrive-recut.mjs <mode> [window]
 *   status              = tra _control.status (xem panel có sống).
 *   analyze             = gọi recut.analyzeTimeline (LOCAL mode) — lấy nhãn cảnh.
 *   apply               = analyze rồi applyTimelineColors cho CẢ timeline.
 *   apply 20            = analyze rồi apply cho 20 clip đầu (cửa sổ thử an toàn).
 */
import WebSocket from 'ws';
import { readFileSync, existsSync } from 'node:fs';
import os from 'node:os';

const URL = 'ws://127.0.0.1:7778';
const MODE = process.argv[2] ?? 'status';
const WINDOW = parseInt(process.argv[3] ?? '0', 10) || 0;

function opsLogPath() { const home = process.env.USERPROFILE || os.homedir(); return `${home}\\.directorai\\ops.log`; }

function call(ws, id, method, params = {}, timeoutMs = 300_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${method} timeout sau ${timeoutMs/1000}s`)), timeoutMs);
    const handler = (raw) => {
      let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.id !== id) {
        if (msg.method && /progress|status/i.test(msg.method)) console.log('  [stream]', JSON.stringify(msg.params ?? msg.result ?? '').slice(0, 240));
        return;
      }
      ws.off('message', handler); clearTimeout(timer);
      if (msg.error) reject(new Error(msg.error.message ?? 'RPC error')); else resolve(msg.result);
    };
    ws.on('message', handler);
    ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  });
}

function tailOpsLog(n = 15) {
  const p = opsLogPath();
  if (!existsSync(p)) return '(ops.log không tồn tại: ' + p + ')';
  return readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).slice(-n).join('\n');
}

function extractShots(res) {
  // analyzeTimeline trả về shot list — thử nhiều dạng bọc.
  if (Array.isArray(res)) return res;
  if (res && Array.isArray(res.shots)) return res.shots;
  if (res && Array.isArray(res.segments)) return res.segments;
  if (res && Array.isArray(res.timelineSegments)) return res.timelineSegments;
  return null;
}

const ws = new WebSocket(URL); let idc = 1;
ws.on('open', async () => {
  console.log('[OK] Đã nối ' + URL);
  try {
    const st = await call(ws, idc++, '_control.status', {}, 8_000);
    console.log('\n=== _control.status ===');
    console.log(JSON.stringify(st, null, 2));
    if (!(st?.panelConnected)) { console.log('\n[!] PANEL KHÔNG ĐĂNG KÝ — không chạy được.'); ws.close(); process.exit(2); }

    if (MODE === 'status') { console.log('\n[done status]'); ws.close(); process.exit(0); }

    // 1. Analyze (LOCAL mode, không cần Gemini API key)
    console.log('\n=== recut.analyzeTimeline (local) — đang phân tích cảnh ===');
    const an = await call(ws, idc++, 'recut.analyzeTimeline', { useAudio: false, useGemini: false, geminiMode: 'local' }, 300_000);
    const shots = extractShots(an);
    if (!shots || shots.length === 0) {
      console.log('\n[!] analyzeTimeline KHÔNG trả shot list. Raw result:');
      console.log(JSON.stringify(an, null, 2).slice(0, 3000));
      ws.close(); process.exit(4);
    }
    console.log('\n[OK] Số cảnh/clip phân tích được: ' + shots.length);
    if (MODE === 'analyze') {
      console.log('Mẫu 5 clip đầu:');
      console.log(JSON.stringify(shots.slice(0, 5), null, 2));
      ws.close(); process.exit(0);
    }

    // 2. Apply — cả timeline hoặc cửa sổ WINDOW clip đầu
    const labels = shots.map((s) => ({ label: s.label ?? s.type ?? '' }));
    const endIdx = WINDOW > 0 ? Math.min(WINDOW, labels.length) : labels.length;
    console.log('\n=== recut.applyTimelineColors (' + labels.length + ' labels' + (WINDOW>0?', window=0..'+endIdx:'') + ') ===');
    const t0 = Date.now();
    try {
      const res = await call(ws, idc++, 'recut.applyTimelineColors', { labels, opts: { startIndex: 0, endIndex: endIdx } }, 900_000);
      console.log('\n[KQ] applyTimelineColors sau ' + ((Date.now()-t0)/1000).toFixed(1) + 's:');
      console.log(JSON.stringify(res, null, 2));
    } catch (e) { console.log('\n[LỖI RPC] ' + e.message); }

    await new Promise(r => setTimeout(r, 1500));
    console.log('\n=== OPS.LOG (cuối) ===');
    console.log(tailOpsLog(20));
    ws.close(); process.exit(0);
  } catch (e) { console.error('[FATAL]', e.message); try{ws.close();}catch{} process.exit(1); }
});
ws.on('error', (e) => { console.error('[WS ERROR]', e.message); process.exit(3); });
