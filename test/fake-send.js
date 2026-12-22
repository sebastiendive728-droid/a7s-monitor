// Stand-in for an A7S after shooting. "phone": Send to Smartphone on :64321 (pick = Select on This Device, open = whole card).
// "computer <id hex>": Send to Computer on :15740, which only talks to the computer whose ID it was given.
const net = require('net'), fs = require('fs'), http = require('http'), [, , mode, arg] = process.argv;
const jpg = fs.readFileSync(__dirname + '/frames/01.jpg'), clip = fs.existsSync('/tmp/real1440.mp4') ? fs.readFileSync('/tmp/real1440.mp4') : Buffer.alloc((70 << 20) + 5, 9);
const say = x => process.stdout.write(JSON.stringify(x) + '\n');
if (mode === 'phone') {
  let open = true, thumb = jpg.subarray(0, 900);
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'), H = 'http://127.0.0.1:64321';
  const item = (id, t, d, res) => `<item id="${id}" parentID="0" restricted="1"><dc:title>${t}</dc:title><dc:date>${d}</dc:date><upnp:class>object.item</upnp:class>${res}</item>`;
  const pic = (t, d) => item(t, t, d, `<res protocolInfo="http-get:*:image/jpeg:DLNA.ORG_PN=JPEG_TN">${H}/TN.JPG?a=1&amp;b=2</res><res protocolInfo="http-get:*:image/jpeg:DLNA.ORG_PN=JPEG_LRG;DLNA.ORG_CI=1">${H}/LRG.JPG</res><res size="${jpg.length}" protocolInfo="http-get:*:image/jpeg:DLNA.ORG_CI=0">${H}/ORG/${t}?a=1&amp;b=2</res>`);
  const mov = (t, d) => item(t, t, d, `<res protocolInfo="http-get:*:image/jpeg:DLNA.ORG_PN=JPEG_TN">${H}/TN.JPG</res><res size="${clip.length}" resolution="1440x1080" protocolInfo="http-get:*:video/mp4:*">${H}/ORG/${t}.MP4</res>`);
  const raw = item('r', 'DSC00009.ARW', '2026-12-22T10:00:00', `<res protocolInfo="http-get:*:image/jpeg:DLNA.ORG_PN=JPEG_TN">${H}/TN.JPG</res><res protocolInfo="http-get:*:image/jpeg:DLNA.ORG_PN=JPEG_LRG">${H}/LRG.JPG</res>`);
  const box = id => `<container id="${id.replace('&', '&amp;')}" parentID="0" restricted="1"><dc:title>Folder</dc:title></container>`;
  const tree = arg === 'open' ? { PhotoRoot: [box('d&1'), box('d2')], 'd&amp;1': [pic('DSC00001.JPG', '2026-12-20T09:00:00'), pic('DSC00002.JPG', '2026-12-20T09:00:01'), pic('DSC00003.JPG', '2026-12-20T09:00:02')], d2: [mov('MAH00002', '2026-12-22T10:00:01'), raw] } : { PushRoot: [box('p1')], p1: [pic('DSC00001.JPG', '2026-12-20T09:00:00'), mov('MAH00001', '2026-12-22T10:00:00'), raw] };
  http.createServer((q, r) => {
    let b = ''; q.on('data', d => b += d); q.on('end', () => {
      const x = (c, t, d) => { r.writeHead(c, { 'Content-Type': t, 'Content-Length': Buffer.byteLength(d) }); r.end(d); };
      if (!open) return q.socket.destroy();
      if (q.url === '/DmsDescPush.xml') return x(200, 'text/xml', '<root><device><friendlyName>ILCE-7S</friendlyName><serviceList><service><serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType></service><service><serviceType>urn:schemas-sony-com:service:XPushList:1</serviceType></service></serviceList></device></root>');
      const act = (q.headers.soapaction || '').match(/^"urn:[^#]+#(\w+)"$/);
      if (act) {
        say([act[1], (b.match(/<ObjectID>(.*?)</) || [])[1]]);
        if (act[1] === 'X_TransferEnd') { x(200, 'text/xml', '<ok/>'); open = false; setTimeout(() => process.exit(), 200); return; }
        if (act[1] === 'X_TransferStart') return x(200, 'text/xml', '<ok/>');
        const all = tree[b.match(/<ObjectID>(.*?)</)[1]], at = +b.match(/<StartingIndex>(\d+)/)[1]; if (!all) return x(500, 'text/xml', '<fault/>');
        const some = all.slice(at, at + 2), didl = `<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">${some.join('')}</DIDL-Lite>`;
        return x(200, 'text/xml', `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:BrowseResponse xmlns:u="urn:schemas-upnp-org:service:ContentDirectory:1"><Result>${esc(didl)}</Result><NumberReturned>${some.length}</NumberReturned><TotalMatches>${all.length}</TotalMatches><UpdateID>1</UpdateID></u:BrowseResponse></s:Body></s:Envelope>`);
      }
      say(['GET', q.url]); x(200, 'application/octet-stream', /^\/ORG.*MP4/.test(q.url) ? clip : /^\/ORG|LRG/.test(q.url) ? jpg : thumb);
    });
  }).listen(64321);
} else {
  const w = (v, k) => { const b = Buffer.alloc(k); if (k === 8) b.writeBigUInt64LE(BigInt(v)); else b.writeUIntLE(v, 0, k); return b; }, C = (...a) => Buffer.concat(a.map(x => Buffer.isBuffer(x) ? x : w(...x)));
  const pkt = (t, b = Buffer.alloc(0)) => C([8 + b.length, 4], [t, 4], b), str = s => s ? C([s.length + 1, 1], Buffer.from(s + '\0', 'utf16le')) : Buffer.from([0]), arr = (a, k) => C([a.length, 4], ...a.map(x => [x, k]));
  const files = { 1: ['DCIM', 0x3001], 2: ['100MSDCF', 0x3001, 1], 3: ['DSC00001.JPG', 0x3801, 2, jpg], 4: ['PRIVATE', 0x3001], 5: ['00001.MTS', 0xb984, 4, clip], 6: ['MAH00001.MP4', 0xb982, 4, clip], 7: ['MEDIAPRO.XML', 0xba82, 4, Buffer.alloc(9)] };
  let sending = false, busy = false, evt = 0;
  const run = (c, p, d) => { say([c, p, d && d.length ? d.toString('hex') : undefined]); const ok = b => [0x2001, b], f = files[p[0]];
    if (busy && c !== 0x9281) return [0x2019];
    switch (c) {
      case 0x1002: return ok(); case 0x1003: return ok();
      case 0x1001: return ok(C([100, 2], [17, 4], [100, 2], str('sony.net/SEN_PRXY_MSG:1.0;'), [0, 2], arr([0x1001, 0x1007, 0x9280, 0x9281], 2), arr([], 2), arr([], 2), arr([], 2), arr([0x3801], 2), str('Sony Corporation'), str('ILCE-7S'), str('1.0'), str('1')));
      case 0x9280: busy = true; if (d.readUInt32LE() === 2) sending = true; else if (d.readUInt32LE(4) === 5) setTimeout(() => process.exit(), 400); return ok();
      case 0x9281: busy = false; return ok(Buffer.alloc(8));
      case 0x1004: return ok(arr([0x10001], 4));
      case 0x1007: return !sending || p.length < 3 ? [0x2005] : ok(arr(Object.keys(files).map(Number).filter(h => (files[h][2] || 0) === p[2]), 4));
      case 0x1008: { const z = f[3] ? f[3].length : 0, b = C([0x10001, 4], [f[1], 2], [0, 2], [z, 4], Buffer.alloc(40)); return ok(C(b, str(f[0]), str('20261222T101112'), str(''), str(''))); }
      case 0x1009: return ok(f[3]);
    } return [0x2005]; };
  net.createServer(s => { let b = Buffer.alloc(0), req, data; s.on('error', () => {}); s.on('data', x => { b = Buffer.concat([b, x]);
    while (b.length >= 8 && b.length >= b.readUInt32LE()) { const len = b.readUInt32LE(), t = b.readUInt32LE(4), body = b.subarray(8, len); b = b.subarray(len);
      if (t === 1) { const id = body.subarray(0, 16).toString('hex'); say(['hello', id]); if (id === arg) s.write(pkt(2, C([++evt, 4], Buffer.alloc(16), Buffer.from('ILCE-7S\0', 'utf16le'), [0x10000, 4]))); else { s.write(pkt(5, C([1, 4]))); s.end(); } } else if (t === 3) s.write(pkt(4));
      else if (t === 6) { req = { phase: body.readUInt32LE(), c: body.readUInt16LE(4), tid: body.readUInt32LE(6), p: [] }; for (let i = 10; i < body.length; i += 4) req.p.push(body.readUInt32LE(i)); data = Buffer.alloc(0); if (req.phase === 1) go(); }
      else if (t === 10 || t === 12) { data = Buffer.concat([data, body.subarray(4)]); if (t === 12) go(data); } }
    function go(d) { const [rc, out] = run(req.c, req.p, d), T = w(req.tid, 4); if (out) { s.write(pkt(9, C(T, [out.length, 8]))); let i = 0; for (; i + 200000 < out.length; i += 200000) s.write(pkt(10, C(T, out.subarray(i, i + 200000)))); s.write(pkt(12, C(T, out.subarray(i)))); } s.write(pkt(7, C([rc, 2], T))); } }); }).listen(15740);
}
