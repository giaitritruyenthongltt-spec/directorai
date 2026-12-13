// smoke-ws.mjs - goi update.check qua server dang chay (ws://127.0.0.1:7778), in ket qua.
// Dung boi NGHIEM-THU.bat. Node 21+ co WebSocket san. Exit: 0 OK, 2 timeout, 3 khong ket noi.
const url = process.argv[2] || 'ws://127.0.0.1:7778';
const ws = new WebSocket(url);
let done = false;
const t = setTimeout(() => {
  if (!done) { console.log('  [X] update.check: TIMEOUT (server khong tra loi)'); process.exit(2); }
}, 8000);
ws.onopen = () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 'smoke', method: 'update.check' }));
ws.onmessage = (e) => {
  let m; try { m = JSON.parse(e.data); } catch { return; }
  if (m.id === 'smoke') {
    done = true; clearTimeout(t);
    const r = m.result || {};
    const tag = r.available ? 'CO BAN MOI' : 'da moi nhat';
    console.log(`  [ok] update.check: localBuild=${r.localBuild} webBuild=${r.webBuild} (${tag})`);
    ws.close(); process.exit(0);
  }
};
ws.onerror = (e) => {
  console.log('  [X] update.check: khong ket noi duoc :7778 (' + (e && e.message ? e.message : 'WS error') + ')');
  process.exit(3);
};
