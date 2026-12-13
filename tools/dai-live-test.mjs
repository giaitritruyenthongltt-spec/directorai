/**
 * DAI live feature test driver — drive server :7778 qua WS RPC, verify timeline.
 * Dùng:
 *   node tools/dai-live-test.mjs probe                 -> panel nối? + trạng thái sequence
 *   node tools/dai-live-test.mjs clips                 -> liệt kê clip timeline
 *   node tools/dai-live-test.mjs colorprobe            -> _debug.colorProbe
 *   node tools/dai-live-test.mjs host                  -> _debug.hostInfo
 *   node tools/dai-live-test.mjs call <method> [json]  -> gọi RPC bất kỳ, in kết quả
 * Ví dụ: node tools/dai-live-test.mjs call recut.splitInPlace {}
 */
import WebSocket from 'ws';

const URL = 'ws://127.0.0.1:7778';
const argv = process.argv.slice(2);
const cmd = argv[0] || 'probe';

function connect() {
  return new Promise((res, rej) => {
    const ws = new WebSocket(URL);
    ws.once('open', () => res(ws));
    ws.once('error', rej);
    setTimeout(() => rej(new Error('connect timeout 5s')), 5000);
  });
}

let nextId = 1;
function call(ws, method, params = {}, timeoutMs = 60000) {
  const id = nextId++;
  return new Promise((res, rej) => {
    const t = setTimeout(() => { ws.off('message', h); rej(new Error(`timeout ${timeoutMs}ms @ ${method}`)); }, timeoutMs);
    const h = (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.id !== id) return;
      ws.off('message', h); clearTimeout(t);
      m.error ? rej(new Error(m.error.message || JSON.stringify(m.error))) : res(m.result);
    };
    ws.on('message', h);
    ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  });
}

const j = (x) => JSON.stringify(x, null, 2);

async function listClips(ws) {
  return call(ws, 'context.activeSequenceClips', {}, 15000);
}

async function main() {
  const ws = await connect();
  console.log('ws open ->', URL);
  try {
    if (cmd === 'probe' || cmd === 'clips') {
      const info = await listClips(ws);
      console.log(`Sequence: ${info.sequenceName}  id=${info.sequenceId}`);
      const v = info.clips.filter(c => c.kind === 'video'), a = info.clips.filter(c => c.kind === 'audio');
      console.log(`Total clips: ${info.total}  (video ${v.length}, audio ${a.length})`);
      if (cmd === 'clips') for (const c of info.clips) console.log(`  [${c.kind}] ${c.id} "${(c.name||'').slice(0,50)}" start=${c.startSec} in=${c.inSec} out=${c.outSec} en=${c.enabled}`);
    } else if (cmd === 'host') {
      console.log(j(await call(ws, '_debug.hostInfo', {}, 30000)));
    } else if (cmd === 'colorprobe') {
      console.log(j(await call(ws, '_debug.colorProbe', {}, 30000)));
    } else if (cmd === 'colortest') {
      // Gán nhãn xoay vòng 7 loại cho MỌI clip video -> màu kề nhau khác nhau.
      const CATS = ['bắn nhau','nổ / cao trào','cận chiến','hành động / di chuyển','giới thiệu vũ khí','diễn / tĩnh','hài'];
      const info = await listClips(ws);
      const nv = info.clips.filter(c => c.kind === 'video').length;
      const labels = Array.from({ length: nv }, (_, i) => ({ label: CATS[i % CATS.length] }));
      console.log(`Đổ màu + ghi tên ${nv} mảnh (xoay vòng ${CATS.length} loại)...`);
      const t0 = Date.now();
      const r = await call(ws, 'recut.applyTimelineColors', { labels }, 600000);
      console.log(`-> ${Date.now() - t0}ms`);
      const { diag, ...rest } = r || {};
      console.log(j(rest));
      if (Array.isArray(diag)) { console.log('--- JOB-LOG ---'); for (const d of diag.slice(0, 20)) console.log(d); }
    } else if (cmd === 'call') {
      const method = argv[1];
      const params = argv[2] ? JSON.parse(argv[2]) : {};
      const to = argv[3] ? Number(argv[3]) : 600000;
      console.log(`CALL ${method} ${JSON.stringify(params)} (timeout ${to}ms)`);
      const t0 = Date.now();
      const r = await call(ws, method, params, to);
      console.log(`-> ${Date.now() - t0}ms`);
      console.log(j(r));
    } else {
      console.log('Unknown command:', cmd);
    }
    console.log('\nOK');
  } catch (e) {
    console.error('FAIL:', e.message);
    process.exitCode = 1;
  } finally {
    ws.close();
  }
}
main().catch((e) => { console.error('FATAL:', e.message); process.exit(1); });
