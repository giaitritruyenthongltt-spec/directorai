/**
 * color-timeline-probe — TEST FULL: phân tích cảnh trên timeline → đổ MÀU + ghi TÊN
 * từng clip theo loại → verify đọc-lại (tên khớp "i·loại", drift frame).
 *
 *   node tools/color-timeline-probe.mjs [gemini]
 *   gemini = 'g' để bật Gemini escalation khi phân tích (mặc định tắt cho nhanh).
 *
 * YÊU CẦU: Premiere mở, panel DirectorAI đã RELOAD (nạp applyTimelineColors mới),
 * timeline đã "Cắt cảnh trên sequence" (188 clip V1). Server WS :7778 đang chạy.
 * Màu trackItem KHÔNG đọc lại được qua API → màu phải xác nhận bằng MẮT trên timeline.
 */
import WebSocket from 'ws';

const useGemini = process.argv[2] === 'g';
const ws = new WebSocket('ws://127.0.0.1:7778');
let id = 1;
const call = (method, params = {}, t = 600_000) =>
  new Promise((res, rej) => {
    const my = id++;
    const to = setTimeout(() => {
      ws.off('message', h);
      rej(new Error(`timeout ${method}`));
    }, t);
    const h = (raw) => {
      let x;
      try {
        x = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (x.id !== my) return;
      ws.off('message', h);
      clearTimeout(to);
      x.error ? rej(new Error(JSON.stringify(x.error).slice(0, 200))) : res(x.result);
    };
    ws.on('message', h);
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: my, method, params }));
  });

await new Promise((r, j) => {
  ws.once('open', r);
  ws.once('error', j);
  setTimeout(() => j(new Error('connect timeout')), 10_000);
});

const t0 = Date.now();
console.log(`[1/3] Phân tích timeline (gemini=${useGemini})…`);
const an = await call('recut.analyzeTimeline', { useGemini });
const shots = an?.shots ?? [];
console.log(`  → ${shots.length} cảnh, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
if (!shots.length) {
  console.error('KHÔNG có cảnh — timeline trống? Hãy Cắt cảnh trước.');
  ws.close();
  process.exit(1);
}
// phân bố loại
const dist = {};
for (const s of shots) dist[s.label] = (dist[s.label] ?? 0) + 1;
console.log('  phân bố:', JSON.stringify(dist));

const labels = shots.map((s) => ({ label: s.label }));
console.log(`[2/3] Đổ màu + ghi tên ${labels.length} clip…`);
const t1 = Date.now();
const ap = await call('recut.applyTimelineColors', { labels });
console.log(`  → màu ${ap.colored}/${ap.total}, tên ${ap.named}/${ap.total}, drift ${ap.maxDriftSec}s, ${((Date.now() - t1) / 1000).toFixed(0)}s`);
if (ap.errors?.length) console.log('  LỖI:', ap.errors.slice(0, 5));

console.log('[3/3] Verify đọc-lại tên trên timeline…');
const seg = await call('recut.timelineSegments', {});
const names = (seg?.segments ?? []).map((s) => s.name);
// kỳ vọng tên = "i·loại" theo thứ tự
let nameOk = 0;
let mismatch = [];
for (let i = 0; i < labels.length; i++) {
  const exp = `${i + 1}·${labels[i].label}`;
  if (names[i] === exp) nameOk++;
  else if (mismatch.length < 6) mismatch.push(`#${i}: got "${names[i]}" ≠ "${exp}"`);
}

const pass =
  ap.colored === ap.total &&
  ap.named === ap.total &&
  ap.maxDriftSec <= 0.04 &&
  (ap.errors?.length ?? 0) === 0 &&
  nameOk === labels.length;

console.log('\n========== KẾT QUẢ ==========');
console.log(`Tổng clip:        ${ap.total}`);
console.log(`Đổ màu:           ${ap.colored}/${ap.total}`);
console.log(`Ghi tên:          ${ap.named}/${ap.total}`);
console.log(`Tên verify khớp:  ${nameOk}/${labels.length}`);
console.log(`Drift max:        ${ap.maxDriftSec}s (frame-exact nếu ≤0.04)`);
console.log(`Lỗi:              ${ap.errors?.length ?? 0}`);
if (mismatch.length) console.log('Tên lệch:', mismatch);
console.log(`Tổng thời gian:   ${((Date.now() - t0) / 1000).toFixed(0)}s`);
console.log(`\n${pass ? '✅ PASS 100% (lập trình). Còn lại: MẮT xác nhận màu trên timeline.' : '❌ CHƯA PASS — xem chi tiết trên.'}`);
console.log('=============================');
ws.close();
process.exit(pass ? 0 : 1);
