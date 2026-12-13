/**
 * Upscale END-TO-END test: gather -> upscaleClip -> upscaleApply cho N clip đầu,
 * đọc timeline BEFORE/AFTER để KIỂM PLACEMENT (source đổi thành _1080p, start giữ,
 * độ dài khớp, không gap/đè clip kế).
 * node tools/upscale-e2e-test.mjs [N] [seqFpsOverride]
 */
import WebSocket from 'ws';
const URL = 'ws://127.0.0.1:7778';
const START = Number(process.argv[2] || 0);
const N = Number(process.argv[3] || 3);
const SEQFPS = process.argv[4] ? Number(process.argv[4]) : 0; // 0 = dùng gather (giờ tự suy ra)

const ws = new WebSocket(URL);
await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); setTimeout(() => rej(new Error('connect timeout')), 5000); });
let id = 1;
function call(method, params = {}, to = 600000) {
  const i = id++;
  return new Promise((res, rej) => {
    const t = setTimeout(() => { ws.off('message', h); rej(new Error(`timeout ${method}`)); }, to);
    const h = (raw) => { let m; try { m = JSON.parse(raw.toString()); } catch { return; } if (m.id !== i) return; ws.off('message', h); clearTimeout(t); m.error ? rej(new Error(m.error.message)) : res(m.result); };
    ws.on('message', h); ws.send(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }));
  });
}
const r3 = (x) => Math.round(Number(x) * 1000) / 1000;
async function timeline() {
  const c = await call('context.activeSequenceClips', {}, 15000);
  return c.clips.filter(v => v.kind === 'video').sort((a, b) => a.startSec - b.startSec)
    .map(v => ({ start: r3(v.startSec), inn: r3(v.inSec), out: r3(v.outSec), dur: r3(v.outSec - v.inSec), name: (v.name || '').slice(0, 34) }));
}

console.log('=== BEFORE (timeline) ===');
const before = await timeline();
before.forEach((c, i) => console.log(`  [${i}] start=${c.start} dur=${c.dur} "${c.name}"`));

const g = await call('auto.upscaleGatherLive', { scope: 'track' }, 30000);
const all = g.segments || [];
const segs = all.slice(START, START + N);
const seqFps = SEQFPS || g.seqFps || 0;
console.log(`\nGather: ${all.length} seg, seqFps(gather)=${g.seqFps} -> dùng seqFps=${seqFps}. Xử lý seg [${START}..${START + segs.length}).`);
console.log(`targetFrames mẫu: ${segs.map(s => s.targetFrames).join(', ')}\n`);

for (const [k, s] of segs.entries()) {
  const i = START + k;
  console.log(`[${i}] upscale "${(s.name||'').slice(0,30)}" in=${r3(s.inSec)} out=${r3(s.outSec)} start=${r3(s.timelineStart)} targetFrames=${s.targetFrames} ...`);
  const t0 = Date.now();
  const up = await call('auto.upscaleClip', { source_path: s.sourcePath, in_sec: s.inSec, out_sec: s.outSec, preset: 'fast', job_id: `e2e_${i}`, seq_fps: seqFps, target_frames: s.targetFrames || 0 }, 600000);
  if (!up.ok) { console.log(`    upscaleClip FAIL: ${JSON.stringify(up).slice(0,120)}`); continue; }
  console.log(`    up ok ${((Date.now()-t0)/1000)|0}s -> ${up.out_path?.split(/[\\/]/).pop()} (${up.frames} frame)`);
  const ap = await call('auto.upscaleApply', { track: s.track, timelineStart: s.timelineStart, outPath: up.out_path }, 90000);
  console.log(`    overwrite: ${JSON.stringify(ap)}`);
}

console.log('\n=== AFTER (timeline) ===');
const after = await timeline();
after.forEach((c, i) => {
  const b = before[i];
  const gap = i > 0 ? r3(c.start - (after[i-1].start + after[i-1].dur)) : 0;
  const startOk = b && Math.abs(c.start - b.start) < 0.02 ? 'OK' : '≠';
  console.log(`  [${i}] start=${c.start}(${startOk}) dur=${c.dur} gap_prev=${gap} "${c.name}"`);
});
console.log('\n(gap_prev ~0 = liền kề đúng; ≠0 = hở/đè. name có _1080p = đã thay file up.)');
ws.close();
