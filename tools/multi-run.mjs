/**
 * multi-run — chạy pipeline 5 bước N lần (mỗi lần dựng sequence test MỚI từ media thật).
 * Mục tiêu: bằng chứng THỐNG KÊ cho crash NGẮT QUÃNG — pass nhiều lần > pass 1 lần.
 *   node tools/multi-run.mjs 2
 */
import WebSocket from 'ws';
const RUNS = Math.max(1, parseInt(process.argv[2] ?? '2', 10));
const ws = new WebSocket('ws://127.0.0.1:7778');
let id = 1;
const call = (m, p = {}, t = 2_400_000) =>
  new Promise((res, rej) => {
    const my = id++;
    const to = setTimeout(() => {
      ws.off('message', h);
      rej(new Error('timeout ' + m));
    }, t);
    const h = (r) => {
      let x;
      try {
        x = JSON.parse(r.toString());
      } catch {
        return;
      }
      if (x.id !== my) return;
      ws.off('message', h);
      clearTimeout(to);
      x.error ? rej(new Error(JSON.stringify(x.error).slice(0, 400))) : res(x.result);
    };
    ws.on('message', h);
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: my, method: m, params: p }));
  });
await new Promise((r, j) => {
  ws.once('open', r);
  ws.once('error', j);
  setTimeout(() => j(new Error('conn')), 8000);
});
const results = [];
for (let run = 1; run <= RUNS; run++) {
  const t0 = Date.now();
  const tag = `LẦN ${run}/${RUNS}`;
  console.log(`\n===== ${tag} — dựng sequence test mới =====`);
  let mk;
  try {
    mk = await call('_debug.makeTestSeq', {}, 120_000);
  } catch (e) {
    console.log(`${tag} ❌ makeTestSeq: ${e.message}`);
    results.push({ run, ok: false, where: 'makeTestSeq' });
    continue;
  }
  if (mk?.error) {
    console.log(`${tag} ❌ makeTestSeq: ${mk.error}`);
    results.push({ run, ok: false, where: 'makeTestSeq' });
    continue;
  }
  console.log(`${tag} seq=${mk.createdSeq} media=${(mk.mediaName ?? '').slice(0, 40)}`);
  let pipe;
  try {
    pipe = await call(
      'recut.runPipeline',
      { split: true, analyze: true, color: true, audio: true, antidup: true },
      2_400_000
    );
  } catch (e) {
    console.log(`${tag} ❌ runPipeline ném: ${e.message}`);
    results.push({ run, ok: false, where: 'runPipeline' });
    continue;
  }
  const steps = pipe?.steps ?? [];
  let okN = 0;
  for (const s of steps) {
    if (s.ok) okN++;
    console.log(`  ${s.ok ? '✅' : '❌'} ${s.step}${s.ok ? ' — ' + (s.detail ?? '') : ' — LỖI: ' + (s.detail ?? '?')}`);
  }
  let alive = false;
  try {
    const s1 = await call('recut.timelineSegments', {}, 60_000);
    alive = !!s1;
    console.log(`  Premiere còn sống — ${s1?.segments?.length} clip.`);
  } catch (e) {
    console.log(`  ❌ KHÔNG trả lời (có thể văng): ${e.message}`);
  }
  const pass = okN === steps.length && steps.length >= 5 && alive;
  console.log(`${tag} ${pass ? '✅ PASS 5/5' : '❌ FAIL'} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  results.push({ run, ok: pass, okN, total: steps.length, alive });
}
const passed = results.filter((r) => r.ok).length;
console.log(`\n========== TỔNG: ${passed}/${RUNS} lần PASS 5/5, không văng ==========`);
ws.close();
process.exit(passed === RUNS ? 0 : 1);
