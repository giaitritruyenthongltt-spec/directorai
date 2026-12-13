/**
 * auto-pipeline-test — TỰ ĐỘNG dựng sequence test HỢP LỆ rồi chạy 5/5 bước pipeline.
 *
 *   node tools/auto-pipeline-test.mjs
 *
 * (0) _debug.makeTestSeq → tạo DIRECTORAI_TEST từ clip media THẬT ngắn nhất + active.
 * (1) recut.timelineSegments → xác nhận V1 có sourcePath THẬT (khác rỗng).
 * (2) recut.runPipeline {split,analyze,color,audio,antidup} → 5 bước.
 * (3) In từng bước ok/lỗi + xác nhận Premiere vẫn sống (WS còn trả lời).
 */
import WebSocket from 'ws';

const ws = new WebSocket('ws://127.0.0.1:7778');
let id = 1;
const call = (method, params = {}, t = 1_800_000) =>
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
      x.error ? rej(new Error(JSON.stringify(x.error).slice(0, 300))) : res(x.result);
    };
    ws.on('message', h);
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: my, method, params }));
  });

await new Promise((r, j) => {
  ws.once('open', r);
  ws.once('error', j);
  setTimeout(() => j(new Error('connect timeout')), 10_000);
});

const log = (...a) => console.log(...a);
const t0 = Date.now();

log('[0] _debug.makeTestSeq — dựng sequence test từ media THẬT…');
let mk;
try {
  mk = await call('_debug.makeTestSeq', {}, 120_000);
} catch (e) {
  log('  ❌ makeTestSeq lỗi:', e.message);
  ws.close();
  process.exit(1);
}
log('  →', JSON.stringify(mk));
if (mk?.error) {
  log('  ❌ Không dựng được test seq:', mk.error);
  ws.close();
  process.exit(1);
}

log('[1] recut.timelineSegments — xác nhận V1 có file media THẬT…');
const seg0 = await call('recut.timelineSegments', {}, 60_000);
const segs = seg0?.segments ?? [];
const withPath = segs.filter((s) => s.sourcePath && s.sourcePath.length > 0).length;
log(`  → ${segs.length} clip, ${withPath} có sourcePath. mẫu[0]=`, JSON.stringify(segs[0])?.slice(0, 160));
if (segs.length === 0 || withPath === 0) {
  log('  ❌ V1 vẫn KHÔNG có media path — không thể test analyze.');
  ws.close();
  process.exit(1);
}

log('[2] recut.runPipeline — 5 bước (split→analyze→color→audio→antidup)…');
let pipe;
try {
  pipe = await call(
    'recut.runPipeline',
    { split: true, analyze: true, color: true, audio: true, antidup: true },
    1_800_000
  );
} catch (e) {
  log('  ❌ runPipeline ném lỗi:', e.message);
  ws.close();
  process.exit(1);
}

log('\n========== KẾT QUẢ PIPELINE ==========');
const steps = pipe?.steps ?? [];
let okN = 0;
for (const s of steps) {
  const mark = s.ok ? '✅' : '❌';
  if (s.ok) okN++;
  log(`${mark} ${s.key ?? s.name ?? '?'} — ${s.ok ? 'OK' : 'LỖI: ' + (s.error ?? '?')}`);
}
log(`\nBước OK: ${okN}/${steps.length}`);

// Premiere còn sống?
log('[3] Xác nhận Premiere còn sống (recut.timelineSegments lại)…');
let alive = false;
try {
  const seg1 = await call('recut.timelineSegments', {}, 60_000);
  alive = !!seg1;
  log(`  → còn sống, ${seg1?.segments?.length ?? 0} clip.`);
} catch (e) {
  log('  ❌ Premiere/panel KHÔNG trả lời (có thể đã văng):', e.message);
}

const pass = okN === steps.length && steps.length >= 5 && alive;
log(`\n${pass ? '✅ PASS 5/5 — không văng.' : '❌ CHƯA PASS.'}`);
log(`Tổng thời gian: ${((Date.now() - t0) / 1000).toFixed(0)}s`);
log('======================================');
ws.close();
process.exit(pass ? 0 : 1);
