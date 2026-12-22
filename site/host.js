// Stands in for the Mac app when the monitor runs as a plain website.
// It answers the same requests: settings, library, USB cameras, clean output.
window.WebHost = (() => {
'use strict';
const json = v => new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json' } }), fail = t => new Response(t, { status: 503 });
const unpack = b => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))));
const OUT = new URLSearchParams(location.search).has('out');

/* ---- library: files are kept in this browser */
const db = new Promise((res, rej) => { const r = indexedDB.open('a7s-library', 1); r.onupgradeneeded = () => { r.result.createObjectStore('files', { keyPath: 'name' }); r.result.createObjectStore('parts', { autoIncrement: true }).createIndex('of', 'of'); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
db.catch(() => {});
async function tx(stores, mode, fn) { const t = (await db).transaction(stores, mode); let out; const done = new Promise((res, rej) => { t.oncomplete = () => res(out && 'result' in out ? out.result : out); t.onerror = t.onabort = () => rej(t.error); }); out = fn(t); return done; }
const kindOf = n => /\.(mp4|mov|mts|webm|mxf|m2ts)$/i.test(n) ? 'video' : /\.(arw|cr2|cr3|dng)$/i.test(n) ? 'raw' : 'photo';
const urls = new Map(), url = n => urls.get(n) || 'data:,';
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };
async function keep(name, blob) {
  const names = new Set(await tx(['files'], 'readonly', t => t.objectStore('files').getAllKeys())); let n = name; for (let i = 2; names.has(n); i++) n = name.replace(/(\.\w+)?$/, `-${i}$1`);
  await tx(['files'], 'readwrite', t => t.objectStore('files').put({ name: n, blob: new Blob([blob], { type: TYPES[n.split('.').pop().toLowerCase()] || '' }), time: Date.now() }));
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); return n;
}
async function put(q, body) { // recordings arrive in pieces, so a long one never sits in memory
  if (q.start && q.end) return keep(q.name, body);
  if (q.start) await clear(q.name);
  await tx(['parts'], 'readwrite', t => t.objectStore('parts').add({ of: q.name, blob: body })); if (!q.end) return '';
  const all = await tx(['parts'], 'readonly', t => t.objectStore('parts').index('of').getAll(q.name)), n = await keep(q.name, new Blob(all.map(p => p.blob))); await clear(q.name); return n;
}
const clear = n => tx(['parts'], 'readwrite', t => { t.objectStore('parts').index('of').openCursor(IDBKeyRange.only(n)).onsuccess = e => { const c = e.target.result; if (c) { c.delete(); c.continue(); } }; });
async function list() {
  const all = await tx(['files'], 'readonly', t => t.objectStore('files').getAll()); for (const f of all) if (!urls.has(f.name)) urls.set(f.name, URL.createObjectURL(f.blob));
  return all.map(f => ({ name: f.name, kind: kindOf(f.name), size: f.blob.size, time: f.time })).sort((a, b) => b.time - a.time);
}

/* ---- USB: Sony's PC Remote over WebUSB (Chrome and Edge) */
const links = new Map(), known = [];
class Usb {
  constructor(d) { this.d = d; this.tid = 0; }
  async open() {
    const d = this.d; await d.open(); if (!d.configuration) await d.selectConfiguration(1);
    const i = d.configuration.interfaces.find(i => i.alternates.some(a => a.interfaceClass === 6)); if (!i) throw new Error('The camera is not in PC Remote. Set USB Connection to PC Remote, then plug it in again.');
    try { await d.claimInterface(i.interfaceNumber); } catch (e) { throw new Error('Another app on this computer is holding the camera. Quit Photos, Image Capture and Imaging Edge, plug the camera in again and retry. On a Mac the A7S Monitor app avoids this.'); }
    const ep = i.alternates.find(a => a.interfaceClass === 6).endpoints.filter(e => e.type === 'bulk'); this.in = ep.find(e => e.direction === 'in'); this.out = ep.find(e => e.direction === 'out');
    const { rc } = await this.send(0x1002, [1]); if (rc !== 0x2001 && rc !== 0x201e) throw new Error('The camera refused the connection. Unplug it, plug it in again and retry.');
  }
  box(kind, code, tid, body) { const b = new Uint8Array(12 + body.length), v = new DataView(b.buffer); v.setUint32(0, b.length, true); v.setUint16(4, kind, true); v.setUint16(6, code, true); v.setUint32(8, tid, true); b.set(body, 12); return b; }
  async write(b) { const r = await this.d.transferOut(this.out.endpointNumber, b); if (r.status !== 'ok') throw new Error('stall'); if (b.length % this.out.packetSize === 0) await this.d.transferOut(this.out.endpointNumber, new Uint8Array(0)); }
  async chunk(n) { const r = await this.d.transferIn(this.in.endpointNumber, n); if (r.status === 'stall') { await this.d.clearHalt('in', this.in.endpointNumber); throw new Error('The camera did not answer'); } return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength); }
  async read() {
    let c; do c = await this.chunk(65536); while (!c.length); if (c.length < 12) throw new Error('The camera did not answer');
    const v = new DataView(c.buffer, c.byteOffset), size = v.getUint32(0, true), all = new Uint8Array(Math.max(size, c.length)); all.set(c); let at = c.length; const p = this.in.packetSize;
    while (at < size) { const x = await this.chunk(Math.min(1 << 20, Math.ceil((size - at) / p) * p)); all.set(x.subarray(0, all.length - at), at); at += x.length; }
    return { kind: v.getUint16(4, true), code: v.getUint16(6, true), tid: v.getUint32(8, true), data: all.subarray(12, size), more: c.length > size ? c.subarray(size) : null };
  }
  async send(code, params, out) {
    const tid = ++this.tid, p = new Uint8Array(params.length * 4), v = new DataView(p.buffer); params.forEach((x, i) => v.setUint32(i * 4, x, true));
    await this.write(this.box(1, code, tid, p)); if (out) await this.write(this.box(2, code, tid, out));
    let data = new Uint8Array(0); for (;;) { const r = await this.read(); if (r.kind === 2) data = r.data; else if (r.kind === 3) { if (r.tid && r.tid < tid) continue; return { rc: r.code, data }; } }
  }
  async close() { try { await this.d.close(); } catch (e) { /* unplugged */ } }
}
async function openUsb(b) {
  if (!navigator.usb) throw new Error('This browser can’t control cameras over USB. Use Chrome or Edge on a computer or an Android phone.');
  let d = b.addr ? known[+b.addr] : null;
  if (!d) try { d = await navigator.usb.requestDevice({ filters: [{ vendorId: 0x054c }] }); } catch (e) { throw new Error('No camera was chosen. Set USB Connection to PC Remote, plug the camera in and pick it from the list.'); }
  const l = new Usb(d); try { await l.open(); } catch (e) { await l.close(); throw /^(The|Another)/.test(e.message) ? e : new Error('The camera did not answer. Unplug it, plug it in again and retry.'); }
  links.set(b.sid, l); return d.productName || 'Sony USB';
}

/* ---- clean window: frames and settings go to it over a channel */
const ch = new BroadcastChannel('a7s-out'), frames = new Map(); let state = null, seq = 0, watched = 0, wake = [];
ch.onmessage = e => { const m = e.data; if (m.watch) { if (!OUT) { watched = Date.now(); if (state) ch.postMessage({ state }); } } else if (!OUT) return; else if (m.state) { state = m.state; seq++; } else if (m.jpg) { const f = frames.get(m.sid) || { n: 0 }; f.n++; f.jpg = m.jpg; frames.set(m.sid, f); wake.splice(0).forEach(w => w()); } };
if (OUT) { const hi = () => ch.postMessage({ watch: 1 }); hi(); setInterval(hi, 1500); }
const later = ms => new Promise(r => { wake.push(r); setTimeout(r, ms); }), none = () => new Response(null, { status: 204 });

async function api(path, q = {}, opt = {}) {
  const b = q.b ? unpack(q.b) : {}, post = opt.method === 'POST';
  switch (path) {
    case 'info': return json({ kind: 'web', viewer: false, links: [], mediaKey: '1', usb: !!navigator.usb });
    case 'store': if (post) { localStorage.a7s = opt.body; return json(true); } return new Response(localStorage.a7s || 'null');
    case 'find': if (navigator.usb) for (const d of await navigator.usb.getDevices()) if (d.vendorId === 0x054c && !known.includes(d)) known.push(d);
      return json(known.map((d, i) => ({ kind: 'usb', name: d.productName || 'Sony USB', addr: String(i), ok: !d.gone })).filter(d => d.ok));
    case 'open': return b.kind === 'usb' ? json({ name: await openUsb(b) }) : fail('Wi-Fi cameras need the Mac app');
    case 'close': { const l = links.get(q.sid); links.delete(q.sid); if (l) await l.close(); return json(true); }
    case 'ptp': { const l = links.get(b.sid); if (!l) return fail('The camera is not connected'); const r = await l.send(b.code, b.params, b.data ? Uint8Array.from(atob(b.data), c => c.charCodeAt(0)) : null); return new Response(r.data, { headers: { 'X-Rc': r.rc } }); }
    case 'save': { const l = links.get(b.sid); if (!l || !b.ptp) return fail('The camera is not connected'); const r = await l.send(b.code, b.params); if (r.rc !== 0x2001) return fail('The camera kept that file');
      return json({ name: await put({ name: b.name, start: !b.at, end: !b.size || b.end }, new Blob([r.data])) }); }
    case 'media':
      if (!q.name) return json(await list());
      if (q.do === 'put') return json({ name: await put(q, opt.body) });
      if (q.do === 'delete') { await tx(['files'], 'readwrite', t => t.objectStore('files').delete(q.name)); URL.revokeObjectURL(url(q.name)); urls.delete(q.name); return json(true); } break;
    case 'state': if (post) { state = opt.body; ch.postMessage({ state }); return json(true); } if (q.v === String(seq)) return none(); return new Response(state || 'null', { headers: { 'X-Seq': seq } });
    case 'push': { const on = Date.now() - watched < 4000; if (on && opt.body) ch.postMessage({ sid: q.sid, jpg: opt.body }); return new Response('true', { headers: on ? { 'X-Viewers': '1' } : {} }); }
    case 'frame': { let f = frames.get(q.sid); if (!f || f.n === +q.after) { await later(2000); f = frames.get(q.sid); } return !f || f.n === +q.after ? none() : new Response(f.jpg, { headers: { 'X-Seq': f.n } }); }
    case 'cmds': await new Promise(r => setTimeout(r, 60000)); return none();
    case 'cards': return json([]);
    case 'import': return json({ busy: false });
  }
  return fail('Not available on the website');
}
if (navigator.usb) navigator.usb.addEventListener('disconnect', e => { e.device.gone = true; const i = known.indexOf(e.device); if (i >= 0) known[i] = { gone: true }; });
if ('serviceWorker' in navigator && !OUT) navigator.serviceWorker.register('sw.js').catch(() => {});
return { api, url };
})();
