// Stand-in for the iPhone app and an A7S on its cable: node fake-iphone.js [port]. Answers what ios/A7SMonitor/Bridge.swift answers.
// GET /plug?mode=remote|storage|slow, /unplug, /log
const fs = require('fs'), path = require('path'), dir = path.join(__dirname, '../web'), jpgs = fs.readdirSync(__dirname + '/frames').sort().map(f => fs.readFileSync(__dirname + '/frames/' + f));
const le = (v, k) => { const b = Buffer.alloc(k); b.writeUIntLE(v, 0, k); return b; }, C = (...a) => Buffer.concat(a);
const prop = (c, ty, sz, v, en) => C(le(c, 2), le(ty, 2), le(1, 1), le(1, 1), le(0, sz), le(v, sz), ...(en ? [le(2, 1), le(en.length, 2), ...en.map(e => le(e, sz))] : [le(0, 1)]));
let mode = '', left = 0, n = 0, links = new Set(), log = [];
function ptp(c, p) {
  if (mode === 'storage') return [0x2005];
  switch (c) {
    case 0x9201: return [0x2001, Buffer.alloc(8)];
    case 0x9202: return [0x2001, C(le(0xc8, 2), le(1, 4), le(0xd2c1, 2))]; // the older protocol, as the A7S has
    case 0x9209: return [0x2001, C(Buffer.alloc(8), prop(0x5007, 4, 2, 280, [180, 280, 400]), prop(0xd20d, 6, 4, 0x10032, [0x10019, 0x10032, 0x10064]), prop(0xd21e, 6, 4, 1600, [800, 1600, 3200]))];
    case 0x1008: return [0x2001, Buffer.alloc(60)];
    case 0x1009: { const j = jpgs[n++ % jpgs.length]; return [0x2001, C(le(136, 4), le(j.length, 4), Buffer.alloc(128), j)]; }
  } return [0x2001];
}
require('http').createServer((q, r) => {
  const u = new URL(q.url, 'http://x'), a = u.pathname, b = u.searchParams.get('b') ? JSON.parse(Buffer.from(u.searchParams.get('b'), 'base64url')) : {}, json = o => { r.setHeader('Content-Type', 'application/json'); r.end(JSON.stringify(o)); }, fail = m => { r.statusCode = 503; r.end(m); };
  if (a === '/plug') { mode = u.searchParams.get('mode'); left = 1; return r.end(); } if (a === '/unplug') { mode = ''; links.clear(); return r.end(); } if (a === '/log') return json(log);
  if (a === '/api/info') return json({ app: 'a7s-monitor', kind: 'ios', viewer: false, links: [], mediaKey: '1', usb: true });
  if (a === '/api/find') return json(mode ? [{ kind: 'usb', name: 'ILCE-7S', addr: 'k1' }] : []);
  if (a === '/api/open') { log.push('open ' + mode); if (!mode) return fail('No camera found on the USB cable.'); if (mode === 'slow' && left-- > 0) return fail('The camera did not answer. Unplug it, plug it back in and try again.'); links.add(b.sid); return json({ name: 'ILCE-7S' }); }
  if (a === '/api/close') { log.push('close'); links.delete(u.searchParams.get('sid')); return json(true); }
  if (a === '/api/ptp') { if (!links.has(b.sid)) return fail('The camera was unplugged'); const [rc, d] = ptp(b.code, b.params); return setTimeout(() => { r.setHeader('X-Rc', rc); r.end(d); }, 8); }
  if (a.startsWith('/api/')) return json(a === '/api/media' || a === '/api/cards' ? [] : a === '/api/receive' ? { phase: 'idle', from: 'phone', name: '', file: '', done: 0, total: 0, bytes: 0, size: 0, new: 0, day: 0, error: '', count: 0, last: '' } : a === '/api/import' ? { busy: false, done: 0, total: 0, error: '' } : null);
  const f = path.join(dir, a === '/' ? 'index.html' : a); if (!f.startsWith(dir) || !fs.existsSync(f)) { r.statusCode = 404; return r.end(); }
  r.setHeader('Content-Type', { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' }[path.extname(f)] || 'application/octet-stream'); r.end(fs.readFileSync(f));
}).listen(+process.argv[2] || 8798);
