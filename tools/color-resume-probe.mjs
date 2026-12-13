/**
 * color-resume-probe — CHẠY NỐT phần đổ-màu dở dang sau crash (resume).
 *
 *   node tools/color-resume-probe.mjs [startIndex]
 *   startIndex mặc định 170 (clip crash). Phân tích no-gemini (deterministic →
 *   nhãn khớp 0-169 đã áp), rồi đổ màu+tên CHỈ từ startIndex tới hết, CÓ NHỊP NGHỈ
 *   (delayMs 60 + batchPause 300ms/12 clip) chống crash. Verify tên + drift.
 */
import WebSocket from 'ws';

const startIndex = process.argv[2] != null ? Number(process.argv[2]) : 170;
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
console.log(`[1/3] Phân tích timeline (no-gemini, lấy nhãn khớp)…`);
const an = await call('recut.analyzeTimeline', { useGemini: false });
const shots = an?.shots ?? [];
console.log(`  → ${shots.length} cảnh, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
if (!shots.length) {
  console.error('KHÔNG có cảnh.');
  ws.close();
  process.exit(1);
}
const labels = shots.map((s) => ({ label: s.label }));

console.log(`[2/3] Đổ màu + ghi tên CLIP ${startIndex}→${labels.length - 1} (có nhịp nghỉ)…`);
const t1 = Date.now();
const ap = await call('recut.applyTimelineColors', {
  labels,
  opts: { startIndex, delayMs: 60, batchSize: 12, batchPauseMs: 300 },
});
console.log(
  `  → màu ${ap.colored}, tên ${ap.named}, lastIndex ${ap.lastIndex}/${ap.total - 1}, drift ${ap.maxDriftSec}s, ${((Date.now() - t1) / 1000).toFixed(0)}s`
);
if (ap.errors?.length) console.log('  LỖI:', ap.errors.slice(0, 5));

console.log('[3/3] Verify đọc-lại TOÀN BỘ tên (188 clip)…');
const seg = await call('recut.timelineSegments', {});
const names = (seg?.segments ?? []).map((s) => s.name);
let nameOk = 0;
const mismatch = [];
for (let i = 0; i < labels.length; i++) {
  // 0..startIndex-1 đã áp trước đó (run cũ) → chỉ cần khớp dạng "i·..."; từ startIndex khớp đúng nhãn mới
  const ok =
    i < startIndex ? /^\d+·/.test(names[i] || '') : names[i] === `${i + 1}·${labels[i].label}`;
  if (ok) nameOk++;
  else if (mismatch.length < 8) mismatch.push(`#${i}: "${names[i]}"`);
}
const allNamed = names.every((nm) => /^\d+·/.test(nm || ''));

const pass =
  ap.lastIndex === ap.total - 1 &&
  (ap.errors?.length ?? 0) === 0 &&
  ap.maxDriftSec <= 0.04 &&
  allNamed;

console.log('\n========== KẾT QUẢ ==========');
console.log(`Tổng clip:            ${ap.total}`);
console.log(`Đổ màu lần này:       ${ap.colored} (clip ${startIndex}→${ap.lastIndex})`);
console.log(`Ghi tên lần này:      ${ap.named}`);
console.log(`Tất cả 188 có tên:    ${allNamed ? 'CÓ' : 'KHÔNG'}`);
console.log(`Tên verify khớp:      ${nameOk}/${labels.length}`);
console.log(`Drift max:            ${ap.maxDriftSec}s`);
console.log(`Lỗi:                  ${ap.errors?.length ?? 0}`);
if (mismatch.length) console.log('Tên lệch:', mismatch);
console.log(`Thời gian:            ${((Date.now() - t0) / 1000).toFixed(0)}s`);
console.log(`\n${pass ? '✅ HOÀN TẤT — không crash. Còn lại: MẮT xác nhận màu trên timeline.' : '❌ CHƯA xong — xem chi tiết.'}`);
console.log('=============================');
ws.close();
process.exit(pass ? 0 : 1);
