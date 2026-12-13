/**
 * color-full-probe — FULL-GEMINI + đổ màu windowed (test Task 1+2 cùng lúc).
 *
 *   node tools/color-full-probe.mjs
 *
 * (1) analyzeTimeline gemini_mode='full' → nhãn chuẩn (sửa CLIP tự-tin-sai).
 * (2) applyTimelineColors {labels} KHÔNG opts → server TỰ CHIA CỬA SỔ 40 clip
 *     (chống crash tích lũy). (3) verify tên 188/188 + drift + phân bố cải thiện.
 */
import WebSocket from 'ws';

const ws = new WebSocket('ws://127.0.0.1:7778');
let id = 1;
const call = (method, params = {}, t = 900_000) =>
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
console.log('[1/3] Phân tích timeline FULL-GEMINI…');
const an = await call('recut.analyzeTimeline', { geminiMode: 'full' });
const shots = an?.shots ?? [];
console.log(`  → ${shots.length} cảnh, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
if (!shots.length) {
  console.error('KHÔNG có cảnh.');
  ws.close();
  process.exit(1);
}
const gem = shots.filter((s) => s.source === 'gemini').length;
const dist = {};
for (const s of shots) dist[s.label] = (dist[s.label] ?? 0) + 1;
console.log(`  nguồn gemini: ${gem}/${shots.length}`);
console.log('  phân bố:', JSON.stringify(dist));

const labels = shots.map((s) => ({ label: s.label }));
console.log(`[2/3] Đổ màu + ghi tên ${labels.length} clip (windowed 40)…`);
const t1 = Date.now();
const ap = await call('recut.applyTimelineColors', { labels });
console.log(
  `  → màu ${ap.colored}, tên ${ap.named}, lastIndex ${ap.lastIndex}/${(ap.total ?? 0) - 1}, drift ${ap.maxDriftSec}s, ${((Date.now() - t1) / 1000).toFixed(0)}s`
);
if (ap.errors?.length) console.log('  LỖI:', ap.errors.slice(0, 5));

console.log('[3/3] Verify đọc-lại tên…');
const seg = await call('recut.timelineSegments', {});
const names = (seg?.segments ?? []).map((s) => s.name);
let nameOk = 0;
const mismatch = [];
for (let i = 0; i < labels.length; i++) {
  if (names[i] === `${i + 1}·${labels[i].label}`) nameOk++;
  else if (mismatch.length < 8) mismatch.push(`#${i}: "${names[i]}" ≠ "${i + 1}·${labels[i].label}"`);
}

const pass =
  ap.lastIndex === (ap.total ?? 0) - 1 &&
  (ap.errors?.length ?? 0) === 0 &&
  ap.maxDriftSec <= 0.04 &&
  nameOk === labels.length;

console.log('\n========== KẾT QUẢ FULL-GEMINI ==========');
console.log(`Tổng clip:        ${ap.total}`);
console.log(`Nhãn từ Gemini:   ${gem}/${shots.length}`);
console.log(`Đổ màu:           ${ap.colored}`);
console.log(`Ghi tên:          ${ap.named}`);
console.log(`Tên verify khớp:  ${nameOk}/${labels.length}`);
console.log(`Drift max:        ${ap.maxDriftSec}s`);
console.log(`Lỗi:              ${ap.errors?.length ?? 0}`);
if (mismatch.length) console.log('Tên lệch:', mismatch);
console.log(`Phân bố:          ${JSON.stringify(dist)}`);
console.log(`Tổng thời gian:   ${((Date.now() - t0) / 1000).toFixed(0)}s`);
console.log(`\n${pass ? '✅ PASS — full-gemini + windowed, không crash. Xác nhận màu bằng mắt.' : '❌ CHƯA PASS.'}`);
console.log('=========================================');
ws.close();
process.exit(pass ? 0 : 1);
