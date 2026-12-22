const t = require('node:test'), A = require('assert'), C = require('../web/core.js');
const id = n => { let s = `TITLE "x"\nLUT_3D_SIZE ${n}\n`; for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) s += [r, g, b].map(x => (x / (n - 1)).toFixed(6)).join(' ') + '\n'; return s; };
t('identity LUTs of any size stay identity', () => { for (const n of [2, 17, 33, 65]) { const l = C.parseCube(id(n)); let o = 0; for (let b = 0; b < 33; b++) for (let g = 0; g < 33; g++) for (let r = 0; r < 33; r++) for (const x of [r, g, b]) A(Math.abs(l[o++] - x / 32) < 2e-5); } });
t('LUT survives saving', () => { const l = C.parseCube(id(17)), k = C.unpackLut(C.packLut(l)); l.forEach((x, i) => A(Math.abs(x - k[i]) < 2e-5)); });
t('bad LUTs are refused', () => { A.throws(() => C.parseCube('hello')); A.throws(() => C.parseCube('LUT_3D_SIZE 33\n0 0 0')); A.throws(() => C.parseCube('LUT_1D_SIZE 2\n0 0 0\n1 1 1'), /1D/); });
t('S-Log2 matches Sony reference points', () => { A(Math.abs(C.slog2.toLinear(.323) - .18) < .003); A(Math.abs(C.slog2.toLinear(.59) - .9) < .02); A(Math.abs(C.slog2.toLinear(.0300013)) < .002); });
t('USB values read as on the camera', () => { const u = C.usbText; A.equal(u.shutter(0x00010032), '1/50'); A.equal(u.shutter(0x000a000a), '1"'); A.equal(u.shutter(0x0019000a), '2.5"'); A.equal(u.shutter(0x012c000a), '30"'); A.equal(u.shutter(0), 'BULB'); A.equal(u.iris(280), '2.8'); A.equal(u.iris(1100), '11'); A.equal(u.iso(0xffffff), 'AUTO'); A.equal(u.iso(3200), '3200'); A.equal(u.ev(-300), '−0.3'); });

// A pretend A7S on the far side of a USB cable.
function fakeUsb() {
  const SH = [30, 50, 60, 100]; const ISO = [0xffffff, 800, 1600]; let q = 2, i = 1, phase = 0, rec = 1, n = 0; const calls = [];
  const w = (...x) => x.flatMap(([v, k]) => Array.from({ length: k }, (_, q) => v >>> (q * 8) & 255));
  const prop = (c, ty, sz, v, en = []) => [...w([c, 2], [ty, 2], [0, 1], [1, 1], [0, sz], [v, sz]), ...(en.length ? w([2, 1], [en.length, 2], ...en.map(e => [e, sz])) : w([0, 1]))];
  return { calls, get rec() { return rec; }, async closePtp() {}, async ptp(sid, c, p, b) {
    calls.push([c, p, b && [...b]]); const ok = (d = []) => ({ rc: 0x2001, data: Uint8Array.from(d) });
    if (c === 0x9201) { A.equal(p[0], ++phase); return ok(new Array(8).fill(0)); }
    if (phase < 3 && c !== 0x9202) return { rc: 0x2005, data: new Uint8Array() };
    if (c === 0x9202) return ok(w([0xc8, 2], [1, 4], [0xd20d, 2], [0, 4]));
    if (c === 0x9209) return ok([...w([6, 4], [0, 4]), ...prop(0x5007, 4, 2, 280), ...prop(0xd20d, 6, 4, 0x10000 | SH[i]), ...prop(0xd21e, 6, 4, ISO[q], [0xffffff, 800, 1600]), ...prop(0x5010, 3, 2, 65236), ...prop(0xd218, 1, 1, 76), ...prop(0xd21d, 2, 1, rec - 1)]);
    if (c === 0x9207) { if (p[0] === 0xd21e) q = Math.max(0, Math.min(2, q + (b[0] > 127 ? b[0] - 256 : b[0]))); if (p[0] === 0xd20d) i += b[0] === 1 ? 1 : -1; if (p[0] === 0xd2c8 && b[0] === 2) rec = rec === 1 ? 2 : 1; return ok(); }
    if (c === 0x1008) return ok([1]);
    if (c === 0x1009) return ++n % 3 === 0 ? { rc: 0x200f, data: new Uint8Array() } : ok([...w([16, 4], [4, 4]), 0xff, 0xd8, 1, 2, 3, 4, 5, 6, 0xff, 0xd8, 0xff, 0xdb]);
    return { rc: 0x2005, data: new Uint8Array() };
  } };
}
t('USB: handshake, picture, settings, record', async () => {
  const h = fakeUsb(), pics = []; const c = await new C.PtpCamera(h, 's').connect({ onFrame: j => pics.push(j) }); await C.sleep(200);
  A(pics.length > 3); A.deepEqual([...pics[0]], [0xff, 0xd8, 0xff, 0xdb]); // skips the false JPEG marker in the header
  A.equal(c.params.shutter.value, '1/50'); A.equal(c.params.iris.value, '2.8'); A.equal(c.params.iso.value, '1600'); A.equal(c.params.ev.value, '−0.3'); A.equal(c.battery, 76); A.equal(c.recording, false);
  await c.step('shutter', 1); A.equal(c.params.shutter.value, '1/60'); await c.step('shutter', -1); A.equal(c.params.shutter.value, '1/50');
  await c.set('iso', 'AUTO'); A.equal(c.params.iso.value, 'AUTO'); await c.set('iso', '800'); A.equal(c.params.iso.value, '800'); await c.record(); await c.refresh(); A.equal(c.recording, true); await c.record(); await c.refresh(); A.equal(c.recording, false); await c.close();
});
t('USB: a dead cable is reported, not spun on forever', async () => { const h = fakeUsb(); let gone; const c = await new C.PtpCamera(h, 's', x => gone = x.lost).connect({ onFrame() {} }); h.ptp = async () => { throw new Error('x'); }; await C.sleep(100); A.equal(gone, true); A.equal(c.alive, false); });
