/**
 * run-pipe — chạy 5 bước recut.runPipeline trên sequence ĐANG active (DIRECTORAI_TEST).
 * In từng bước + xác nhận Premiere còn sống sau cùng. Chạy nền, log ra stdout.
 */
import WebSocket from 'ws';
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
const t0 = Date.now();
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;
console.log(`[${stamp()}] seg trước split…`);
const s0 = await call('recut.timelineSegments', {}, 60_000);
console.log(`  V1=${s0?.segments?.length} clip, path[0]=${(s0?.segments?.[0]?.sourcePath ?? '').slice(-40)}`);
console.log(`[${stamp()}] runPipeline 5 bước…`);
let pipe;
try {
  pipe = await call('recut.runPipeline', { split: true, analyze: true, color: true, audio: true, antidup: true }, 2_400_000);
} catch (e) {
  console.log(`[${stamp()}] ❌ runPipeline ném: ${e.message}`);
  ws.close();
  process.exit(1);
}
console.log(`[${stamp()}] === STEPS ===`);
const steps = pipe?.steps ?? [];
let ok = 0;
for (const s of steps) {
  if (s.ok) ok++;
  console.log(`  ${s.ok ? '✅' : '❌'} ${s.key ?? s.name} ${s.ok ? '' : '— ' + (s.error ?? '?')}`);
}
console.log(`[${stamp()}] OK ${ok}/${steps.length}`);
let alive = false;
try {
  const s1 = await call('recut.timelineSegments', {}, 60_000);
  alive = !!s1;
  console.log(`[${stamp()}] Premiere còn sống — ${s1?.segments?.length} clip.`);
} catch (e) {
  console.log(`[${stamp()}] ❌ KHÔNG trả lời (có thể văng): ${e.message}`);
}
const pass = ok === steps.length && steps.length >= 5 && alive;
console.log(`\n${pass ? '✅ PASS 5/5 — không văng' : '❌ CHƯA PASS'} (${stamp()})`);
ws.close();
process.exit(pass ? 0 : 1);
