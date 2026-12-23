(async function () {
'use strict';
const $ = s => document.querySelector(s), { WifiCamera, PtpCamera, CanonCamera, CardReader, Steady, sleep } = Core, VERSION = '3.3';
const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const k in props) k in e && k !== 'list' ? e[k] = props[k] : e.setAttribute(k, props[k]); e.append(...kids.filter(x => x != null)); return e; };

/* ---------------------------------------------------------------- host --
   The Mac helper and the iPhone app both answer these same addresses. */
const query = new URLSearchParams(location.search), token = query.get('k') || '', OUT = query.has('out');
const native = window.webkit && webkit.messageHandlers && webkit.messageHandlers.store ? webkit.messageHandlers : null;
const enc = o => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64 = u => { let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(s); };
async function api(path, q = {}, opt = {}) {
  const r = window.WebHost ? await WebHost.api(path, q, opt) : await fetch('/api/' + path + '?' + new URLSearchParams(q), { cache: 'no-store', ...opt, headers: { 'X-A7S': token || '1' } });
  if (!r.ok) throw new Error((await r.text()).trim() || 'Error ' + r.status);
  return r;
}
const host = {
  async rpc(url, body, timeout) { return (await api('rpc', { b: enc({ url, body: JSON.stringify(body), timeout }) })).json(); },
  async http(url, method, body, timeout) { const r = await api('rpc', { b: enc({ url, method, body, timeout }) }); return { status: +r.headers.get('X-Status') || 200, data: new Uint8Array(await r.arrayBuffer()) }; },
  startStream: (sid, url) => api('stream', { b: enc({ sid, url }) }),
  stopStream: sid => api('stream', { stop: 1, sid }),
  async ptp(sid, code, params, bytes) { const r = await api('ptp', { b: enc({ sid, code, params, data: bytes ? b64(bytes) : '' }) }); return { rc: +r.headers.get('X-Rc'), data: new Uint8Array(await r.arrayBuffer()) }; },
  closePtp: sid => api('close', { sid }),
};
let info = { kind: 'mac', links: [], mediaKey: '' }, stopped = false;
try { info = await (await api('info')).json(); } catch (e) { stopped = true; }
const web = info.kind === 'web', MACAPP = 'A7S-Monitor-Mac.zip', REPO = 'https://github.com/sebastiendive728-droid/a7s-monitor';
const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || /Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1, handheld = web && (apple || /Android/.test(navigator.userAgent)), thing = /iPhone/.test(navigator.userAgent) ? 'iPhone' : apple ? 'iPad' : 'phone';
const ios = info.kind === 'ios', viewer = !!info.viewer || OUT, control = !viewer; // a viewer shows what the Mac is showing
if (OUT) document.body.classList.add('out');

/* ------------------------------------------------------------ settings -- */
const NEUTRAL = { base: 'camera', black: 0, gamma: 0, contrast: 0, sat: 0, temp: 0, tint: 0, roll: 0, notes: '', lut: null, lutName: '' };
const BUILTIN = [
  { id: 'off', name: 'Camera picture', ...NEUTRAL },
  { id: 'slog', name: 'S-Log2 to Rec.709', ...NEUTRAL, base: 'slog2' },
  { id: 'soft', name: 'Soft film', ...NEUTRAL, black: 12, contrast: -10, sat: -14, temp: 8, roll: 45 },
  { id: 'punch', name: 'Punchy', ...NEUTRAL, contrast: 24, sat: 18, roll: 25 },
  { id: 'mono', name: 'Black and white', ...NEUTRAL, sat: -100, contrast: 14 },
];
const S = { zebra: false, zebraMode: 'high', zebraLevel: 95, peak: false, peakSens: 2, peakCol: 'red', false: false, scope: false, scopeType: 'wave', guides: false, guide: '2.39', thirds: true, flip: false, gate: false, squeeze: 1, boxes: ['16:9'], look: 'off', looks: [],
  tools: ['zebra', 'peak', 'af', 'zoom', 'scope', 'look', 'audio', 'stab'], strip: ['shutter', 'iris', 'iso', 'ev', 'wb', 'photo', 'record'], side: 'right', af: false, stab: false, rs: false, readout: 60, recRes: 'source', recFmt: 'mp4', recRate: 'high', recLook: false,
  audio: { wind: false, voice: false, listen: false, volume: 80, sink: '' }, quality: 'mid', preview: false, auto: true, user: '', prints: {}, outFill: true, outFlip: false };
try { const s = native ? window.__store : await (await api('store')).json(); if (s) Object.assign(S, s); } catch (e) { /* first run */ }
S.gate = false; const STOCK = { tools: [...S.tools], strip: [...S.strip] };
if (viewer && !OUT) try { // a phone keeps its own tools, plus the Mac's looks
  const own = JSON.parse(localStorage.a7s || 'null'); if (own) { const mac = S.looks; Object.assign(S, own, { gate: false }); S.looks = [...mac, ...own.looks.filter(l => !mac.some(m => m.id === l.id))]; }
} catch (e) { /* storage off */ }
if (OUT) Object.assign(S, { zebra: false, peak: false, false: false, scope: false, guides: false });
let saveT; const save = () => { if (OUT) return; clearTimeout(saveT); saveT = setTimeout(() => { const j = JSON.stringify(S); if (native) native.store.postMessage(j); else if (viewer) { try { localStorage.a7s = j; } catch (e) { /* storage off */ } } else { api('store', {}, { method: 'POST', body: j }).catch(() => {}); publish(true); } }, 400); };
const looks = () => [...BUILTIN, ...S.looks];
const look = () => (OUT && outState.look) || looks().find(l => l.id === S.look) || BUILTIN[0];
let outState = {};

/* ------------------------------------------------------------- cameras -- */
const view = $('#view'), over = $('#over'), stage = $('#stage'), scope = $('#scope');
let G; try { G = MonitorGL(view); } catch (e) { $('#lead').textContent = e.message; return; }
let cams = [], active = null, grid = false, tiles = [], zoom = 1, mid = [.5, .5], dirty = true, nextId = 1;
const small = el('canvas', { width: 240, height: 135 }), sctx = small.getContext('2d', { willReadFrequently: true });
const PEAK = { red: [1, .1, .1], green: [.15, 1, .3], blue: [.25, .5, 1], white: [1, 1, 1] };
const applyLut = () => { const l = look(); if (l.base === 'lut' && l.lut) G.setLut(Core.unpackLut(l.lut)); };
applyLut();

// One connected camera: `cam` holds its controls (or null when the cable carries only a picture).
class Source {
  constructor(name, kind) { this.id = 's' + (viewer ? '' : Date.now().toString(36)) + nextId++; this.name = name; this.kind = kind; this.w = 16; this.h = 9; this.last = performance.now(); this.n = 0; this.fps = 0; this.live = true; this.note = 'Waiting for picture'; }
  frame(img, w, h) {
    if (!this.live || this.cam && this.cam.lost) return;
    if (w !== this.w || h !== this.h) { this.w = w; this.h = h; layout(); }
    this.settle(img); G.upload(this.id, img, w, h); this.last = performance.now(); this.n++; dirty = true; if (this.note) { this.note = ''; if (grid) layout(); }
    if (this === active && S.scope && this.last - lastScope > (S.quality === 'fast' ? 200 : 90)) { lastScope = this.last; sctx.drawImage(img, 0, 0, 240, 135); drawScope(); }
    if (this.rec && this.rec.draw) this.rec.draw(img, w, h);
    if (control && this.kind !== 'wifi') relay(this, img, w, h);
    if (this === active && !toastOn) $('#msg').textContent = '';
  }
  settle(img) { // measure how the picture moved, for stabilising and for straightening rolling shutter
    if (!S.stab && !S.rs) { this.shift = this.shear = null; return; }
    if (!this.steady) { this.steady = new Steady(); this.eye = el('canvas', { width: 160, height: 90 }).getContext('2d', { willReadFrequently: true }); }
    const now = performance.now(); this.gap = this.gap ? this.gap * .9 + Math.min(200, now - this.last) * .1 : 40;
    this.eye.drawImage(img, 0, 0, 160, 90); const sh = this.steady.next(this.eye.getImageData(0, 0, 160, 90).data, .08), v = this.steady.v;
    this.shift = S.stab ? [...sh] : null; const k = Math.min(1, S.readout / 100 * 30 / this.gap), lim = x => Math.max(-.08, Math.min(.08, x * k)); this.shear = S.rs ? [lim(v[0]), lim(v[1])] : null;
  }
  get crop() { return S.stab ? 1 / .84 : S.rs ? 1 / .94 : 1; }
  async jpeg(bytes) { const b = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' })); this.frame(b, b.width, b.height); b.close(); }
}
let lastScope = 0;
function addCam(s) {
  cams.push(s); if (cams.length > 1 && !viewer) grid = true; select(s); $('#start').hidden = true; $('#monitor').hidden = false; paintAll(); publish();
  try { if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(() => {}); } catch (e) { /* optional */ }
}
function dropCam(s) {
  s.live = false; if (s.rec) s.rec.stop(); if (s.stop) s.stop(); if (s.cam && s.cam.close) s.cam.close().catch(() => {});
  cams = cams.filter(x => x !== s); G.drop(s.id); if (cams.length < 2) grid = false; if (active === s) select(cams[0] || null);
  if (!cams.length && control) { $('#monitor').hidden = true; $('#start').hidden = false; home(); } paintAll(); publish();
}
function select(s) { active = s; zoom = 1; mid = [.5, .5]; hideOpts(); paintExpo(); showInfo(); layout(); if (s) $('#msg').textContent = s.note; publish(); }
document.addEventListener('visibilitychange', () => { if (!document.hidden && cams.length && navigator.wakeLock) navigator.wakeLock.request('screen').catch(() => {}); });

const aspect = s => s.w * (S.gate ? S.squeeze : 1) / s.h, DPR = () => Math.min({ fast: 1, mid: 2, high: 3 }[S.quality], devicePixelRatio || 1);
function layout() {
  const b = stage.getBoundingClientRect(); if (!b.width) return;
  const list = grid ? cams : active ? [active] : [], n = list.length, d = DPR(), gap = grid ? 4 : 0;
  // Pick the number of columns that gives the biggest pictures.
  let best = { a: 0 }; for (let c = 1; c <= n; c++) { const r = Math.ceil(n / c), w = (b.width - gap * (c - 1)) / c, h = (b.height - gap * (r - 1)) / r, a = Math.min(w, h * 16 / 9); if (a > best.a) best = { a, c, w, h, r }; }
  tiles = list.map((s, i) => {
    const row = Math.floor(i / best.c), inRow = row === best.r - 1 ? n - row * best.c : best.c, cx = (i % best.c) * (best.w + gap) + (best.c - inRow) * (best.w + gap) / 2, cy = row * (best.h + gap), k = aspect(s);
    let w = Math.min(best.w, best.h * k), h = w / k, x = cx + (best.w - w) / 2, y = cy + (best.h - h) / 2;
    if (OUT && outState.fill) { const f = Math.max(b.width / w, b.height / h); w *= f; h *= f; x = (b.width - w) / 2; y = (b.height - h) / 2; }
    return { s, x, y, w, h };
  });
  for (const c of [view, over]) { const w = Math.round(b.width * d), h = Math.round(b.height * d); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } }
  drawGuides(d, b); dirty = true;
}
new ResizeObserver(layout).observe(stage);
(function render() {
  requestAnimationFrame(render); if (!dirty || !cams.length) return; dirty = false;
  const lv = S.zebraLevel / 100, skin = S.zebraMode === 'skin', d = DPR();
  G.draw({ look: look(), dpr: d, flip: OUT ? outState.flip : S.flip, false: S.false, zebra: S.zebra, zebraLo: skin ? lv - .05 : lv - .002, zebraHi: skin ? lv + .05 : 2, peak: S.peak, peakT: [.16, .10, .06][S.peakSens - 1], peakC: PEAK[S.peakCol] },
    tiles.map(t => ({ id: t.s.id, x: Math.round(t.x * d), y: Math.round(t.y * d), w: Math.round(t.w * d), h: Math.round(t.h * d), zoom: (grid ? 1 : zoom) * t.s.crop, mid: grid ? [.5, .5] : mid, shift: t.s.shift, shear: t.s.shear })));
})();
const RATIO = { '2.39': 2.39, '1.85': 1.85, '16:9': 16 / 9, '3:2': 1.5, '1:1': 1, '4:5': .8, '9:16': 9 / 16 };
function drawGuides(d, b) {
  const c = over.getContext('2d'); c.setTransform(d, 0, 0, d, 0, 0); c.clearRect(0, 0, b.width, b.height); c.font = '600 13px -apple-system,system-ui,sans-serif';
  const box = (t, r) => { let w = t.w, h = w / r; if (h > t.h) { h = t.h; w = h * r; } return [t.x + (t.w - w) / 2, t.y + (t.h - h) / 2, w, h]; };
  for (const t of tiles) {
    if (S.guides) {
      const [x, y, w, h] = box(t, RATIO[S.guide]); c.fillStyle = '#000a'; c.beginPath(); c.rect(t.x, t.y, t.w, t.h); c.rect(x, y, w, h); c.fill('evenodd');
      c.lineWidth = 1; c.strokeStyle = '#fffc'; if (w < t.w - 2 || h < t.h - 2) c.strokeRect(x + .5, y + .5, w - 1, h - 1);
      c.beginPath(); if (S.thirds) for (const i of [1, 2]) { c.moveTo(x + w * i / 3, y); c.lineTo(x + w * i / 3, y + h); c.moveTo(x, y + h * i / 3); c.lineTo(x + w, y + h * i / 3); }
      c.strokeStyle = '#fff7'; c.stroke(); const mx = t.x + t.w / 2, my = t.y + t.h / 2; c.beginPath(); c.moveTo(mx - 9, my); c.lineTo(mx + 9, my); c.moveTo(mx, my - 9); c.lineTo(mx, my + 9); c.strokeStyle = '#fffc'; c.stroke();
    }
    if (S.gate) S.boxes.forEach((r, i) => { const [x, y, w, h] = box(t, RATIO[r]); c.strokeStyle = c.fillStyle = ['#ffc23d', '#5fd4ff', '#ff8ad0', '#9be564', '#fff'][i % 5]; c.lineWidth = 1.5; c.strokeRect(x + 1, y + 1, w - 2, h - 2); c.fillText(r, x + 7, y + 18 + i * 16); });
    const f = t.s.mark; if (f) { const k = Math.min(t.w, t.h) * .09; c.strokeStyle = { busy: '#ffc23d', ok: '#7ee06b', no: '#ff5a50' }[f.state]; c.lineWidth = 2; c.strokeRect(t.x + f.at[0] * t.w - k, t.y + f.at[1] * t.h - k, k * 2, k * 2); }
    if (grid) {
      if (t.s === active) { c.strokeStyle = '#ffc23d'; c.lineWidth = 2; c.strokeRect(t.x + 1, t.y + 1, t.w - 2, t.h - 2); }
      const live = t.s.cam && t.s.cam.recording || t.s.rec, txt = (live ? '● ' : '') + t.s.name + (t.s.note ? '  ' + t.s.note : ''); c.fillStyle = '#000a'; c.fillRect(t.x + 6, t.y + t.h - 28, Math.min(t.w - 12, c.measureText(txt).width + 16), 22); c.fillStyle = live ? '#ff6b62' : '#fff'; c.fillText(txt, t.x + 14, t.y + t.h - 12, t.w - 28);
    }
  }
}
function drawScope() {
  const d = sctx.getImageData(0, 0, 240, 135).data, w = 240, h = 120, c = scope.getContext('2d');
  if (scope.width !== w) { scope.width = w; scope.height = h; }
  if (S.scopeType === 'wave') {
    const im = c.createImageData(w, h), a = im.data;
    for (let i = 0; i < d.length; i += 4) { const y = (.2126 * d[i] + .7152 * d[i + 1] + .0722 * d[i + 2]) / 255, o = ((h - 1 - Math.round(y * (h - 1))) * w + (i >> 2) % w) * 4; a[o] = Math.min(255, a[o] + 70); a[o + 1] = Math.min(255, a[o + 1] + 85); a[o + 2] = Math.min(255, a[o + 2] + 70); a[o + 3] = 255; }
    c.putImageData(im, 0, 0); c.fillStyle = '#fff4'; for (const v of [.25, .5, .75]) c.fillRect(0, h * v, w, .5);
    if (S.zebra) { c.fillStyle = '#ffc23d'; c.fillRect(0, h * (1 - S.zebraLevel / 100), w, 1); }
  } else {
    const n = [0, 1, 2].map(() => new Float32Array(120)); for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) n[k][Math.min(119, d[i + k] * 120 >> 8)]++;
    c.clearRect(0, 0, w, h); c.globalCompositeOperation = 'lighter'; const m = 32400 / 26;
    ['#e33', '#2c4', '#46f'].forEach((q, k) => { c.fillStyle = q; for (let i = 0; i < 120; i++) { const v = Math.min(1, Math.sqrt(n[k][i] / m) * .7) * h; c.fillRect(i * 2, h - v, 2, v); } }); c.globalCompositeOperation = 'source-over';
  }
}

scope.onclick = e => { e.stopPropagation(); S.scopeType = S.scopeType === 'wave' ? 'hist' : 'wave'; save(); drawScope(); if (opts.tool === 'scope') showOpts('scope'); };

// One picture: tap to punch in for focus, drag to look around. Several: tap one to control it, tap again to fill the screen.
let drag = null;
stage.onpointerdown = e => { if (e.target === scope || e.target.id === 'arrived') return; drag = { x: e.clientX, y: e.clientY, m: [...mid], far: false }; try { stage.setPointerCapture(e.pointerId); } catch (_) {} };
stage.onpointermove = e => {
  if (!drag) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.hypot(dx, dy) > 8) drag.far = true;
  if (zoom > 1 && drag.far && tiles[0]) { const f = S.flip ? -1 : 1; setMid(drag.m[0] - f * dx / tiles[0].w / zoom, drag.m[1] - dy / tiles[0].h / zoom); }
};
stage.onpointercancel = () => drag = null;
stage.onpointerup = e => {
  if (!drag) return; const far = drag.far; drag = null; if (far || !tiles.length || OUT) return;
  if (!opts.hidden) { hideOpts(); return; }
  const b = stage.getBoundingClientRect(), px = e.clientX - b.left, py = e.clientY - b.top, t = tiles.find(t => px >= t.x && px <= t.x + t.w && py >= t.y && py <= t.y + t.h);
  if (grid) { if (!t) return; if (t.s === active) grid = false; select(t.s); paintAll(); return; }
  if (S.af) { if (t) focusOn(t, (px - t.x) / t.w, (py - t.y) / t.h); return; }
  if (zoom > 1) { zoom = 1; mid = [.5, .5]; } else { if (!t) return; let x = (px - t.x) / t.w; if (S.flip) x = 1 - x; zoom = 3; setMid(x, (py - t.y) / t.h); }
  dirty = true; paintTools(); showInfo();
};
// Touch to focus. If you tap again before the camera is done, only the newest spot counts.
function focusOn(t, x, y) {
  const s = t.s, c = s.cam; if (!c || !c.canFocus) { toast(!c || s.kind === 'cable' ? 'HDMI and webcam cables can’t control focus. Connect with USB control or Wi-Fi.' : 'This camera does not let an app move the focus point in this mode. Check that autofocus is on.'); return; }
  const at = [x, y], z = (grid ? 1 : zoom) * s.crop, m = grid ? [.5, .5] : mid, fx = S.flip ? 1 - x : x, clamp = v => Math.min(1, Math.max(0, v)); s.want = { at, x: clamp((fx - .5) / z + m[0]), y: clamp((y - .5) / z + m[1]) };
  s.mark = { at, state: 'busy' }; redraw(); if (s.focusing) return; s.focusing = true;
  (async () => { while (s.want) { const w = s.want; s.want = null; let state = 'ok'; try { await c.focusAt(w.x, w.y); } catch (e) { state = 'no'; if (e.code !== 'nofocus') note(e); } if (!s.want) { s.mark = { at: w.at, state }; redraw(); const m = s.mark; setTimeout(() => { if (s.mark === m) { s.mark = null; redraw(); } }, 1400); } } s.focusing = false; })();
}
const redraw = () => layout();
const setZoom = z => { zoom = Math.min(8, Math.max(1, z)); setMid(mid[0], mid[1]); showInfo(); const b = $('#t-zoom'); if (b) b.setAttribute('aria-pressed', zoom > 1); };
const setMid = (x, y) => { const r = .5 / zoom, c = v => Math.min(1 - r, Math.max(r, v)); mid = [c(x), c(y)]; dirty = true; };

/* --------------------------------------------------------------- tools -- */
const svg = d => { const t = document.createElement('template'); t.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`; return t.content.firstChild; };
const TOOLS = {
  zebra: ['Zebra', '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M5 17 15 5M11 19 21 8M3 11l5-6"/>'],
  peak: ['Focus', '<path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/><circle cx="12" cy="12" r="4"/>'],
  false: ['False color', '<circle cx="9" cy="9" r="5.5"/><circle cx="15" cy="9" r="5.5"/><circle cx="12" cy="15" r="5.5"/>'],
  scope: ['Scope', '<path d="M3 20h18M4 16c2 0 2-10 4.500-10S11 14 13 14s2-5 4-5 2 4 3 7"/>'],
  guides: ['Frame', '<rect x="3" y="5" width="18" height="14" rx="1"/><path d="M9 5v14M15 5v14M3 9.700h18M3 14.300h18"/>'],
  gate: ['Open gate', '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><path d="M4 9.500h16M4 14.500h16" stroke-dasharray="2 3"/>'],
  look: ['Look', '<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h7M15 17h5"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="13" cy="17" r="2"/>'],
  flip: ['Flip', '<path d="M12 3v18M9 7 3 17h6zM15 7l6 10h-6z"/>'],
};
Object.assign(TOOLS, {
  af: ['Touch focus', '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/><circle cx="12" cy="12" r="7"/>'],
  zoom: ['Zoom', '<circle cx="10.500" cy="10.500" r="6.500"/><path d="m15.500 15.500 5 5M10.500 8v5M8 10.500h5"/>'],
  audio: ['Audio', '<path d="M4 10v4h3l5 4V6L7 10zM15.500 9a4 4 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11"/>'],
  stab: ['Stabilize', '<rect x="6" y="7" width="12" height="10" rx="1.500"/><path d="M3 9v6M21 9v6M9 4h6M9 20h6"/>'],
  rs: ['Skew fix', '<path d="M8 4h12L16 20H4z"/><path d="M12 4v16" stroke-dasharray="2 3"/>'],
  rec: ['Recording', '<rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 11 6-3v8l-6-3z"/>'],
}); TOOLS.peak[0] = 'Peaking';
if (ios) delete TOOLS.audio; S.tools = S.tools.filter(k => TOOLS[k]);
const opts = $('#opts'); opts.tool = '';
const QUAL = { fast: ['Fast', 'Low resolution, least delay'], mid: ['Balanced', 'Good picture, little delay'], high: ['Sharp', 'Best picture, more delay'] };
function paintTools() {
  const key = S.tools.join(); if ($('#tools').key !== key) { $('#tools').key = key; $('#tools').replaceChildren(...S.tools.map(k => el('button', { className: 'tool', id: 't-' + k, onclick: () => tool(k) }, svg(TOOLS[k][1]), TOOLS[k][0])), el('button', { className: 'tool', id: 't-more', onclick: moreSheet }, svg('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'), 'More')); }
  for (const k of S.tools) $('#t-' + k).setAttribute('aria-pressed', isOn(k));
  scope.hidden = !S.scope; const m = $('#monitor').classList; m.toggle('scoped', S.scope); m.toggle('tall', grid || S.gate); m.toggle('left', S.side === 'left'); layout(); dirty = true;
}
const isOn = k => k === 'look' ? S.look !== 'off' : k === 'zoom' ? zoom > 1 : k === 'audio' ? audio.on || !!hearing : k === 'rec' ? false : !!S[k];
const paintAll = () => { paintTools(); paintExpo(); showInfo(); };
async function tool(k) {
  if (k === 'look') { hideOpts(); return lookSheet(); } if (k === 'audio') return audioSheet(); if (k === 'rec') return recSheet(); if (k === 'zoom') return opts.tool === 'zoom' ? hideOpts() : showOpts('zoom');
  if (k === 'stab' || k === 'rs') for (const s of cams) if (s.steady) s.steady.reset();
  S[k] = !S[k]; save(); paintTools(); if (S[k] && !['flip', 'af', 'stab'].includes(k)) showOpts(k); else if (opts.tool === k) hideOpts();
  if (k === 'gate') for (const s of cams) if (s.cam && s.cam.openGate) act(s.cam.openGate(S.gate));
  if (k === 'gate' && S.gate) setTimeout(() => { if (S.gate && active && active.kind !== 'demo' && active.w / active.h > 1.6) toast('This picture is already cropped to 16:9. Set the camera to photo mode at 3:2 to see the whole sensor.'); }, 5000);
}
const hideOpts = () => { opts.hidden = true; opts.tool = ''; document.querySelectorAll('.ex.open').forEach(x => x.classList.remove('open')); };
const chip = (label, on, fn, extra = {}) => el('button', { className: 'chip', onclick: fn, 'aria-pressed': !!on, ...extra }, label);
function showOpts(k) {
  hideOpts(); opts.tool = k; opts.hidden = false; const again = fn => () => { fn(); save(); paintTools(); showOpts(k); };
  if (k === 'zebra') {
    const out = el('output', {}, S.zebraLevel + '%');
    opts.replaceChildren(chip('Highlights', S.zebraMode === 'high', again(() => { S.zebraMode = 'high'; S.zebraLevel = 95; })), chip('Skin', S.zebraMode === 'skin', again(() => { S.zebraMode = 'skin'; S.zebraLevel = 65; })),
      el('input', { type: 'range', min: 30, max: 100, step: 1, value: S.zebraLevel, 'aria-label': 'Zebra level', oninput: e => { S.zebraLevel = +e.target.value; out.textContent = S.zebraLevel + '%'; dirty = true; save(); } }), out);
  } else if (k === 'peak') opts.replaceChildren(...['Low', 'Medium', 'High'].map((n, i) => chip(n, S.peakSens === i + 1, again(() => S.peakSens = i + 1))), ...Object.keys(PEAK).map(c => chip(c[0].toUpperCase() + c.slice(1), S.peakCol === c, again(() => S.peakCol = c))));
  else if (k === 'false') opts.replaceChildren(...[['#6b1a99', 'Crushed'], ['#1a4dd9', 'Very dark'], ['#33b340', 'Mid grey'], ['#f28ca6', 'Skin'], ['#fad926', 'Near clip'], ['#f21f1a', 'Clipped']].map(([c, n]) => { const i = el('i'); i.style.background = c; return el('span', { className: 'key' }, i, n); }));
  else if (k === 'scope') opts.replaceChildren(chip('Waveform', S.scopeType === 'wave', again(() => S.scopeType = 'wave')), chip('Histogram', S.scopeType === 'hist', again(() => S.scopeType = 'hist')));
  else if (k === 'guides') opts.replaceChildren(...Object.keys(RATIO).map(a => chip(a, S.guide === a, again(() => S.guide = a))), chip('Thirds', S.thirds, again(() => S.thirds = !S.thirds)));
  else if (k === 'zoom') {
    const c = active && active.cam, out = el('output', {}, zoom.toFixed(1) + '×'), sl = el('input', { type: 'range', min: 1, max: 8, step: .1, value: zoom, 'aria-label': 'Digital zoom', oninput: e => { setZoom(+e.target.value); out.textContent = zoom.toFixed(1) + '×'; } });
    const hold = (label, d, name) => { const b = chip(label, false, null, { 'aria-label': name }); let on = false; const stop = () => { if (on) { on = false; act(c.zoom(0)); } }; b.onpointerdown = e => { on = true; b.setPointerCapture(e.pointerId); act(c.zoom(d)); }; b.onpointerup = b.onpointercancel = b.onlostpointercapture = stop; return b; };
    opts.replaceChildren(...(c && c.canZoom ? [el('span', {}, 'Lens'), hold('W', -1, 'Zoom lens out, press and hold'), hold('T', 1, 'Zoom lens in, press and hold')] : []), el('span', {}, 'Digital'), sl, out, chip('1×', zoom === 1, () => { setZoom(1); showOpts('zoom'); }));
  } else if (k === 'rs') { const o = el('output', {}, S.readout + '%'); opts.replaceChildren(el('span', {}, 'Correction'), el('input', { type: 'range', min: 10, max: 100, value: S.readout, 'aria-label': 'Rolling shutter correction', oninput: e => { S.readout = +e.target.value; o.textContent = S.readout + '%'; save(); } }), o); }
  else if (k === 'gate') opts.replaceChildren(el('span', {}, 'Crops'), ...Object.keys(RATIO).map(a => chip(a, S.boxes.includes(a), again(() => S.boxes = S.boxes.includes(a) ? S.boxes.filter(x => x !== a) : [...S.boxes, a]))), el('span', {}, 'Squeeze'), ...[1, 1.33, 1.5, 1.8, 2].map(q => chip(q + '×', S.squeeze === q, again(() => S.squeeze = q))));
}
async function setQuality(q) { S.quality = q; save(); paintTools(); for (const s of cams) { if (s.cam && s.cam.setQuality) act(s.cam.setQuality(q)); if (s.setQuality) act(s.setQuality(q)); } }

/* ------------------------------------------------------------ exposure -- */
const EX = { shutter: 'Shutter', iris: 'Iris', iso: 'ISO', ev: 'EV', wb: 'White bal.' };
const WB = { 'Auto WB': 'Auto', 'Daylight': 'Day', 'Incandescent': 'Tungsten', 'Fluorescent: Warm White (-1)': 'Fluor. −1', 'Fluorescent: Cool White (0)': 'Fluor. 0', 'Fluorescent: Day White (+1)': 'Fluor. +1', 'Fluorescent: Daylight (+2)': 'Fluor. +2', 'Color Temperature': 'Kelvin' };
const nice = (k, v) => v === undefined || v === '' ? '–' : k === 'iris' && v !== '--' ? 'f/' + v : k === 'wb' ? WB[v] || v : String(v);
const targets = () => grid ? cams : active ? [active] : [];
const rolling = s => !!(s.cam && s.cam.recording || s.rec);
function paintExpo() {
  const box = $('#expo'), s = active; if (!s) { box.replaceChildren(); return; }
  const cam = s.cam, kids = cam ? Object.keys(EX).filter(k => cam.params[k] && S.strip.includes(k)).map(k => el('button', { className: 'ex' + (opts.tool === 'x-' + k ? ' open' : ''), onclick: () => opts.tool === 'x-' + k ? hideOpts() : expoOpts(k) }, el('b', {}, nice(k, cam.params[k].value)), EX[k])) : [];
  if (!kids.length) kids.push(el('div', { className: 'note' }, cam && s.kind !== 'cable' ? 'Waiting for camera settings' : web && !navigator.usb ? 'This picture comes without camera settings.' : 'This cable carries the picture only. To change shutter and ISO here, connect with USB control' + (web ? '.' : ' or Wi-Fi.')));
  const all = targets(), on = all.some(rolling);
  if (S.strip.includes('photo')) kids.push(el('button', { id: 'shot', 'aria-label': grid ? 'Take a photo on every camera' : 'Take photo', onclick: () => all.forEach(shoot) }, svg('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.500"/>')));
  if (S.strip.includes('record')) kids.push(el('button', { id: 'rec', className: on ? 'live' : '', 'aria-label': (on ? 'Stop recording' : 'Record') + (grid ? ' on every camera' : ''), onclick: () => all.forEach(x => { if (rolling(x) === on) roll(x); }) }, el('i')));
  box.replaceChildren(...kids);
}
const WHY = { 40400: 'The camera is busy. Try again.', 40401: 'The camera is not ready. Try again.', 1: 'The camera cannot change this in its current mode. Check the mode dial.', 12: 'This camera app does not allow that.', 3: 'The camera did not accept that value.' };
const problems = []; function note(e) { problems.push(new Date().toLocaleTimeString() + ' ' + (e.code !== undefined ? e.code + ' ' : '') + (e.message || e)); problems.splice(0, problems.length - 20); }
const KEPT = { shutter: 'Put the mode dial on M or S.', iris: 'Put the mode dial on M or A, and use a lens the camera can control.', iso: 'Leave Auto ISO and scene modes, then try again.', ev: 'EV does not work in M with a fixed ISO.', wb: 'Check the white balance mode.' };
async function act(p) { try { return await p; } catch (e) { note(e); if (e.code === 'kept') return toast(`The camera kept ${nice(e.what, e.value)}. ${KEPT[e.what]}`); toast(WHY[e.code] || (/^(USB error|The camera)/.test(e.message) ? 'The camera did not accept that. Check the mode dial, then try again.' : 'The camera did not respond. Try again.')); } }
let toastT, toastOn = false; function toast(t) { const m = $('#msg'); m.textContent = t; toastOn = true; clearTimeout(toastT); toastT = setTimeout(() => { toastOn = false; if (m.textContent === t) m.textContent = active ? active.note : ''; }, 3600); }
let busy = false;
function expoOpts(k) {
  const cam = active.cam, P = cam.params[k]; hideOpts(); opts.tool = 'x-' + k; opts.hidden = false; paintExpo();
  if (!cam.can(k)) { opts.replaceChildren(el('span', {}, cam.kind === 'wifi' ? `Over Wi-Fi this camera only lets ${EX[k]} be set on its own dials. Connect with USB control to change it here.` : `${EX[k]} is set on the camera. It updates here when you change it.`)); return; }
  const go = async fn => { if (busy) return; busy = true; await act(fn()); busy = false; if (opts.tool === 'x-' + k && active && active.cam === cam) expoOpts(k); };
  const list = P.choices.map(v => chip(nice(k, v), v === P.value || (k === 'wb' && v === P.mode), () => go(() => cam.set(k, v))));
  opts.replaceChildren(...(list.length ? list : [chip('−', false, () => go(() => cam.step(k, -1)), { 'aria-label': EX[k] + ' down' }), el('b', {}, nice(k, P.value)), chip('+', false, () => go(() => cam.step(k, 1)), { 'aria-label': EX[k] + ' up' })]));
  const on = opts.querySelector('[aria-pressed=true]'); if (on) opts.scrollLeft = on.offsetLeft - opts.clientWidth / 2 + on.offsetWidth / 2;
}
function changed(s) {
  if (!cams.includes(s)) return; const c = s.cam;
  if (control && c && S.preview && s.kind !== 'demo') { if (c.recording && !s.was && !s.rec) startRec(s, 'Preview'); if (!c.recording && s.was && s.rec && s.rec.proxy) s.rec.stop(); }
  s.was = !!(c && c.recording); if (c && c.lost && s.kind !== 'wifi' && !(ios && s.usb && /^The camera/.test(s.note))) s.note = ios && s.usb ? 'Connection lost. Check the cable and that the camera is on. The picture comes back by itself.' : 'Connection lost. Disconnect it, then connect again.';
  if (s === active) { if (!toastOn && s.note) $('#msg').textContent = s.note; } paintExpo(); showInfo(); if (grid) layout(); publish();
}
let recAt = 0;
function showInfo() {
  const n = $('#info'), s = active; n.replaceChildren(); if (!s) return; const cam = s.cam, b = [];
  if (targets().some(rolling)) { recAt = recAt || Date.now(); const t = Math.floor((Date.now() - recAt) / 1000); n.append(el('b', {}, `REC ${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`), '   '); } else recAt = 0;
  if (cams.length > 1) b.push(s.name); if (cam && cam.params.mode) b.push(cam.params.mode.value);
  if (cam && cam.media && cam.media.recordableTime > 0) b.push(cam.media.recordableTime + ' min left');
  if (cam && cam.battery) b.push('Battery ' + cam.battery + '%');
  if (S.look !== 'off') b.push(look().name); if (zoom > 1) b.push(zoom + '× zoom'); if (s.fps) b.push(s.fps + ' fps');
  n.append(b.join('   '));
}
setInterval(() => { if (!cams.length) return; for (const s of cams) { s.fps = s.n; s.n = 0; } showInfo(); }, 1000);

/* ----------------------------------------------------------- recording --
   The camera records to its own card. Alongside it (or alone, when the cable has
   no controls) the monitor can keep its own copy of the picture. */
const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`; };
async function put(name, blob, q) {
  if (native) return native.media.postMessage(JSON.stringify({ name, data: b64(new Uint8Array(await blob.arrayBuffer())), ...q }));
  await api('media', { name, do: 'put', ...q }, { method: 'POST', body: blob });
}
const RES = { source: ['As it comes in', 0], '4k': ['4K', 2160], h1080: ['1080p', 1080], h720: ['720p', 720] };
const FMT = { mp4: 'MP4 (H.264)', hevc: 'MP4 (HEVC)', avchd: 'AVCHD (.MTS)', webm: 'WebM (VP9)' }, RATE = { small: ['Small files', .06], good: ['Good', .12], high: ['Best', .25] };
const typeFor = f => (window.MediaRecorder ? { hevc: ['video/mp4;codecs=hvc1.1.6.L153.B0,mp4a.40.2', 'video/mp4;codecs=hvc1.1.6.L153.B0,opus', 'video/mp4;codecs=hvc1,mp4a.40.2', 'video/mp4;codecs=hvc1'], webm: ['video/webm;codecs=vp9,opus', 'video/webm'] }[f] || ['video/mp4;codecs=avc1.640033,mp4a.40.2', 'video/mp4;codecs=avc1.640033,opus', 'video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4;codecs=avc1.42E01F,opus', 'video/mp4'] : []).find(t => MediaRecorder.isTypeSupported(t));
function recSize(s) { const k = aspect(s), h0 = S.recFmt === 'avchd' ? Math.min(1080, RES[S.recRes][1] || s.h) : RES[S.recRes][1] || s.h, h = h0 & ~1; return [Math.round(h * k) & ~1, h]; }
function startRec(s, label) {
  const proxy = label === 'Preview'; if (!window.MediaRecorder) { if (!proxy) toast('This browser cannot record the picture.'); return; }
  const single = !grid && s === active, [W, H] = proxy ? [s.w & ~1, s.h & ~1] : recSize(s), work = !proxy && (S.stab || S.rs || S.recLook || single && zoom > 1 || W !== s.w || H !== s.h);
  let video, draw = null, done = () => {};
  if (s.stream && !work) video = s.stream.getVideoTracks()[0]; else {
    const c = el('canvas', { width: W, height: H }), st = c.captureStream(); video = st.getVideoTracks()[0]; done = () => video.stop();
    if (work) { // the same picture engine as the screen, without the zebras and guides
      const R = MonitorGL(c), L = S.recLook ? look() : BUILTIN[0]; if (L.base === 'lut' && L.lut) R.setLut(Core.unpackLut(L.lut)); const off = { look: L, dpr: 1, zebraLo: 0, zebraHi: 0, peakT: 1, peakC: PEAK.red };
      draw = (img, w, h) => { R.upload('r', img, w, h); R.draw(off, [{ id: 'r', x: 0, y: 0, w: W, h: H, zoom: (single && s === active && !grid ? zoom : 1) * s.crop, mid: single && s === active && !grid ? mid : [.5, .5], shift: s.shift, shear: s.shear }]); }; done = () => { video.stop(); const x = R.gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); };
    } else { const g = c.getContext('2d', { alpha: false }); g.fillRect(0, 0, W, H); draw = img => g.drawImage(img, 0, 0, W, H); }
  }
  let type = typeFor(proxy ? 'mp4' : S.recFmt) || typeFor('mp4') || typeFor('webm'); const sound = audio.track, stream = new MediaStream(sound ? [video, sound] : [video]);
  const m = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: Math.round(Math.min(120e6, Math.max(3e6, W * H * 30 * (proxy ? .1 : RATE[S.recRate][1])))), audioBitsPerSecond: 256000 }), avchd = !proxy && S.recFmt === 'avchd';
  const name = `${s.name.replace(/[^\w -]/g, '').trim() || 'Camera'} ${label} ${stamp()}.${/mp4/.test(type) ? 'mp4' : 'webm'}`; let q = Promise.resolve(), first = true, held = null, failed = false;
  const send = (b, end) => { const o = {}; if (first) o.start = 1; if (end) o.end = 1; first = false; q = q.then(() => put(name, b, o)).catch(e => { note(e); if (!failed) toast('Could not save the recording. Check the free space on this device.'); failed = true; }); };
  m.ondataavailable = e => { if (!e.data.size) return; if (held) send(held, false); held = e.data; };
  m.onstop = async () => { if (held) send(held, true); await q; done(); if (failed || !held) return; if (!avchd) return arrived(name); try { const n = await convertItem(name, 'mts', {}, t => tell(t)); await api('media', { name, do: 'delete' }, { method: 'POST' }).catch(() => {}); arrived(n); } catch (e) { note(e); arrived(name); toast('Saved as MP4. It could not be turned into AVCHD.'); } };
  s.rec = { draw, proxy, stop() { if (m.state !== 'inactive') m.stop(); s.rec = null; } }; m.start(1000);
}
// Library clip in, library clip out.
async function convertItem(name, to, opt, say) {
  await api('media'); const r = await fetch(murl(name)); if (!r.ok) throw new Error('That clip could not be read.'); const out = await CamAudio.convert(await r.blob(), name, to, opt, say); say('Saving'); const step = 8 << 20;
  let saved = out.name; for (let at = 0; at < out.blob.size; at += step) { const res = await putNamed(out.name, out.blob.slice(at, at + step), { ...(at ? {} : { start: 1 }), ...(at + step >= out.blob.size ? { end: 1 } : {}) }); if (res) saved = res; } return saved;
}
async function putNamed(name, blob, q) { if (native) { await put(name, blob, q); return name; } return (await (await api('media', { name, do: 'put', ...q }, { method: 'POST', body: blob })).json()).name; }
async function roll(s) {
  const c = s.cam;
  if (s.remote) return c.record();
  if (c && c.canRecord && !S.gate && s.kind !== 'demo' && !(s.rec && !s.rec.proxy)) {
    const was = c.recording; const got = await act(c.record()); if (was && got === false && S.auto) tell('The full-quality clip is on the camera. Tap to bring it in.', () => receiveSheet()); return;
  }
  if (s.rec) s.rec.stop(); else { startRec(s, S.gate ? 'Open gate' : 'Recording'); if (s.h < 1000 && c && s.kind !== 'demo') tell(`Recording the ${s.w} × ${s.h} monitor picture. Tap for full quality.`, () => receiveSheet()); } changed(s); paintExpo();
}
async function shoot(s) {
  const c = s.cam; if (s.remote) return c.photo(); if (c && c.canPhoto && s.kind !== 'demo') return act(c.photo());
  const cv = el('canvas', { width: s.w, height: s.h }); const g = cv.getContext('2d'); s.grab = null;
  await new Promise(r => { const f = s.frame; s.frame = function (img, w, h) { g.drawImage(img, 0, 0, w, h); delete s.frame; f.call(s, img, w, h); r(); }; setTimeout(r, 1500); });
  const d = atob(cv.toDataURL('image/jpeg', .95).split(',')[1]), name = `${s.name.replace(/[^\w -]/g, '').trim() || 'Camera'} ${stamp()}.jpg`;
  try { await put(name, new Blob([Uint8Array.from(d, x => x.charCodeAt(0))]), { start: 1, end: 1 }); arrived(name); } catch (e) { toast('Could not save the photo. Check the free space on this device.'); }
}
// A camera offers a new photo or clip: copy it straight into the library.
const taker = s => async m => {
  if (!S.auto) return;
  try {
    const b = m.ptp ? { sid: s.id, ptp: true, code: m.ptp[0], params: m.ptp[1], name: m.name, at: m.at || 0, size: m.size || 0, end: !!m.end } : { sid: s.id, url: m.url, name: m.name };
    const r = await (await api('save', { b: enc(b) })).json(); if (r.name) arrived(r.name); else if (m.size) tell(`Copying ${m.name}  ${Math.round(100 * m.at / m.size)}%`);
  } catch (e) { toast(`${m.name} could not be copied. It is still on the camera’s card.`); }
};
let tellT; function tell(t, fn) { const a = $('#arrived'); a.textContent = t; a.hidden = OUT; a.onclick = fn || null; clearTimeout(tellT); tellT = setTimeout(() => a.hidden = true, 5000); }
function arrived(name) { tell('In your media: ' + name, () => { $('#arrived').hidden = true; openLibrary(name); }); if (!$('#library').hidden) fillLibrary(); }

/* ------------------------------------------------------------- library -- */
const murl = (name, q = {}) => web ? q.do ? 'data:,' : WebHost.url(name) : '/api/media?' + new URLSearchParams({ name, key: info.mediaKey || token, ...q });
const sizeText = n => n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n > 1e6 ? Math.round(n / 1e6) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';
let cardT;
async function openLibrary(name) { $('#library').hidden = false; libTools(); await fillLibrary(); if (control) watchCards(); if (name) { const i = items.find(x => x.name === name); if (i) openItem(i); } }
let items = [], kind = 'all';
const pickFile = (more, then) => { const i = el('input', { type: 'file', multiple: true, ...more }); if (more.webkitdirectory) i.webkitdirectory = true; i.onchange = () => { if (then) then(); addFiles([...i.files]); }; i.click(); };
const PICK = { accept: 'image/*,video/*,.arw,.mts,.m2ts' };
function libTools() {
  $('#libbar').replaceChildren(...[['all', 'All'], ['photo', 'Photos'], ['video', 'Videos']].map(([k, n]) => chip(n, kind === k, () => { kind = k; libTools(); fillLibrary(); })), el('i', { className: 'gap' }),
    ...(control ? [chip(handheld ? 'Get A7S clips' : 'Receive from camera', false, () => receiveSheet())] : []), ...(web ? [handheld ? null : chip('Add from card', false, () => pickFile({ webkitdirectory: true })), chip(handheld ? 'Add clips' : 'Add files', false, () => pickFile(PICK))].filter(Boolean) : []), ...(control && !ios && info.usb ? [chip('Copy from camera (USB)', false, cameraCard)] : []));
}
async function addFiles(list) {
  const good = list.filter(f => /\.(jpe?g|png|arw|hif|heic|mp4|mov|mts|m2ts|webm)$/i.test(f.name) && !/THMBNL|\/\./.test(f.webkitRelativePath || '')), box = $('#card'); if (!good.length) { box.replaceChildren(el('p', {}, 'No photos or videos in there. Choose the whole memory card.')); return; }
  let n = 0; for (const f of good) { if (items.some(i => i.size === f.size && i.name === f.name)) continue; box.replaceChildren(el('p', {}, `Copying ${++n} of ${good.length}: ${f.name}`)); try { await putNamed(f.name, f, { start: 1, end: 1 }); } catch (e) { note(e); box.replaceChildren(el('p', { className: 'err' }, 'Copying stopped. There may not be enough free space for this browser.')); fillLibrary(); return; } }
  box.replaceChildren(el('p', {}, n ? `Copied ${n} ${n === 1 ? 'file' : 'files'}.` : 'Everything is already here.')); fillLibrary();
}
// Reads the camera's own card over the USB cable, AVCHD clips included.
async function cameraCard() {
  const say = (...k) => { clearTimeout(cardT); $('#card').replaceChildren(...k); }, sid = 'card'; clearTimeout(cardT);
  try {
    if (cams.some(c => c.kind === 'ptp')) throw new Error('Disconnect the camera from the monitor first. Then set MENU, Setup, USB Connection to MTP and plug it in again.');
    say(el('p', {}, 'Reading the card')); await api('open', { b: enc({ sid, kind: 'usb', addr: '' }) });
    const all = await new CardReader(host, sid).list((n, t) => { if (n % 20 === 0) say(el('p', {}, `Reading the card, ${n} of ${t}`)); }), fresh = all.filter(f => !items.some(i => i.size === f.size && i.name.split('.')[0].startsWith(f.name.split('.')[0]))), day = new Date().toDateString(), now = fresh.filter(f => new Date(f.time).toDateString() === day), end = () => api('close', { sid }).catch(() => {});
    const copy = list => async () => { let n = 0; try { for (const f of list) { n++; await CardReader.copy(f, async (code, params, at, last) => { say(el('p', {}, `Copying ${n} of ${list.length}: ${f.name}  ${Math.round(100 * at / f.size)}%. Keep the cable in.`)); await api('save', { b: enc({ sid, ptp: true, code, params, name: f.name, at, size: f.size, end: last }) }); }); fillLibrary(); } say(el('p', {}, `Copied ${n} ${n === 1 ? 'file' : 'files'}.`)); } catch (e) { note(e); say(el('p', { className: 'err' }, 'Copying stopped. Check the cable, then try again.')); } end(); };
    if (!all.length) { end(); throw new Error('No photos or videos found. Set MENU, Setup, USB Connection to MTP, then unplug the camera and plug it in again.'); }
    if (!fresh.length) { end(); return say(el('p', {}, 'Everything on the camera is already here.')); }
    say(el('p', {}, `${fresh.length} new on the camera, ${sizeText(fresh.reduce((a, f) => a + f.size, 0))}`), el('div', { className: 'chips' }, now.length && now.length < fresh.length ? chip(`Copy today’s ${now.length}`, true, copy(now)) : null, chip('Copy all', !now.length || now.length === fresh.length, copy(fresh)), chip('Newest only', false, copy(fresh.slice(0, 1)))));
  } catch (e) { note(e); api('close', { sid }).catch(() => {}); say(el('p', { className: 'err' }, e.message === 'mtp' || /^USB/.test(e.message) ? 'The camera did not show its card. Set MENU, Setup, USB Connection to MTP, then plug it in again.' : why(e))); }
}
function convertSheet(i) {
  let to = 'mov'; const o = { wind: false, voice: false }, st = el('p', { role: 'status' }), go = el('button', { className: 'go' }, 'Convert');
  const kinds = el('div', {}), paint = () => kinds.replaceChildren(...[['mov', 'MOV for DaVinci Resolve', 'Same picture, sound Resolve can always read'], ['mp4', 'MP4', 'Same picture, plays everywhere'], ['mts', 'AVCHD (.MTS)', 'The camcorder format']].map(([k, n, d]) => { const b = pick(n, d, () => { to = k; paint(); }, to !== k); if (to === k) b.style.borderColor = 'var(--on)'; b.setAttribute('aria-pressed', to === k); return b; })); paint();
  const tick = (k, t) => el('label', { className: 'tick' }, el('input', { type: 'checkbox', onchange: e => o[k] = e.target.checked }), t);
  go.onclick = async () => { go.disabled = true; st.className = ''; try { const n = await convertItem(i.name, to, o, t => st.textContent = t); st.textContent = 'In your media: ' + n; fillLibrary(); } catch (e) { note(e); st.className = 'err'; st.textContent = /could not|too large|no picture|browser|load/i.test(e.message) ? e.message : 'This clip could not be converted.'; } go.disabled = false; };
  open(head('Convert'), el('p', {}, i.name), kinds, tick('wind', 'AI wind reduction'), tick('voice', 'AI voice isolation'), go, st, el('p', {}, 'The original stays as it is. Resolve often imports AVCHD without its sound; the MOV fixes that.'));
}
async function fillLibrary() {
  try { items = await (await api('media')).json(); } catch (e) { items = []; }
  const shown = items.filter(i => kind === 'all' || (kind === 'video') === (i.kind === 'video'));
  $('#grid').replaceChildren(...(shown.length ? shown.map(i => {
    const pic = el('span', {}, i.kind === 'video' ? 'Video' : i.name.split('.').pop().toUpperCase());
    const img = el('img', { loading: 'lazy', alt: '', src: murl(i.name, { do: 'thumb', t: i.time }) });
    img.onerror = () => { img.remove(); if (i.kind === 'photo' && !/hei|hif/i.test(i.name)) pic.append(el('img', { loading: 'lazy', alt: '', src: murl(i.name) })); else if (i.kind === 'video' && !ios && i.size < 3e8) pic.append(el('video', { preload: 'metadata', muted: true, src: murl(i.name) + '#t=0.1' })); };
    pic.append(img); if (i.kind !== 'photo') pic.append(el('b', {}, i.kind === 'raw' ? 'RAW' : / Preview \d{4}-/.test(i.name) ? 'Preview' : 'Video'));
    return el('button', { className: 'media', onclick: () => openItem(i) }, pic, el('small', {}, i.name), el('small', {}, sizeText(i.size)));
  }) : [el('p', { className: 'empty' }, 'Nothing here yet. Photos and recordings land here as you take them.' + (web ? ' They are kept in this browser, so download the ones you want to keep.' : ''))]));
}
function openItem(i) {
  if (ios) return api('media', { name: i.name, do: 'open' }).catch(e => toast(e.message));
  let ready = null; if (handheld) fetch(murl(i.name)).then(r => r.blob()).then(b => ready = b).catch(() => {}); // sharing must follow the tap at once
  const v = $('#viewer'), src = murl(i.name), shown = i.kind === 'video' ? el('video', { src, controls: true, autoplay: true, playsInline: true }) : i.kind === 'raw' || /hei|hif/i.test(i.name) ? el('img', { src: murl(i.name, { do: 'thumb', t: i.time }), alt: i.name }) : el('img', { src, alt: i.name });
  const body = el('div', { className: 'body' }, shown), post = d => api('media', { name: i.name, do: d }, { method: 'POST' });
  shown.onerror = () => body.replaceChildren(el('p', {}, control && !web && i.kind !== 'video' ? 'This format opens in its own app. Choose Open.' : i.kind === 'video' ? 'This format can’t play here. Convert it to MP4 to watch it.' : 'This format can’t be shown here. Choose Download.'));
  const say = el('span', {}, `${i.name}  ${sizeText(i.size)}`), close = () => { v.hidden = true; v.replaceChildren(); };
  let sure = false; const del = chip('Delete', false, async () => { if (!sure) { sure = true; del.textContent = web ? 'Delete for good?' : 'Move to Trash?'; return; } try { await post('delete'); close(); fillLibrary(); } catch (e) { say.textContent = e.message; } });
  v.replaceChildren(el('div', { className: 'bar' }, say, ...(i.kind === 'video' && control ? [chip('Convert', false, () => convertSheet(i))] : []), ...(control && !web && i.kind === 'video' ? [chip('Resolve', false, () => post('resolve').then(() => say.textContent = 'Drag the file from Finder into Resolve’s Media page.').catch(e => say.textContent = e.message))] : []), ...(control && !web ? [chip('Open', false, () => post('open').catch(e => say.textContent = e.message)), chip('Show in Finder', false, () => post('show').catch(e => say.textContent = e.message)), del] : [handheld && navigator.canShare ? chip('Save', true, async () => { try { const f = new File([ready || await (await fetch(src)).blob()], i.name, { type: ready ? ready.type : '' }); if (!navigator.canShare({ files: [f] })) throw new Error('This format can’t be saved from here. Use Download.'); await navigator.share({ files: [f] }); } catch (e) { if (e.name !== 'AbortError') say.textContent = /Use Download/.test(e.message) ? e.message : 'Tap Save once more.'; } }) : null, el('a', { className: 'chip', href: src, download: i.name, style: 'display:grid;place-items:center;color:inherit;text-decoration:none' }, 'Download'), web ? del : null].filter(Boolean)), chip('Close', false, close)), body); v.hidden = false;
}
async function watchCards() {
  clearTimeout(cardT); const box = $('#card'); if ($('#library').hidden) return; let wait = 3000;
  try {
    const job = await (await api('import')).json();
    if (job.busy) { wait = 700; box.replaceChildren(el('p', {}, job.total ? `Copying ${job.done + 1} of ${job.total}. Keep the card connected.` : 'Looking at the card.')); box.was = true; }
    else {
      if (box.was) { box.was = false; fillLibrary(); }
      const cards = await (await api('cards')).json(), go = (c, since) => async () => { await api('import', { path: c.path, since }); box.was = true; watchCards(); };
      box.replaceChildren(...(job.error ? [el('p', { className: 'err' }, job.error)] : []), ...cards.flatMap(c => c.files ? [el('p', {}, `${c.name}: ${c.files} new ${c.files === 1 ? 'file' : 'files'}, ${sizeText(c.bytes)}`), el('div', { className: 'chips' }, c.today && c.today < c.files ? chip(`Copy today’s ${c.today}`, true, go(c, 'today')) : null, chip('Copy all', !c.today || c.today === c.files, go(c, '')))] : [el('p', {}, `${c.name}: everything is already in your library.`)]));
    }
  } catch (e) { box.replaceChildren(); }
  cardT = setTimeout(watchCards, wait);
}
$('#lib').onclick = () => openLibrary(); $('#libdone').onclick = () => { $('#library').hidden = true; clearTimeout(cardT); };

/* ------------------------------------------------ files sent after shooting --
   Sony's Send to Smartphone and Send to Computer. The Mac or iPhone app looks for a sending camera all the time. */
let rx = { phase: '', count: 0 }, rxWay = '', rxOn = false;
const rxBusy = () => ['connecting', 'copying'].includes(rx.phase);
function rxText() {
  const p = rx.size ? Math.min(100, Math.floor(100 * rx.bytes / rx.size)) : 0, n = rx.done, f = k => `${k} ${k === 1 ? 'file' : 'files'}`;
  return { connecting: `Found ${rx.name}. Connecting.`, copying: rx.file ? `Copying ${Math.min(n + 1, rx.total)} of ${rx.total}: ${rx.file}, ${sizeText(rx.size)}, ${p}%` : `Reading what ${rx.name} has.`,
    choose: `${rx.name} is connected. ${f(rx.new)} not in your media yet.`, done: rx.total ? `Received ${f(n)} from ${rx.name}.` : `Everything from ${rx.name} is already in your media.`,
    pair: 'The camera is here, but it is not set up for this Mac yet. Do step 1.', error: rx.error }[rx.phase] || (rxWay === 'computer' ? 'Waiting for a camera in Send to Computer.' : 'Waiting for a camera in Send to Smartphone.');
}
async function rxPoll() {
  const was = rx, sheetUp = !sheet.hidden && $('#rx');
  try { rx = await (await api('receive', sheetUp ? { wait: 1 } : {})).json(); } catch (e) { return setTimeout(rxPoll, 5000); }
  if (rxOn && rx.count > was.count) { arrived(rx.last); }
  const began = rx.count > was.count && !cams.length || rx.phase !== was.phase && ['connecting', 'copying', 'choose', 'pair'].includes(rx.phase) && !['connecting', 'copying'].includes(was.phase) || rx.phase !== was.phase && ['choose', 'pair'].includes(rx.phase);
  if (rxOn && began && !sheetUp && sheet.hidden && (rx.phase !== 'pair' || !rxOn.pair)) { rxOn = { pair: rx.phase === 'pair' }; receiveSheet(rx.from); }
  rxOn = rxOn || {}; if ($('#rx')) rxPaint(); setTimeout(rxPoll, rxBusy() ? 500 : 2000);
}
function rxPaint() {
  const box = $('#rx'), key = rx.phase + rx.new; $('#rxsay').textContent = rxText(); $('#rxsay').className = rx.phase === 'error' ? 'err' : '';
  $('#rxbar').hidden = rx.phase !== 'copying'; $('#rxbar i').style.width = (rx.total ? 100 * Math.min(1, (rx.done + (rx.file && rx.size ? rx.bytes / rx.size : 0)) / rx.total) : 0) + '%';
  if (box.key === key) return; box.key = key; const go = w => async () => { box.key = ''; await api('receive', { copy: w }).catch(() => {}); };
  $('#rxdo').replaceChildren(...(rx.phase === 'choose' ? [rx.day && rx.day < rx.new ? chip(`Copy the last day’s ${rx.day}`, true, go('day')) : null, chip(`Copy all ${rx.new}`, !rx.day || rx.day === rx.new, go('all'))] : rx.phase === 'done' && rx.total ? [chip('Show in Media', true, () => { closeSheet(); openLibrary(rx.last); })] : []).filter(Boolean));
}
function receiveSheet(way) {
  if (handheld) return open(head('Get A7S clips'), el('p', {}, `Full-quality clips from your A7S, at 1440 × 1080. ${apple ? 'Safari' : 'The browser'} can’t receive them from the camera itself, so Sony’s free app does that step.`),
    el('ol', {}, li('Before shooting, on the camera: ', path('File Format, MP4'), ' and ', path('Record Setting, 1440x1080 12M'), '.'), li('Install Sony’s free ', el('a', { href: apple ? 'https://apps.apple.com/app/id489191124' : 'https://play.google.com/store/apps/details?id=com.sony.playmemories.mobile', target: '_blank', rel: 'noopener', style: 'color:var(--on)' }, 'Imaging Edge Mobile'), `. It supports the A7S.`), li('On the camera: ', path('MENU, Wireless, Send to Smartphone, Select on This Device'), '. Pick your clips, then receive them in Sony’s app.'), li('Come back here and add them.')),
    el('button', { className: 'go', onclick: () => pickFile(PICK, () => { closeSheet(); openLibrary(); }) }, 'Add clips'));
  if (web) return open(head('Receive from camera'), el('p', {}, 'After shooting, a Sony can send its original clips and photos over Wi-Fi, with Send to Smartphone and Send to Computer. Browsers block websites from receiving them, so this part needs the Mac or iPhone app. Everything it receives lands in its own Media.'),
    el('div', { className: 'chips' }, chip('Get the app', true, () => { closeSheet(); $('#library').hidden = true; $('#start').hidden = false; home(); appSteps(); })), el('h3', {}, 'On this website'), el('p', {}, 'You can still get the originals with a cable or the memory card: open Media, then choose ' + (info.usb ? 'Copy from camera (USB) or ' : '') + 'Add from card.'));
  rxWay = ios ? 'phone' : typeof way === 'string' && way || rxWay || 'phone'; const pc = rxWay === 'computer', dev = ios ? 'device' : 'Mac';
  const say = el('p', { id: 'rxsay', role: 'status' }), set = el('p', { role: 'status' }), pair = chip('Set up this Mac', false, async () => { pair.disabled = true; set.className = ''; set.textContent = 'Enter your Mac password when macOS asks.'; try { await api('pair', {}, { method: 'POST' }); set.textContent = 'Done. The camera now knows this Mac. Unplug it.'; } catch (e) { note(e); set.className = 'err'; set.textContent = e.message; } pair.disabled = false; });
  open(head('Receive from camera'), ios ? null : el('div', { className: 'chips' }, ...[['phone', 'Send to Smartphone'], ['computer', 'Send to Computer']].map(([k, n]) => chip(n, rxWay === k, () => receiveSheet(k)))),
    el('div', { id: 'rx' }, say, el('div', { className: 'meter', id: 'rxbar', hidden: true }, el('i', {})), el('div', { id: 'rxdo', className: 'chips' })),
    pc ? el('ol', {}, li('Once, over USB: on the camera set ', path('MENU, Setup, USB Connection, Mass Storage'), ', plug it into this Mac, then:', el('div', { className: 'chips', style: 'margin:10px 0 4px' }, pair), set), li('Once, on the camera: ', path('MENU, Wireless, Access Point Set.'), ' and join the same Wi-Fi as this Mac.'), li('Each time, without the cable: ', path('MENU, Wireless, Send to Computer'), '. New clips and photos copy by themselves.'))
      : el('ol', {}, li('On the camera: ', path('MENU, Wireless, Send to Smartphone, Select on This Device'), ' and pick your clips.'), li(`On this ${dev}, join the Wi-Fi network that starts with DIRECT-. The password is on the camera screen.`), li('Come back here. Copying starts by itself.')),
    el('h3', {}, 'Format'), pc ? el('p', {}, 'Use AVCHD or MP4. Sony says XAVC S clips can stop this transfer; copy those by USB or card. The camera remembers one computer, so this replaces Sony’s own software.') : el('p', {}, 'This sends photos and MP4 clips only. For 1440 × 1080, set ', path('File Format, MP4'), ' and ', path('Record Setting, 1440x1080 12M'), '. To keep XAVC S or AVCHD on the card as well, turn on ', path('Dual Video REC'), '.'));
  rxPaint();
}

/* --------------------------------------------------------------- looks -- */
const sheet = $('#sheet'), panel = $('#sheet .panel');
const closeSheet = () => { sheet.hidden = true; }; sheet.onclick = e => { if (e.target === sheet) closeSheet(); };
addEventListener('keydown', e => { if (e.key === 'Escape') { if (!$('#viewer').hidden) { $('#viewer').hidden = true; $('#viewer').replaceChildren(); } else if (!sheet.hidden) closeSheet(); else if (!$('#library').hidden) $('#libdone').click(); else hideOpts(); } });
const head = (t, label = 'Done', fn = closeSheet) => el('div', { className: 'head' }, el('h2', {}, t), el('button', { onclick: fn }, label));
const open = (...k) => { hideOpts(); panel.replaceChildren(...k.filter(Boolean)); sheet.hidden = false; panel.scrollTop = 0; };
function pickLook(id) { S.look = id; save(); applyLut(); paintTools(); showInfo(); }
function lookSheet() {
  open(head('Looks'), ...looks().map(l => el('div', { className: 'row' }, el('button', { 'aria-pressed': S.look === l.id, onclick: () => { pickLook(l.id); lookSheet(); } }, l.name), l.id === 'off' ? null : el('button', { onclick: () => { pickLook(l.id); editLook(l); } }, S.looks.includes(l) ? 'Edit' : 'Copy'))),
    el('div', { className: 'chips' }, chip('New look', false, () => editLook(BUILTIN[0])), chip('Load .cube LUT', false, () => $('#lutfile').click())),
    el('p', {}, 'Looks change this monitor only. Your recording is not affected.'));
}
function editLook(l) {
  if (!S.looks.includes(l)) { l = { ...l, id: 'u' + Date.now().toString(36), name: l.id === 'off' ? 'My look' : l.name + ' copy' }; S.looks.push(l); pickLook(l.id); }
  const slide = (k, name) => { const o = el('output', {}, l[k]); return el('label', { className: 'slide' }, name, el('input', { type: 'range', min: -100, max: 100, value: l[k], ...(k === 'roll' ? { min: 0, value: l[k] } : {}), oninput: e => { l[k] = +e.target.value; o.textContent = l[k]; dirty = true; save(); } }), o); };
  const base = (id, n) => chip(n, l.base === id, () => { l.base = id; save(); applyLut(); dirty = true; editLook(l); });
  open(head('Edit look', 'Done', lookSheet),
    el('input', { className: 'field', value: l.name, 'aria-label': 'Look name', maxLength: 40, oninput: e => { l.name = e.target.value || 'My look'; save(); } }),
    el('div', { className: 'chips' }, base('camera', 'Camera picture'), base('slog2', 'S-Log2'), l.lut ? base('lut', l.lutName || 'LUT') : null, chip(l.lut ? 'Replace LUT' : 'Add LUT', false, () => { lutFor = l; $('#lutfile').click(); })),
    slide('black', 'Black level'), slide('gamma', 'Gamma'), slide('contrast', 'Contrast'), slide('roll', 'Highlights'), slide('sat', 'Saturation'), slide('temp', 'Warmth'), slide('tint', 'Tint'),
    el('p', {}, 'Camera picture profile settings to match (for your own reference)'),
    el('textarea', { className: 'field', value: l.notes, placeholder: 'PP7: Gamma S-Log2, Color Mode S-Gamut', 'aria-label': 'Camera settings notes', oninput: e => { l.notes = e.target.value; save(); } }),
    el('button', { className: 'plain', onclick: () => { S.looks = S.looks.filter(x => x !== l); pickLook('off'); lookSheet(); } }, 'Delete look'));
}
let lutFor = null;
$('#lutfile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; const into = lutFor; lutFor = null; if (!f) return;
  try {
    const lut = Core.packLut(Core.parseCube(await f.text())), name = f.name.replace(/\.cube$/i, '').slice(0, 40);
    const l = into || { id: 'u' + Date.now().toString(36), ...NEUTRAL, name }; Object.assign(l, { lut, lutName: name, base: 'lut' });
    if (!into) S.looks.push(l); pickLook(l.id); into ? editLook(l) : lookSheet();
  } catch (err) { panel.append(el('p', { className: 'err', role: 'alert' }, err.message)); panel.scrollTop = 1e6; }
};

/* ---------------------------------------------------------- connecting -- */
async function pull(s) { // newest picture held by the host app
  let n = 0;
  while (s.live) {
    try {
      const r = await api('frame', { after: n, sid: s.id, ...(OUT ? { watch: 1 } : {}) }); if (r.status === 204) continue;
      n = +r.headers.get('X-Seq'); const b = await createImageBitmap(await r.blob()); s.frame(b, b.width, b.height); b.close();
    } catch (e) { await sleep(400); }
  }
}
async function connectSony(url, name) {
  const s = new Source(name || 'Sony', 'wifi'), make = () => new WifiCamera(host, s.id, () => changed(s), taker(s));
  s.cam = make(); await s.cam.connect({ url, quality: S.quality }); addCam(s); pull(s); changed(s);
  (async () => { while (s.live) { // camera Wi-Fi drops now and then; get the picture back without being asked
    await sleep(1000); if (!s.live) return; if (performance.now() - s.last < 5000 || /Transfer|Saving|StillCapturing/.test(s.cam.status)) continue;
    s.note = 'Lost the camera. Reconnecting. Check that this device is still on the camera’s Wi-Fi.'; changed(s);
    s.cam.alive = false; const c = make(); c.seen = s.cam.seen;
    try { await c.connect({ url, quality: S.quality }); if (s.live) { s.cam = c; s.last = performance.now(); changed(s); } else c.close(); } catch (e) { /* next round */ }
  } })();
}
async function connectPtp(o, name) {
  const s = new Source(name || 'Sony', 'ptp'); s.usb = o.kind === 'usb'; const who = await (await api('open', { b: enc({ sid: s.id, ...o }) })).json(); if (who.name) s.name = who.name;
  s.cam = new PtpCamera(host, s.id, () => changed(s), taker(s));
  try { await s.cam.connect({ quality: S.quality, onFrame: j => s.jpeg(j).catch(() => {}) }); } catch (e) { s.cam.close(); throw e; }
  addCam(s); changed(s);
}
async function connectCanon(url, name) {
  const s = new Source(name || 'Canon', 'canon'); s.cam = new CanonCamera(host, s.id, () => changed(s), taker(s));
  await s.cam.connect({ url, quality: S.quality, onFrame: j => s.jpeg(j).catch(() => {}) }); addCam(s); changed(s);
}
const SIZES = { fast: [640, 360, 60], mid: [1280, 720, 30], high: [3840, 2160, 30] };
async function connectCable(id, name) {
  const s = new Source(name || 'Cable', 'cable'); let run = 0;
  const opn = async q => {
    const mine = ++run, [w, h, f] = SIZES[q], old = s.stream; if (old) old.getTracks().forEach(t => t.stop());
    const st = s.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { deviceId: { exact: id }, width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: f } } }), track = st.getVideoTracks()[0];
    track.onended = () => { if (mine === run) { s.note = 'The cable was unplugged.'; changed(s); } };
    if (window.MediaStreamTrackProcessor) { // keeps going when another window covers this one
      const r = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
      (async () => { for (;;) { const { value: v, done } = await r.read(); if (done) return; if (mine === run && s.live) s.frame(v, v.displayWidth, v.displayHeight); v.close(); } })().catch(() => {});
    } else {
      const v = el('video', { muted: true, playsInline: true, autoplay: true, srcObject: st }); await v.play(); const next = v.requestVideoFrameCallback ? f => v.requestVideoFrameCallback(f) : requestAnimationFrame;
      const tick = () => { if (mine !== run || !s.live) return; if (v.videoWidth) s.frame(v, v.videoWidth, v.videoHeight); next(tick); }; next(tick);
    }
  };
  await opn(S.quality); cableSound(id).catch(note); s.stop = () => { run++; s.stream.getTracks().forEach(t => t.stop()); };
  s.setQuality = q => { if (s.rec) { toast('Stop recording before changing the quality.'); return; } return opn(q); }; addCam(s);
}
class DemoCamera {
  constructor() {
    const r = (v, c) => ({ value: v, choices: c.split(' ') });
    this.params = { mode: { value: 'Manual' }, shutter: r('1/50', '1/25 1/30 1/40 1/50 1/60 1/80 1/100 1/125 1/160 1/200 1/250 1/500'), iris: r('2.8', '1.8 2.0 2.2 2.5 2.8 3.2 3.5 4.0 4.5 5.0 5.6 8.0'), iso: r('1600', '200 400 800 1600 3200 6400 12800 25600 51200'), wb: { value: '4300K', choices: [] } };
    this.canRecord = true; this.recording = false;
  }
  can(k) { return k !== 'wb'; } async set(k, v) { this.params[k].value = v; this.tell(); } async record() { this.recording = !this.recording; this.tell(); } async close() {} tell() {}
  get canFocus() { return true; } async focusAt() { await sleep(350); } get canZoom() { return true; } async zoom(d) { this.zd = d; } get lens() { return this.lz = Math.min(2.5, Math.max(1, (this.lz || 1) + (this.zd || 0) * .02)); }
  gain() { const p = this.params; return eval1(p.shutter.value) * 50 * (2.8 / p.iris.value) ** 2 * p.iso.value / 1600; }
}
const eval1 = s => { const [a, b] = s.split('/'); return a / (b || 1); };
function startDemo() {
  const s = new Source('Test scene ' + (cams.filter(c => c.kind === 'demo').length + 1), 'demo'), turn = cams.length, H = () => S.gate ? 640 : 540, c = el('canvas', { width: 960, height: 540 }), g = c.getContext('2d'), d = new DemoCamera(); s.cam = d; d.tell = () => changed(s);
  const base = el('canvas', { width: 960, height: 540 }), b = base.getContext('2d');
  // A lamp-lit room with a test card: enough range to exercise every tool.
  let q = b.createRadialGradient(735, 190, 10, 735, 190, 620); q.addColorStop(0, '#c98d52'); q.addColorStop(.25, '#80583a'); q.addColorStop(1, '#1b1d24'); b.fillStyle = q; b.fillRect(0, 0, 960, 540);
  b.fillStyle = '#12151b'; b.fillRect(60, 40, 230, 290); q = b.createLinearGradient(0, 50, 0, 320); q.addColorStop(0, '#1d2f55'); q.addColorStop(1, '#3f6488'); b.fillStyle = q; b.fillRect(72, 52, 206, 266); b.fillStyle = '#12151b'; b.fillRect(172, 52, 7, 266); b.fillRect(72, 180, 206, 7);
  b.fillStyle = '#2a1c14'; b.fillRect(0, 400, 960, 140); q = b.createLinearGradient(0, 400, 0, 540); q.addColorStop(0, '#6b432a'); q.addColorStop(1, '#24160e'); b.fillStyle = q; b.fillRect(0, 404, 960, 136);
  b.fillStyle = '#241a14'; b.fillRect(730, 215, 10, 190); b.fillRect(700, 398, 70, 10); q = b.createLinearGradient(0, 110, 0, 220); q.addColorStop(0, '#ffe2ad'); q.addColorStop(1, '#fffdf2'); b.fillStyle = q; b.beginPath(); b.moveTo(695, 110); b.lineTo(775, 110); b.lineTo(812, 220); b.lineTo(658, 220); b.fill();
  b.fillStyle = '#0d0d0d'; b.fillRect(370, 150, 236, 250); ['#735244', '#c29682', '#627a9d', '#576c43', '#8580b1', '#67bdaa', '#d67e2c', '#505ba6', '#c15a63', '#5e3c6c', '#9dbc40', '#e0a32e'].forEach((x, i) => { b.fillStyle = x; b.fillRect(382 + (i % 4) * 54, 162 + Math.floor(i / 4) * 54, 48, 48); });
  for (let i = 0; i < 12; i++) { const v = Math.round(i / 11 * 255); b.fillStyle = `rgb(${v},${v},${v})`; b.fillRect(382 + i * 17.700, 326, 17.700, 30); } for (let i = 0; i < 53; i++) { b.fillStyle = i % 2 ? '#fff' : '#000'; b.fillRect(382 + i * 4, 364, 4, 26); }
  addCam(s); const tick = () => {
    if (!s.live) return; const t = performance.now() / 1000 + turn * 5, z = (1 + (turn % 3) * .35) * d.lens; if (c.height !== H()) c.height = H(); g.filter = `brightness(${d.gain()})`; if (S.gate) { g.drawImage(base, 0, 0, 960, 4, 0, 0, 960, 60); g.drawImage(base, 0, 530, 960, 10, 0, 580, 960, 60); }
    g.drawImage(base, Math.sin(t / 3) * 3 - 6 - (z - 1) * 480, Math.cos(t / 2.300) * 2 - 4 - (z - 1) * 270 + (H() - 540) / 2, 972 * z, 548 * z); g.filter = 'none';
    s.frame(c, 960, H()); setTimeout(tick, S.quality === 'fast' ? 20 : 40);
  }; tick();
}

/* ------------------------------------------------- phones and webcam out --
   The Mac publishes what it shows; phones and the clean output draw it, and
   phones send button presses back. */
let sentLook = '';
let pubT = 0; function publish() { if (!control || ios || pubT) return; pubT = setTimeout(() => { pubT = 0;
  const l = look(); sentLook = l;
  api('state', {}, { method: 'POST', body: JSON.stringify({ active: active && active.id, grid, look: l, flip: S.outFlip, fill: S.outFill, cams: cams.map(s => ({ id: s.id, name: s.name, kind: s.kind, note: s.note, rolling: rolling(s), cam: s.cam && { kind: s.cam.kind, params: s.cam.params, can: Object.keys(EX).filter(k => s.cam.can(k)), canFocus: !!s.cam.canFocus, canZoom: !!s.cam.canZoom, battery: s.cam.battery, media: s.cam.media && { recordableTime: s.cam.media.recordableTime } } })) }) }).catch(() => {}); }, 60); }
async function relay(s, img, w, h) {
  if (ios || s.sending || performance.now() - (s.sentAt || 0) < (s.viewers ? (S.quality === 'fast' ? 15 : 30) : 1000)) return;
  s.sending = true; s.sentAt = performance.now();
  try {
    let body; if (s.viewers) {
      const [mw, q] = { fast: [640, .6], mid: [1280, .8], high: [1920, .9] }[S.quality], rw = Math.min(mw, w), rh = Math.round(rw * h / w), r = s.relay || (s.relay = el('canvas')); if (r.width !== rw || r.height !== rh) { r.width = rw; r.height = rh; }
      r.getContext('2d', { willReadFrequently: true, alpha: false }).drawImage(img, 0, 0, rw, rh); /* toBlob waits for idle time and stalls */ const j = atob(r.toDataURL('image/jpeg', q).split(',')[1]); body = Uint8Array.from(j, c => c.charCodeAt(0));
    }
    s.viewers = +(await api('push', { sid: s.id }, { method: 'POST', body })).headers.get('X-Viewers') || 0;
  } catch (e) { /* helper gone */ } s.sending = false;
}
async function commands() {
  for (;;) try {
    const r = await api('cmds'); if (r.status === 204) continue; const c = await r.json(), s = cams.find(x => x.id === c.sid); if (!s) continue;
    if (c.op === 'roll') roll(s); else if (c.op === 'shoot') shoot(s); else if (c.op === 'focus' && s.cam && s.cam.canFocus) s.cam.focusAt(c.x, c.y).catch(note); else if (c.op === 'zoom' && s.cam && s.cam.canZoom) act(s.cam.zoom(c.v)); else if (s.cam && c.op === 'set' && s.cam.can(c.k)) act(s.cam.set(c.k, c.v)); else if (s.cam && c.op === 'step' && s.cam.can(c.k)) act(s.cam.step(c.k, c.v > 0 ? 1 : -1));
  } catch (e) { await sleep(2000); }
}
class Remote { // a camera held by the Mac, seen from a phone
  constructor(s, d) { this.s = s; this.take(d); } take(d) { Object.assign(this, d.cam || { params: {}, can: [] }); this.kindOf = this.kind; this.list = this.can; this.can = k => (this.list || []).includes(k); this.recording = d.rolling; }
  send(o) { return api('cmd', { b: enc({ sid: this.s.id, ...o }) }); } set(k, v) { this.params[k].value = v; return this.send({ op: 'set', k, v }); } step(k, v) { return this.send({ op: 'step', k, v }); } record() { return this.send({ op: 'roll' }); } focusAt(x, y) { return this.send({ op: 'focus', x, y }); } zoom(v) { return this.send({ op: 'zoom', v }); } photo() { return this.send({ op: 'shoot' }); } async close() {}
}
async function follow() {
  let v = '';
  for (;;) {
    try {
      const r = await api('state', { v }); if (r.status !== 204) {
        v = r.headers.get('X-Seq'); const st = await r.json() || { cams: [] }; outState = st;
        const want = OUT ? st.cams.filter(c => c.id === st.active) : st.cams; for (const s of [...cams]) if (!want.some(c => c.id === s.id)) dropCam(s);
        for (const d of want) { let s = cams.find(x => x.id === d.id); if (!s) { s = new Source(d.name, d.kind); s.id = d.id; s.remote = true; s.cam = new Remote(s, d); addCam(s); pull(s); if (!OUT && want.length > 1) grid = true; } else s.cam.take(d); }
        if (OUT) applyLut(); if (!cams.length) { $('#monitor').hidden = true; $('#start').hidden = OUT; $('#lead').textContent = 'Connect a camera on your Mac. The picture will appear here.'; } else paintAll();
      } else if (active && performance.now() - active.last > 4000 && !toastOn) $('#msg').textContent = 'Waiting for your Mac';
    } catch (e) { $('#msg').textContent = $('#lead').textContent = 'Can’t reach the Mac. Check that both are on the same Wi-Fi.'; }
    await sleep(500);
  }
}

/* -------------------------------------------------------------- start -- */
const pick = (t, d, fn, q) => el('button', { className: 'pick' + (q ? ' quiet' : ''), onclick: fn }, el('b', {}, t), el('span', {}, d));
let looking = 0;
function home() {
  looking++; $('#lead').textContent = cams.length ? 'Add another camera.' : 'Connect a camera.'; $('#steps').hidden = true; $('#choices').hidden = false; $('#found').hidden = false; $('#found').replaceChildren();
  const phone = web && !navigator.usb;
  $('#choices').replaceChildren(
    ...(handheld ? [pick(`This ${thing}’s camera`, 'Zebras, peaking, looks and recording, right here', async e => { const b = e.currentTarget; b.disabled = true; try { await ownCamera(); looking++; } catch (x) { $('#lead').textContent = why(x); } b.disabled = false; }),
      navigator.usb ? pick('USB cable, full control', 'Sony. Picture, shutter, iris, ISO, record and photos', usbSteps) : null,
      pick('Get A7S clips', 'Bring in full-quality clips after shooting', () => receiveSheet()),
      thing === 'iPhone' ? pick('A7S on a USB cable', 'Install the iPhone app. No Mac needed on iOS 27', () => { location.href = 'iphone/'; }) : null,
      pick('A7S live picture', 'Through your Mac, shown here', appSteps),
      pick('Media', 'Photos and recordings', () => openLibrary(), true),
      pick('Try it without a camera', 'A test scene with every tool working', startDemo, true), cams.length ? el('button', { className: 'plain', onclick: back }, 'Back to monitor') : null] : web ? [pick(phone ? 'This device’s camera' : 'HDMI or webcam', phone ? 'Use the camera in this phone or tablet' : 'Any camera, through a capture card or as a webcam', cableSteps),
      phone ? null : pick('USB cable, full control', 'Sony, in Chrome or Edge. Picture, shutter, iris, ISO, record and photos', usbSteps),
      pick('Try it without a camera', 'A test scene with every tool working', startDemo),
      pick('Media', 'Photos and recordings', () => openLibrary(), true),
      pick('Camera on Wi-Fi?', phone ? 'Websites can’t reach cameras on Wi-Fi. See the Mac and iPhone apps' : 'Websites can’t reach cameras on Wi-Fi. Get the Mac app', appSteps, true), cams.length ? el('button', { className: 'plain', onclick: back }, 'Back to monitor') : null] : [
    pick('USB cable, full control', 'Sony. Picture, shutter, iris, ISO, record and photos', usbSteps),
    pick('Wi-Fi, older Sony', 'A7S, A7 and A7 II series, A6000 to A6500, RX, QX and action cameras', wifiSteps),
    pick('Wi-Fi, newer Sony', 'Cameras with PC Remote over Wi-Fi', ipSteps),
    pick('Wi-Fi, Canon', 'EOS and PowerShot cameras with Camera Control API', canonSteps),
    ios ? null : pick('HDMI or webcam', 'Any camera, through a capture card or as a webcam', cableSteps),
    pick(cams.some(c => c.kind === 'demo') ? 'Add another test scene' : 'Try it without a camera', 'A test scene with every tool working', startDemo, true),
    pick('Receive full-quality clips', ios ? 'After shooting, with the camera’s Send to Smartphone' : 'After shooting, with Send to Smartphone or Send to Computer', () => receiveSheet()),
    pick('Media', 'Photos and recordings', () => openLibrary(), true),
    cams.length ? el('button', { className: 'plain', onclick: back }, 'Back to monitor') : ios ? null : el('button', { className: 'plain', onclick: async () => { await api('quit').catch(() => {}); document.body.replaceChildren(el('p', { id: 'lead', style: 'padding:40px;text-align:center' }, 'A7S Monitor has quit. You can close this tab.')); } }, 'Quit A7S Monitor')]).filter(Boolean));
  search(looking);
}
const back = () => { looking++; $('#start').hidden = true; $('#monitor').hidden = false; paintAll(); };
async function search(my) { // anything reachable shows up by itself
  while (my === looking && !$('#start').hidden) {
    try {
      const list = await (await api('find')).json(); if (my !== looking) return;
      const taken = new Set(cams.map(c => c.at)), fresh = list.filter(f => !taken.has(f.kind + f.addr)), key = JSON.stringify(fresh), box = $('#found');
      if (box.key !== key || !box.children.length) { box.key = key; box.replaceChildren(...(fresh.length ? [el('h2', {}, 'Found'), ...fresh.map(f => { const err = el('p', { className: 'err', role: 'alert' }), b = pick(f.name, { usb: 'USB cable', sony: 'Wi-Fi', ptp: 'Wi-Fi, PC Remote', canon: 'Wi-Fi' }[f.kind] + (f.kind === 'usb' ? '' : ', ' + f.addr), async () => { b.disabled = true; err.textContent = 'Connecting'; try { await join(f); err.textContent = ''; } catch (e) { err.textContent = why(e); if (e.message === 'needs-login') ipSteps(f.addr); } b.disabled = false; }); return el('div', {}, b, err); })] : [])); }
    } catch (e) { /* helper busy */ } await sleep(4000);
  }
}
let joining = false;
async function join(f) { if (joining) return; joining = true; try { await joinNow(f); } finally { joining = false; } }
async function joinNow(f) {
  const n = cams.length;
  if (f.kind === 'usb') await connectPtp({ kind: 'usb', addr: f.addr }, f.name); else if (f.kind === 'sony') await connectSony(f.url, f.name); else if (f.kind === 'canon') await connectCanon(f.url, f.name); else await connectPtp({ kind: 'ip', addr: f.addr }, f.name);
  if (cams.length > n) cams[cams.length - 1].at = f.kind + f.addr; looking++;
}
/* On the iPhone a cable is enough: the picture opens when the camera is plugged in, and comes
   back after the cable was loose, the camera slept or the app was in the background. */
const released = new Set(); // disconnected by hand: leave alone until it is plugged in again
async function watchCable() {
  const tries = {}, said = $('#cable');
  for (;; await sleep(1000)) {
    if (document.hidden) continue;
    let list; try { list = await (await api('find', { only: 'usb' })).json(); } catch (e) { continue; }
    const here = new Set(list.map(f => f.kind + f.addr));
    for (const k in tries) if (!here.has(k)) delete tries[k]; for (const k of [...released]) if (!here.has(k)) released.delete(k);
    if (!list.length) said.textContent = '';
    for (const f of list) {
      const at = f.kind + f.addr, old = cams.find(c => c.usb && c.cam.lost);
      if (joining || released.has(at) || (tries[at] || 0) >= 3 || cams.some(c => c.usb && c !== old)) continue;
      if (old && old.rec) old.rec.stop();
      said.textContent = 'Camera found. Connecting.';
      if (old) { await old.cam.close(); await sleep(700); }
      try { await join(f); if (old) dropCam(old); tries[at] = 0; said.textContent = ''; }
      catch (e) { // an answer that is a refusal means the wrong USB mode, so asking again is no use
        tries[at] = /^USB error/.test(e.message) ? 3 : (tries[at] || 0) + 1;
        if (tries[at] >= 3) { said.textContent = /^USB error/.test(e.message) ? 'The camera is plugged in, but not in PC Remote. Unplug it, set MENU, Setup, USB Connection to PC Remote, then plug it in again.' : why(e); if (old) { old.note = said.textContent; changed(old); } }
      }
    }
  }
}
const li = (...k) => el('li', {}, ...k), path = t => el('span', { className: 'path' }, t);
function steps(title, list, label, go, ...more) {
  looking++; const err = el('p', { className: 'err', role: 'alert' }), b = el('button', { className: 'go' }, label);
  b.onclick = async () => { b.disabled = true; b.textContent = 'Connecting'; err.textContent = ''; try { await go(); } catch (e) { err.textContent = why(e); } b.disabled = false; b.textContent = label; };
  $('#lead').textContent = title; $('#choices').hidden = $('#found').hidden = true; $('#steps').hidden = false; $('#steps').replaceChildren(el('ol', {}, ...list), ...more, err, b, el('button', { className: 'plain', onclick: home }, 'Back')); $('#start').scrollTop = 0;
}
function why(e) {
  const m = String(e.message || e);
  if (web && /^USB error/.test(m)) return 'The camera did not answer. Check that USB Connection is set to PC Remote, then unplug and plug in again.';
  if (m === 'no-camera') return 'No camera found. Check that Smart Remote is open on the camera and this device is on the DIRECT- network. If ' + (ios ? 'iOS' : 'macOS') + ' asks to allow local network access, allow it, then try again.';
  if (m === 'needs-login') return 'This camera asks for its user name and password. Enter them below.';
  if (e.name === 'NotAllowedError') return 'Camera access is blocked. Allow the camera for this page, then try again.';
  if (e.name === 'NotReadableError') return 'Another app is using this video source. Close it, then try again.';
  if (/^USB error/.test(m)) return 'The camera did not answer. Check that USB Connection is set to PC Remote, then unplug and plug in again.';
  return m;
}
function appSteps() {
  if (handheld) { const url = location.href.split(/[?#]/)[0]; return steps(`A7S live on this ${thing}`, [li('Your Mac connects to the camera, and this ', thing, ' shows the picture in ', apple ? 'Safari' : 'the browser', '. Nothing to install here.'), li('On your Mac, open this website, choose ', path('Camera on Wi-Fi?'), ' and download the Mac app.'), li('Connect the A7S in the Mac app. A USB cable is easiest, because the Mac stays on your own Wi-Fi.'), li('In the Mac app, open ', path('Menu, Share'), ` and scan the code with this ${thing}. Both must be on the same Wi-Fi.`)], 'Send this website to my Mac', async () => { try { if (navigator.share) await navigator.share({ url }); else { await navigator.clipboard.writeText(url); toast('Address copied.'); } } catch (e) { if (e.name !== 'AbortError') throw e; } }); }
  steps('Get the app', [li(el('b', {}, 'Mac: '), 'download it, unzip it and open it. macOS blocks it the first time: open System Settings, Privacy & Security, scroll down and choose Open Anyway. It needs a Mac with Apple silicon.'), li(el('b', {}, 'iPhone: '), 'open this website on the iPhone and choose ', path('A7S on a USB cable'), '.')], 'Download for Mac', async () => { location.href = MACAPP; }, el('p', {}, el('a', { href: REPO, target: '_blank', rel: 'noopener', style: 'color:var(--on)' }, 'Project page on GitHub')));
}
function wifiSteps() {
  steps('Older Sony over Wi-Fi', [
    li('On the camera, open ', path('MENU, Application, Application List, Smart Remote'), '. It may be called Smart Remote Embedded. Cameras without that menu: turn on ', path('Ctrl w/ Smartphone'), '.'),
    li(ios ? 'On this device, open Settings, Wi-Fi' : 'On this Mac, open the Wi-Fi menu', ' and join the network that starts with DIRECT-. The password is on the camera screen.'),
    li('Come back here and connect.')], 'Connect', () => connectSony('', 'Sony'));
}
function usbSteps() {
  steps('Full control over USB', [li('On the camera, set ', path('MENU, Setup, USB Connection, PC Remote'), '.'), li('Plug the camera into this ', ios ? 'device. Lightning iPhones need Apple’s Lightning to USB 3 Camera Adapter.' : 'computer. Quit Photos, Image Capture and Imaging Edge if they are open.'), li('Turn the camera on, then connect.' + (web ? ' Your browser asks which camera to use.' : ''))], 'Connect', () => join({ kind: 'usb', addr: '', name: 'Sony USB' }), el('p', {}, 'Older cameras, the A7S included, may send photos only to the app in this mode and not to the card. They are saved to your library.'));
}
function ipSteps(addr) {
  const f = (ph, o) => el('input', { className: 'field', placeholder: ph, 'aria-label': ph, autocomplete: 'off', spellcheck: false, ...o }), a = f('Camera address, such as 192.168.1.40', { value: typeof addr === 'string' ? addr : '', inputMode: 'decimal' }), u = f('User name, if the camera has one', { value: S.user, autocapitalize: 'off' }), p = f('Password', { type: 'password' }), ask = el('div', {});
  const go = async print => { const ip = a.value.trim(); if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw new Error('Enter the camera’s address. It is under Network, Wi-Fi, on the camera.'); S.user = u.value.trim(); save(); ask.replaceChildren();
    try { await connectPtp({ kind: 'ip', addr: ip, user: S.user, pass: p.value, print: print || S.prints[ip] || '' }, 'Sony ' + ip.split('.').pop()); looking++; }
    catch (e) { const m = /fingerprint (SHA256:\S+)/.exec(e.message); if (!m) throw e; const was = S.prints[ip]; ask.replaceChildren(el('p', {}, was ? 'This camera’s fingerprint has changed. Only continue if the camera was reset. It now shows:' : 'Check that the camera shows the same fingerprint, next to its password:'), el('code', {}, m[1]), el('div', { className: 'chips' }, chip('It matches', true, async () => { S.prints[ip] = m[1]; save(); try { await go(m[1]); } catch (x) { ask.replaceChildren(el('p', { className: 'err' }, why(x))); } }))); } };
  steps('Newer Sony over Wi-Fi', [li('Put the camera on the same Wi-Fi as this ', ios ? 'device' : 'Mac', ', under ', path('MENU, Network, Wi-Fi'), '.'), li('Turn on ', path('Network, PC Remote Function, PC Remote'), ' and set the connection method to Wi-Fi Access Point.'), li('The first time, choose ', path('PC Remote Function, Pairing'), ' and press OK on the camera when this app asks.'), ios ? li('If the camera has ', path('Access Authen. Settings'), ', turn it off. This app can’t sign in to it yet.') : li('If the camera has ', path('Access Authen. Info'), ', enter the user name and password it shows.')], 'Connect', () => go(), a, ...(ios ? [] : [u, p]), ask);
}
function canonSteps() {
  const a = el('input', { className: 'field', placeholder: 'Address on the camera, such as 192.168.1.2:8080', 'aria-label': 'Camera address', autocomplete: 'off' });
  steps('Canon over Wi-Fi', [li('Camera Control API has to be switched on once with Canon’s free activation tool, from their developer programme.'), li('On the camera, open the Wi-Fi menu, choose ', path('Camera Control API'), ' and connect to the same network as this ', ios ? 'device.' : 'Mac.'), li('Enter the address shown on the camera.')], 'Connect', async () => { const m = /^(?:http:\/\/)?(\d+\.\d+\.\d+\.\d+)(?::(\d+))?/.exec(a.value.trim()); if (!m) throw new Error('Enter the address shown on the camera.'); await connectCanon(`http://${m[1]}:${m[2] || 8080}/ccapi`, 'Canon'); }, a);
}
async function ownCamera() { // the main camera on the back, in one tap
  if (!navigator.mediaDevices) throw new Error('This browser can’t use cameras. Open this page in Safari or Chrome.');
  const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }), id = st.getVideoTracks()[0].getSettings().deviceId; st.getTracks().forEach(t => t.stop());
  await connectCable(id, thing);
}
async function cableSteps() {
  const sel = el('select', { 'aria-label': 'Video source' }), hint = el('p', {});
  const fill = async ask => {
    if (!navigator.mediaDevices) throw new Error('This browser can’t use cameras. Open this page in Chrome or Safari.');
    if (ask) (await navigator.mediaDevices.getUserMedia({ video: true })).getTracks().forEach(t => t.stop());
    const d = (await navigator.mediaDevices.enumerateDevices()).filter(x => x.kind === 'videoinput' && x.label), old = sel.value;
    sel.replaceChildren(...d.map(x => el('option', { value: x.deviceId }, x.label))); const best = d.find(x => x.deviceId === old) || d.find(x => /sony|imaging edge|hdmi|cam ?link|capture|usb video/i.test(x.label)) || d[0]; if (best) sel.value = best.deviceId; sel.hidden = !d.length; return d.length;
  };
  steps(web && !navigator.usb ? 'This device’s camera' : 'HDMI or webcam', web && !navigator.usb ? [li('Allow the camera when your browser asks.'), li('Pick a camera below and connect. An iPad can also use a USB-C capture card.')] : [li(el('b', {}, 'HDMI: '), 'plug the camera into an HDMI capture card, and the card into the ' + (web ? 'computer' : 'Mac') + '. This gives the sharpest picture.'), li(el('b', {}, 'Webcam: '), 'any webcam works, and so does Sony’s free Imaging Edge Webcam over USB.'), li('Pick it below and connect.')], 'Connect', async () => { if (!sel.value) { if (!await fill(true)) throw new Error('No video source found. Check the cable, then try again.'); if (sel.options.length > 1) throw new Error('Pick your camera in the list, then connect.'); } await connectCable(sel.value, sel.selectedOptions[0].textContent.replace(/\s*\(.*/, '')); }, sel, hint);
  sel.hidden = true; try { await fill(false); if (sel.hidden) await fill(true); navigator.mediaDevices.ondevicechange = () => fill(false).catch(() => {}); } catch (e) { hint.textContent = why(e); hint.className = 'err'; }
}
$('#cams').onclick = () => camSheet(); $('#menu').onclick = menuSheet;
function camSheet() {
  const tick = (k, t) => el('label', { className: 'tick' }, el('input', { type: 'checkbox', checked: S[k], onchange: e => { S[k] = e.target.checked; save(); } }), t);
  open(head('Cameras'), ...cams.map(s => el('div', { className: 'row' }, el('button', { 'aria-pressed': s === active, onclick: () => { select(s); grid = false; paintAll(); closeSheet(); } }, s.name), control ? el('button', { onclick: () => { if (s.at) released.add(s.at); dropCam(s); cams.length ? camSheet() : closeSheet(); } }, 'Disconnect') : null)),
    el('div', { className: 'chips' }, control ? chip('Add camera', false, () => { closeSheet(); $('#start').hidden = false; home(); }) : null, cams.length > 1 ? chip('Show all', grid, () => { grid = !grid; paintAll(); closeSheet(); }) : null),
    ...(control ? [tick('auto', 'Copy new photos and clips to Media')] : []), cams.length > 1 ? el('p', {}, 'When all cameras are showing, Record and Photo work on every camera together.') : null);
}
const row = (t, d, fn) => el('div', { className: 'row' }, el('button', { onclick: fn }, el('b', {}, t), el('small', {}, d)));
function menuSheet() {
  const rep = problems.length ? problems.length + ' recent problems' : 'Version ' + VERSION;
  open(head('Menu'), ...(control ? [el('h3', {}, 'Picture'), el('div', { className: 'chips' }, ...Object.entries(QUAL).map(([k, [n]]) => chip(n, S.quality === k, () => { setQuality(k); menuSheet(); }))), el('p', {}, QUAL[S.quality][1])] : []),
    ...(control ? [row('Recording', `${RES[S.recRes][0]}, ${FMT[S.recFmt]}`, recSheet)] : []), ios ? null : row('Audio', audio.on ? 'On' : 'Listen, wind reduction, voice isolation', audioSheet), row('Customize', 'Choose and order your buttons', layoutSheet), ...(control && !ios ? [row('Share', 'Webcam for calls, phone as a second screen', shareSheet)] : []), row('Connection report', rep, reportSheet));
}
const tickRow = (on, t, fn) => el('label', { className: 'tick' }, el('input', { type: 'checkbox', checked: on, onchange: e => fn(e.target.checked) }), t);
function moreSheet() { open(head('Tools'), ...Object.keys(TOOLS).map(k => el('div', { className: 'row' }, el('button', { 'aria-pressed': isOn(k), onclick: () => { closeSheet(); tool(k); } }, TOOLS[k][0]), el('small', {}, isOn(k) && k !== 'rec' ? 'On' : ''))), el('div', { className: 'chips' }, chip('Customize buttons', false, layoutSheet))); }
function layoutSheet() {
  const again = () => { save(); paintAll(); const y = panel.scrollTop; layoutSheet(); panel.scrollTop = y; }, off = Object.keys(TOOLS).filter(k => !S.tools.includes(k)), move = (i, d) => () => { const a = S.tools, j = i + d; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; again(); };
  open(head('Customize'), el('h3', {}, 'Buttons on screen'), ...S.tools.map((k, i) => el('div', { className: 'row' }, el('button', { disabled: true }, TOOLS[k][0]), el('button', { 'aria-label': 'Move ' + TOOLS[k][0] + ' up', onclick: move(i, -1) }, '↑'), el('button', { 'aria-label': 'Move ' + TOOLS[k][0] + ' down', onclick: move(i, 1) }, '↓'), el('button', { onclick: () => { S.tools = S.tools.filter(x => x !== k); again(); } }, 'Hide'))),
    off.length ? el('h3', {}, 'Hidden (still under More)') : null, ...off.map(k => el('div', { className: 'row' }, el('button', { disabled: true }, TOOLS[k][0]), el('button', { onclick: () => { S.tools.push(k); again(); } }, 'Show'))),
    el('h3', {}, 'Bottom strip'), ...Object.entries({ ...EX, photo: 'Photo button', record: 'Record button' }).map(([k, n]) => tickRow(S.strip.includes(k), n, on => { S.strip = on ? [...S.strip, k] : S.strip.filter(x => x !== k); save(); paintExpo(); })),
    el('h3', {}, 'Button side, when the screen is wide'), el('div', { className: 'chips' }, chip('Left', S.side === 'left', () => { S.side = 'left'; again(); }), chip('Right', S.side === 'right', () => { S.side = 'right'; again(); })), el('button', { className: 'plain', onclick: () => { S.tools = STOCK.tools.filter(k => TOOLS[k]); S.strip = [...STOCK.strip]; S.side = 'right'; again(); } }, 'Reset layout'));
}
async function recSheet() {
  const s = active, chips = (o, cur, fn, dis = () => false) => el('div', { className: 'chips' }, ...Object.entries(o).map(([k, n]) => chip(Array.isArray(n) ? n[0] : n, cur === k, () => { fn(k); save(); recSheet(); }, dis(k) ? { disabled: true } : {}))), cam = el('div', {});
  const [w, h] = s ? recSize(s) : [0, 0], up = s && s.h < h * .9;
  open(head('Recording'), el('h3', {}, 'On the camera'), cam, el('h3', {}, 'In this app'), el('p', {}, s ? `Coming in: ${s.w} × ${s.h}. Recording: ${w} × ${h}.${up ? ' This only enlarges the picture; it adds no detail.' : ''}` : ''),
    s && s.h < 1000 && s.kind !== 'demo' ? el('p', {}, 'Over USB and Wi-Fi the camera only gives this small monitor picture. For full quality, record on the camera, then bring the clip in.') : null, el('div', { className: 'chips' }, chip('Receive from camera', false, () => receiveSheet())),
    chips(RES, S.recRes, k => { S.recRes = k; if (k === '4k' && S.quality !== 'high') setQuality('high'); if (k === '4k' && S.recFmt === 'avchd') S.recFmt = 'mp4'; }), chips(FMT, S.recFmt, k => { S.recFmt = k; if (k === 'avchd' && S.recRes === '4k') S.recRes = 'h1080'; }, k => k !== 'avchd' && !typeFor(k)), chips(RATE, S.recRate, k => S.recRate = k),
    tickRow(S.recLook, 'Record with the look applied', on => { S.recLook = on; save(); }), tickRow(S.preview, 'Also keep a small preview while the camera records', on => { S.preview = on; save(); }), el('p', {}, 'Stabilize, Skew fix and digital zoom are recorded too. AVCHD goes up to 1080p.'),
    el('h3', {}, '4K from an A7S'), el('p', {}, 'The A7S sends 4K only over HDMI, and only to a recorder that takes 4K. A 4K HDMI capture card counts as one. Set the mode dial to Movie, then MENU, Setup, HDMI 4K Output to 25p, 30p or 24p. Connect the card under HDMI or webcam, pick 4K above and record here.'));
  if (!s || !s.cam || !s.cam.formats || s.remote) return cam.replaceChildren(el('p', {}, 'Change the camera’s own recording format in its menu. This connection can’t.')); cam.replaceChildren(el('p', {}, 'Asking the camera'));
  const list = await s.cam.formats().catch(() => []); if (!list.length) return cam.replaceChildren(el('p', {}, 'This camera does not let an app change its recording format. Set File Format and Record Setting in its menu.'));
  cam.replaceChildren(...list.flatMap(f => [el('p', {}, f.name + (f.can ? '' : ' (set on the camera)')), el('div', { className: 'chips' }, ...(f.choices.length ? f.choices : [f.value]).map(v => chip(v, v === f.value, async () => { await act(f.set(v)); recSheet(); }, f.can ? {} : { disabled: true })))]));
}

/* -------------------------------------------------------------- sound -- */
const audio = new CamAudio.Live(); let hearing = null, soundFrom = '';
async function soundOn(id) { audio.close(); soundFrom = ''; if (id) { await audio.open(id, S.audio); soundFrom = id; if (info.kind === 'mac') audio.tap(sendSound); } paintTools(); }
let soundQ = [], soundBusy = false, soundN = 0, ears = false;
async function sendSound(pcm) { // to a phone that is listening
  soundQ.push(pcm); if (!ears && soundQ.length < 24) return; if (soundBusy) { if (soundQ.length > 40) soundQ.shift(); return; } soundBusy = true;
  try { const list = soundQ.splice(0), all = new Int16Array(list.reduce((a, x) => a + x.length, 0)); let o = 0; for (const x of list) { all.set(x, o); o += x.length; } ears = !!(await api('sound', {}, { method: 'POST', body: ears ? all : new Int16Array(0) })).headers.get('X-Viewers'); } catch (e) { /* helper gone */ } soundBusy = false;
}
async function hear() { if (hearing) { hearing.close(); hearing = null; paintTools(); return; } const p = hearing = new CamAudio.Player(); paintTools(); let n = 0; while (hearing === p) try { const r = await api('sound', { after: n }); if (r.status === 204) continue; n = +r.headers.get('X-Seq'); p.push(new Int16Array(await r.arrayBuffer())); } catch (e) { await sleep(500); } }
async function audioSheet() {
  if (viewer) return open(head('Audio'), tickRow(!!hearing, 'Listen on this device', () => hear()), el('p', {}, 'Plays the sound from your Mac, a moment behind the picture. It uses this device’s speaker, headphones or AirPods. On iPhone, switch off silent mode to hear the speaker.'));
  const A = S.audio, set = async (k, v) => { A[k] = v; save(); try { await audio.set(A); } catch (e) { note(e); err.textContent = why(e); } }, err = el('p', { className: 'err', role: 'alert' }), meter = el('i', {}), body = el('div', {}), src = el('select', { className: 'field', 'aria-label': 'Sound from' });
  open(head('Audio'), el('p', {}, 'Sound from'), src, el('div', { className: 'meter' }, meter), tickRow(A.listen, 'Listen live', on => set('listen', on)), el('label', { className: 'slide' }, 'Volume', el('input', { type: 'range', min: 0, max: 100, value: A.volume, oninput: e => set('volume', +e.target.value) }), el('span', {})), body, tickRow(A.wind, 'AI wind reduction', on => set('wind', on)), tickRow(A.voice, 'AI voice isolation', on => set('voice', on)), err,
    el('p', {}, 'What you hear is also what gets recorded here. The camera’s own recording keeps its original sound.'), el('p', {}, 'Cameras send sound over HDMI only, not over USB control or Wi-Fi. Listening on speakers next to the camera can howl: use headphones or AirPods.'));
  const list = async () => { const d = await navigator.mediaDevices.enumerateDevices().catch(() => []), ins = d.filter(x => x.kind === 'audioinput' && x.deviceId && !/^(default|communications)$/.test(x.deviceId)), outs = d.filter(x => x.kind === 'audiooutput' && x.deviceId); src.replaceChildren(el('option', { value: '' }, 'Off'), ...ins.map((x, i) => el('option', { value: x.deviceId }, x.label || 'Sound input ' + (i + 1)))); src.value = soundFrom; if (!ins.some(x => x.label)) src.append(el('option', { value: 'ask' }, 'Show sound inputs'));
    if (window.AudioContext && AudioContext.prototype.setSinkId && outs.some(x => x.label)) { const o = el('select', { className: 'field', 'aria-label': 'Play through', onchange: e => set('sink', e.target.value) }, el('option', { value: '' }, 'This computer’s current output'), ...outs.filter(x => !/^(default|communications)$/.test(x.deviceId)).map(x => el('option', { value: x.deviceId }, x.label))); o.value = outs.some(x => x.deviceId === A.sink) ? A.sink : ''; body.replaceChildren(el('p', {}, 'Play through'), o); } else body.replaceChildren(el('p', {}, 'Plays through this device’s current output, AirPods included.')); };
  src.onchange = async () => { err.textContent = ''; try { if (src.value === 'ask') { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach(t => t.stop()); return list(); } await soundOn(src.value); list(); } catch (e) { note(e); err.textContent = e.name === 'NotAllowedError' ? 'The microphone is blocked for this page. Allow it, then try again.' : 'That sound input could not be opened.'; } };
  if (!navigator.mediaDevices) { src.hidden = true; err.textContent = 'This browser can’t take sound here.'; return; } await list(); (function tick() { if (sheet.hidden || !meter.isConnected) return; meter.style.width = Math.min(100, audio.read() * 100) + '%'; requestAnimationFrame(tick); })();
}
// A capture card's sound arrives as a separate device that belongs to the same box.
async function cableSound(videoId) { if (audio.on) return; const d = await navigator.mediaDevices.enumerateDevices(), v = d.find(x => x.deviceId === videoId), a = v && v.groupId && !/facetime|built-?in|front|back/i.test(v.label) && d.find(x => x.kind === 'audioinput' && x.groupId === v.groupId && !/^(default|communications)$/.test(x.deviceId)); if (a) await soundOn(a.deviceId); }

function report() {
  const hex = a => [...a].map(x => x.toString(16)).join(' ');
  return [`A7S Monitor ${VERSION} (${info.kind})`, navigator.userAgent, ...cams.flatMap(s => { const c = s.cam; return ['', `${s.name}: ${s.kind}, ${s.w}x${s.h}, ${s.fps} fps ${s.note}`, ...(c ? [Object.entries(c.params).map(([k, p]) => `${k}=${p.value}${c.can(k) ? '' : ' (read only)'}${p.choices ? ` [${p.choices.length}]` : ''}`).join(', '), c.api ? 'Functions: ' + [...c.api].join(' ') : '', c.codes ? `Protocol ${c.version}, codes: ${hex(c.codes)}` : '', c.all ? 'Properties: ' + Object.entries(c.all).map(([k, p]) => `${(+k).toString(16)}=${String(p.value).slice(0, 20)}/${p.enabled}`).join(' ') : ''] : [])]; }), '', problems.length ? 'Problems:' : 'No problems recorded', ...problems].filter((x, i, a) => x || a[i - 1]).join('\n');
}
function reportSheet() { const t = report(); open(head('Connection report'), el('p', {}, 'If a control does nothing, use it once, then copy this and send it to whoever helps you. It lists what your camera allows.'), el('div', { className: 'chips' }, chip('Copy report', true, async e => { try { await navigator.clipboard.writeText(t); e.target.textContent = 'Copied'; } catch (x) { e.target.textContent = 'Select the text below'; } })), el('pre', {}, t)); }
async function shareSheet() {
  try { info = await (await api('info')).json(); } catch (e) { return; }
  const u = info.links[0], out = location.href.split(/[?#]/)[0] + '?out=1', kids = [head('Share')];
  const tick = (k, t) => el('label', { className: 'tick' }, el('input', { type: 'checkbox', checked: S[k], onchange: e => { S[k] = e.target.checked; save(); publish(); } }), t);
  kids.push(el('h3', {}, 'Webcam'), el('p', {}, 'Use this camera, with your look, in Zoom, Meet, Teams or a stream.'), web ? el('ol', {}, li('Open the clean window. Keep this one open too.'), li('In your call, share that window. Or in OBS (free), add it as a Window Capture and press Start Virtual Camera.')) : el('ol', {}, li('In OBS (free), add a Browser source with this address, 1920 by 1080:'), li('Press Start Virtual Camera.'), li('Choose OBS Virtual Camera in your call.')), web ? null : el('code', {}, out), tick('outFill', 'Fill the 16:9 frame'), tick('outFlip', 'Mirror'),
    el('div', { className: 'chips' }, web ? null : chip('Copy address', false, async e => { try { await navigator.clipboard.writeText(out); e.target.textContent = 'Copied'; } catch (x) { e.target.textContent = 'Select it above to copy'; } }), chip('Open clean window', false, () => window.open(out, 'a7s-out', 'width=1280,height=720'))));
  if (web) return open(...kids, el('h3', {}, 'Phone or tablet'), el('p', {}, 'Watching this camera from your phone needs the Mac app.'), el('div', { className: 'chips' }, chip(handheld ? 'Show me how' : 'Get the app', false, () => { closeSheet(); $('#start').hidden = false; home(); appSteps(); })));
  kids.push(el('h3', {}, 'Phone or tablet'));
  if (!u) kids.push(el('p', {}, 'This Mac is not on a network that a phone can join.')); else {
    const q = qrcode(0, 'M'); q.addData(u); q.make(); const box = el('div', { id: 'qr' }); box.innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
    kids.push(el('p', {}, 'Put your phone on the same Wi-Fi as this Mac, then scan this with its camera.'), box, el('code', {}, u), el('p', {}, 'In Safari, use Share, Add to Home Screen for a full-screen monitor. If the Mac is on a camera’s own Wi-Fi, your phone usually can’t join it too.'), el('p', {}, 'Anyone with this link on your network can watch, open your library and press record while A7S Monitor is open.'));
  }
  open(...kids);
}
window.__test = { S, audio, paintAll, soundOn, report, setZoom, get zoom() { return zoom; }, get cams() { return cams; }, get active() { return active; }, get grid() { return grid; }, connectSony, connectPtp, connectCanon };
if (stopped) { $('#lead').textContent = 'The A7S Monitor app has stopped. Open it again.'; return; }
if (control && !ios) { setInterval(() => api('info').catch(() => {}), 30000); commands(); publish(); }
paintTools();
if (viewer) follow(); else home(); if (ios) watchCable(); if (control && !web) rxPoll();
})();
