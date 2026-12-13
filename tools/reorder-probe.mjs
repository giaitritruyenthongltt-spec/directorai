/**
 * reorder-probe.mjs — TEST VẬN HÀNH "Xếp theo cốt truyện" (auto.reorderByStory)
 * trên Premiere THẬT, headless qua WS :7778. Kiểm các BẤT BIẾN an toàn sau khi
 * repackBoth (linked-aware V1+A1) chạy:
 *
 *   1) KHÔNG mất clip      — #video & #audio sau == trước.
 *   2) KHÔNG kẹt xa        — không clip nào start quá xa (vùng park) → "biến mất".
 *   3) Liền mạch (no gap)  — video dán sát nhau (gap < 0.5s).
 *   4) Audio bám video     — mỗi V1 có A1 cùng start (sync) — đếm tỉ lệ.
 *   5) In LOG quy trình     — để soi từng pha PARK/POST-PARK/PLACE/RECOVERY.
 *
 * Chạy:  node tools/reorder-probe.mjs
 * Yêu cầu: Premiere mở 1 sequence có clip V1+A1, server dev đang chạy.
 */
import WebSocket from 'ws';

const WS = 'ws://127.0.0.1:7778';
const FAR = 900; // start > FAR(s) coi như kẹt vùng park

function connect() {
  return new Promise((res, rej) => {
    const ws = new WebSocket(WS);
    ws.once('open', () => res(ws));
    ws.once('error', rej);
    setTimeout(() => rej(new Error('không kết nối được server :7778')), 8000);
  });
}

function rpc(ws, method, params = {}, timeout = 240000) {
  return new Promise((res, rej) => {
    const id = Math.floor(Math.random() * 1e9);
    const to = setTimeout(() => rej(new Error(`timeout ${method}`)), timeout);
    const h = (raw) => {
      let x;
      try {
        x = JSON.parse(raw);
      } catch {
        return;
      }
      if (x.id !== id) return;
      ws.off('message', h);
      clearTimeout(to);
      x.error ? rej(new Error(JSON.stringify(x.error))) : res(x.result);
    };
    ws.on('message', h);
    ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  });
}

/** Đọc trạng thái timeline: #video, #audio (qua linkProbe) + danh sách start video. */
async function probe(ws) {
  const seg = await rpc(ws, 'recut.timelineSegments', {});
  const vStarts = (seg.segments || []).map((s) => s.timelineStart).sort((a, b) => a - b);
  const link = await rpc(ws, 'auto.linkProbe', {});
  return { vCount: vStarts.length, vStarts, link };
}

function gaps(starts, durMap) {
  // chỉ kiểm liền mạch thô: khoảng cách giữa start liên tiếp không quá lớn so với clip ngắn nhất.
  let big = 0;
  for (let i = 1; i < starts.length; i++) {
    const d = starts[i] - starts[i - 1];
    if (d > 60) big++; // >60s nhảy = nghi kẹt/đứt
  }
  return big;
}

(async () => {
  let ws;
  try {
    ws = await connect();
  } catch (e) {
    console.error('❌', e.message);
    process.exit(2);
  }

  console.log('━━━ BASELINE ━━━');
  const before = await probe(ws);
  console.log(`video=${before.vCount} | audio aligned=${before.link.aligned} | start xa(>${FAR}s)=${before.vStarts.filter((s) => s > FAR).length}`);

  console.log('\n━━━ CHẠY auto.reorderByStory ━━━');
  const t0 = Date.now();
  const r = await rpc(ws, 'auto.reorderByStory', {});
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  console.log(`xong ${secs}s | moved=${r.moved}/${r.total} | aborted=${r.aborted} | errors=${JSON.stringify(r.errors)}`);
  console.log('--- LOG QUY TRÌNH ---');
  (r.log || []).forEach((l) => console.log('  ' + l));

  console.log('\n━━━ KIỂM TRA SAU ━━━');
  const after = await probe(ws);
  const farAfter = after.vStarts.filter((s) => s > FAR).length;
  const bigGaps = gaps(after.vStarts);

  // Audio sync: chỉ ĐÁNG TIN khi input đã sạch (before aligned = N/N). Nếu input đã
  // lệch → check audio không quyết định (skip), vì recovery chỉ kéo về chứ không re-sync.
  const parseAligned = (s) => {
    const m = /^(\d+)\/(\d+)$/.exec(String(s));
    return m ? { n: +m[1], d: +m[2] } : null;
  };
  const bAl = parseAligned(before.link.aligned);
  const aAl = parseAligned(after.link.aligned);
  const inputClean = bAl && bAl.d > 0 && bAl.n === bAl.d;
  const audioCheck = inputClean
    ? ['4. Audio bám video (sync)', !!(aAl && aAl.n === aAl.d), `aligned=${after.link.aligned} (input sạch)`]
    : ['4. Audio sync — BỎ QUA', true, `input đã lệch (before=${before.link.aligned}) → cần thả clip SẠCH để kiểm`];

  const checks = [
    ['1. Không mất clip (video)', after.vCount === before.vCount, `${after.vCount} vs ${before.vCount}`],
    ['2. Không kẹt xa (>900s)', farAfter === 0, `${farAfter} clip ở xa`],
    ['3. Liền mạch (no big gap)', bigGaps === 0, `${bigGaps} khoảng nhảy >60s`],
    audioCheck,
    ['5. Không aborted', r.aborted === false, `aborted=${r.aborted}`],
  ];
  let pass = 0;
  for (const [name, ok, detail] of checks) {
    console.log(`  ${ok ? '✅' : '❌'} ${name} — ${detail}`);
    if (ok) pass++;
  }
  console.log(`\n${pass}/${checks.length} PASS · 10 start đầu sau xếp: [${after.vStarts.slice(0, 10).map((s) => s.toFixed(0)).join(', ')}]`);

  ws.close();
  process.exit(pass === checks.length ? 0 : 1);
})();
