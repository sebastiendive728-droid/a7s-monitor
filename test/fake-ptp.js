// Stand-in for a newer Sony (2020 protocol) on the network, port 15740. Prints nothing; GET :15741/log for what it was asked.
const net = require('net'), fs = require('fs'), jpgs = fs.readdirSync(__dirname + '/frames').sort().map(f => fs.readFileSync(__dirname + '/frames/' + f));
const w = (v, k) => { const b = Buffer.alloc(k); if (k === 8) b.writeBigUInt64LE(BigInt(v)); else b.writeUIntLE(v, 0, k); return b; }, C = (...a) => Buffer.concat(a.map(x => Buffer.isBuffer(x) ? x : w(...x)));
const pkt = (t, b = Buffer.alloc(0)) => C([8 + b.length, 4], [t, 4], b), log = [];
const st = { sh: 0x10032, iso: 800, f: 280, rec: 0, shot: 0, phase: 0, qual: 2, dest: 1, clips: 1 }, clip = Buffer.alloc((9 << 20) + 123, 7);
const prop = (c, ty, sz, v, en) => C([c, 2], [ty, 2], [1, 1], [1, 1], [0, sz], [v, sz], ...(en ? [[2, 1], [en.length, 2], ...en.map(e => [e, sz]), [en.length, 2], ...en.map(e => [e, sz])] : [[0, 1]]));
const str = s => C([s.length + 1, 1], Buffer.from(s + '\0', 'utf16le'));
const contents = from => { const list = []; for (let i = 0; i < st.clips; i++) { const t = 1.7e12 + i * 60000; if (t <= from) continue; const path = Buffer.from(`A:/PRIVATE/M4ROOT/CLIP/C000${i + 1}.MP4\0`), xml = Buffer.from(`A:/PRIVATE/M4ROOT/CLIP/C000${i + 1}M01.XML\0`); const file = (id, p, f, n) => C([id, 2], [0, 2], [p.length, 4], p, [f, 4], [n, 8], Buffer.alloc(32), [0, 4], [f === 0xb982 ? 1 : 0, 4], Buffer.alloc(f === 0xb982 ? 76 : 0), [0, 4]); list.push(C([4, 4], [0x10000 + i, 4], [0, 4], [0, 4], [0, 4], [0, 4], [1, 4], [t, 8], [t, 8], [t, 8], [t, 8], [0, 4], [0, 4], [0, 4], [3, 4], Buffer.alloc(3), [2, 4], file(1, path, 0xb982, clip.length), file(2, xml, 0xba82, 50))); } return C([100, 4], Buffer.alloc(0x8c), [list.length, 4], ...list); };
let n = 0;
function run(c, p, d) {
  if (![0x1009, 0x1008, 0x9209].includes(c)) log.push([c, p, d && [...d]]); const ok = b => [0x2001, b];
  switch (c) {
    case 0x1002: return ok(); case 0x9201: st.phase = p[0]; return ok(Buffer.alloc(8)); case 0x9202: return ok(C([0x12c, 2], [4, 4], [0x923b, 2], [0x923c, 2], [0x923d, 2], [0xd20d, 2], [1, 4], [0xd2c1, 2]));
    case 0x9209: return st.phase < 3 ? [0x2005] : ok(C([8, 8], prop(0x5007, 4, 2, st.f, [180, 280, 400]), prop(0xd20d, 6, 4, st.sh, [0x10019, 0x10032, 0x10064]), prop(0xd21e, 6, 4, st.iso, [0xffffff, 800, 1600, 3200]), prop(0x5005, 4, 2, 2, [2, 4]), prop(0xd21d, 2, 1, st.rec), prop(0xd215, 4, 2, st.shot ? 0x8000 | st.shot : 0), prop(0xd222, 4, 2, st.dest, [1, 0x10, 0x11]), prop(0xd26a, 2, 1, st.qual, [1, 2])));
    case 0x9205: { const v = d.readUIntLE(0, Math.min(4, d.length)); if (p[0] === 0xd20d) st.sh = v; if (p[0] === 0xd21e) st.iso = v; if (p[0] === 0x5007) st.f = v; if (p[0] === 0xd26a) st.qual = v; if (p[0] === 0xd222) st.dest = v; return ok(); }
    case 0x9207: if (p[0] === 0xd2c8 && d[0] === 2) { if (st.rec) st.clips++; st.rec ^= 1; } if (p[0] === 0xd2c2 && d[0] === 2) st.shot++; return ok();
    case 0x1008: return p[0] === 0xffffc001 ? st.shot ? ok(C(Buffer.alloc(52), str('DSC00042.JPG'))) : [0x2009] : ok(Buffer.alloc(60));
    case 0x1009: if (p[0] === 0xffffc001) { st.shot--; return ok(jpgs[1]); } { const j = jpgs[n++ % jpgs.length]; return ok(C([136, 4], [j.length, 4], Buffer.alloc(128), j)); }
    case 0x923b: return ok(C([st.clips, 4], Buffer.alloc(8 * st.clips))); case 0x923c: return ok(contents(p[0] + p[1] * 2 ** 32));
    case 0x923d: { const at = p[2] + p[3] * 2 ** 32, k = p[4] & 0x7fffffff; return ok(clip.subarray(at, at + k)); }
  } return [0x2005];
}
let evt = 0;
net.createServer({ noDelay: true }, s => {
  let b = Buffer.alloc(0), req, data; s.on('error', () => {}); s.on('data', x => {
    b = Buffer.concat([b, x]);
    while (b.length >= 8 && b.length >= b.readUInt32LE()) {
      const len = b.readUInt32LE(), t = b.readUInt32LE(4), body = b.subarray(8, len); b = b.subarray(len);
      if (t === 1) s.write(pkt(2, C([++evt, 4], Buffer.alloc(16), Buffer.from('ILCE-7C\0', 'utf16le'), [0x10000, 4]))); else if (t === 3) { s.write(pkt(4)); s.write(pkt(13)); }
      else if (t === 6) { req = { phase: body.readUInt32LE(), c: body.readUInt16LE(4), tid: body.readUInt32LE(6), p: [] }; for (let i = 10; i < body.length; i += 4) req.p.push(body.readUInt32LE(i)); data = Buffer.alloc(0); if (req.phase === 1) go(); }
      else if (t === 10 || t === 12) { data = Buffer.concat([data, body.subarray(4)]); if (t === 12) go(data); }
    }
    function go(d) { const [rc, out] = run(req.c, req.p, d), T = w(req.tid, 4); if (out) { s.write(pkt(9, C(T, [out.length, 8]))); for (let i = 0; i < out.length - 60000; i += 60000) s.write(pkt(10, C(T, out.subarray(i, i + 60000)))); const r = out.length > 60000 ? Math.floor((out.length - 1) / 60000) * 60000 : 0; const done = Math.ceil(Math.max(0, out.length - 60000) / 60000) * 60000; s.write(pkt(12, C(T, out.subarray(done)))); } s.write(pkt(7, C([rc, 2], T))); }
  });
}).listen(+process.argv[2] || 15740);
require('http').createServer((q, r) => { if (q.url === '/shutter') st.shot++; r.end(JSON.stringify(log)); }).listen(15741);
