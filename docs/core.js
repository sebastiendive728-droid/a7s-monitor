// Camera protocols and colour maths. No DOM in here, so it can be tested in Node.
(function (root) {
'use strict';
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------------------------------------------------------------- Wi-Fi --
   Sony Camera Remote API (JSON over HTTP), spoken by the Smart Remote app
   that runs on the A7S. `rpc(url, body, timeoutMs)` is supplied by the host. */
const ENDPOINTS = [
  'http://192.168.122.1:8080/sony/camera',
  'http://10.0.0.1:10000/sony/camera',
  'http://192.168.122.1:10000/sony/camera',
];

class WifiCamera {
  constructor(host, sid, onChange, onMedia) {
    this.host = host; this.sid = sid; this.onChange = onChange || (() => {}); this.onMedia = onMedia || (() => {});
    this.kind = 'wifi'; this.id = 1; this.api = new Set(); this.alive = false; this.seen = new Set();
    this.params = {}; this.status = ''; this.shootMode = ''; this.shootModes = []; this.functions = []; this.media = null; this.battery = null;
  }
  async call(method, params = [], timeout = 8000, version = '1.0', service = 'camera') {
    const r = await this.host.rpc(this.url.replace(/camera$/, service), { method, params, id: this.id++, version }, timeout);
    if (r.error) { const e = new Error(r.error[1] || 'Camera refused'); e.code = r.error[0]; throw e; }
    return r.result || r.results || [];
  }
  async connect({ url = '', quality = 'mid' } = {}) {
    const list = url ? [url] : ENDPOINTS;
    // Ask every known address at once; first to answer wins.
    const found = await new Promise(res => {
      let left = list.length;
      list.forEach(async u => {
        try {
          const r = await this.host.rpc(u, { method: 'getAvailableApiList', params: [], id: 1, version: '1.0' }, 5000);
          if (r.result) return res({ u, names: r.result[0] });
        } catch (e) { /* try the others */ }
        if (--left === 0) res(null);
      });
    });
    if (!found) throw new Error('no-camera');
    this.url = found.u; this.api = new Set(found.names); this.alive = true;
    if (this.api.has('startRecMode')) await this.call('startRecMode').catch(() => {});
    for (let i = 0; i < 20 && !this.api.has('startLiveview'); i++) {
      await sleep(400);
      this.api = new Set((await this.call('getAvailableApiList').catch(() => [[...this.api]]))[0]);
    }
    await this.picture(quality);
    // Ask for full-size photos rather than 2 megapixel previews.
    this.call('setPostviewImageSize', ['Original']).catch(() => {});
    await this.poll(false).catch(() => {});
    this.first = false; this.loop();
    return this;
  }
  async picture(quality) {
    let lv; this.quality = quality;
    if (quality === 'high') lv = await this.call('startLiveviewWithSize', ['L']).catch(() => null);
    if (!lv) lv = await this.call('startLiveview');
    await this.host.startStream(this.sid, lv[0]);
  }
  async setQuality(q) { await this.call('stopLiveview').catch(() => {}); await this.picture(q); }
  async poll(wait) { this.absorb(await this.call('getEvent', [wait], wait ? 45000 : 8000)); }
  async loop() {
    let bad = 0;
    while (this.alive) {
      try { await this.poll(true); bad = 0; }
      catch (e) {
        if (!this.alive) return;
        if (e.code === 2 || e.code === 40402) { await sleep(200); continue; } // timeout / already polling
        if (++bad > 4) { this.lost = true; this.onChange(this); }
        await sleep(1000);
      }
    }
  }
  absorb(result) {
    const items = result.flat(2).filter(x => x && x.type);
    const P = this.params;
    for (const i of items) switch (i.type) {
      case 'availableApiList': this.api = new Set(i.names); break;
      case 'cameraStatus': this.status = i.cameraStatus; break;
      case 'cameraFunction': this.functions = i.cameraFunctionCandidates || []; break;
      case 'shootMode': this.shootMode = i.currentShootMode; this.shootModes = i.shootModeCandidates || []; break;
      case 'takePicture': (i.takePictureUrl || []).flat().forEach(u => this.got(u, this.first === undefined)); break; // photo taken with the camera's own button
      case 'exposureMode': P.mode = { value: i.currentExposureMode, choices: i.exposureModeCandidates || [] }; break;
      case 'shutterSpeed': P.shutter = { value: i.currentShutterSpeed, choices: i.shutterSpeedCandidates || [] }; break;
      case 'fNumber': P.iris = { value: i.currentFNumber, choices: i.fNumberCandidates || [] }; break;
      case 'isoSpeedRate': P.iso = { value: i.currentIsoSpeedRate, choices: i.isoSpeedRateCandidates || [] }; break;
      case 'exposureCompensation': {
        const s = i.stepIndexOfExposureCompensation === 2 ? 2 : 3, c = [];
        for (let n = i.minExposureCompensation; n <= i.maxExposureCompensation; n++) c.push(evText(n / s));
        P.ev = { value: evText(i.currentExposureCompensation / s), choices: c, min: i.minExposureCompensation }; break;
      }
      case 'whiteBalance': {
        const k = i.currentColorTemperature;
        P.wb = { value: k > 0 ? k + 'K' : i.currentWhiteBalanceMode, mode: i.currentWhiteBalanceMode, choices: (P.wb && P.wb.choices) || [] };
        break;
      }
      case 'storageInformation': if (i.recordTarget !== false) this.media = i; break;
      case 'batteryInfo': {
        const b = (i.batteryInfo || [])[0];
        if (b && b.levelDenom > 0) this.battery = Math.round(100 * b.levelNumer / b.levelDenom); break;
      }
    }
    if (this.api.has('getAvailableWhiteBalance') && P.wb && !P.wb.choices.length && !this.wbAsked) {
      this.wbAsked = true;
      this.call('getAvailableWhiteBalance').then(r => {
        P.wb.choices = (r[1] || []).map(x => x.whiteBalanceMode).filter(x => x !== 'Color Temperature'); this.onChange(this);
      }).catch(() => {});
    }
    this.onChange(this);
  }
  got(url, old) { if (this.seen.has(url)) return; this.seen.add(url); if (!old) this.onMedia({ url, name: nameFrom(url, 'photo.jpg') }); }
  can(p) { return this.api.has({ shutter: 'setShutterSpeed', iris: 'setFNumber', iso: 'setIsoSpeedRate', ev: 'setExposureCompensation', wb: 'setWhiteBalance', mode: 'setExposureMode' }[p]); }
  async set(p, v) {
    const P = this.params[p];
    if (p === 'ev') await this.call('setExposureCompensation', [P.choices.indexOf(v) + P.min]);
    else if (p === 'wb') await this.call('setWhiteBalance', [v, false, -1]);
    else await this.call({ shutter: 'setShutterSpeed', iris: 'setFNumber', iso: 'setIsoSpeedRate', mode: 'setExposureMode' }[p], [v]);
    P.value = v; this.onChange(this);
  }
  async step(p, d) {
    const P = this.params[p]; if (!P) return;
    const i = P.choices.indexOf(P.value), n = P.choices[i + d];
    if (i >= 0 && n !== undefined) await this.set(p, n);
  }
  get canFocus() { return this.api.has('setTouchAFPosition'); }
  async focusAt(x, y) { const [, r] = [0, await this.call('setTouchAFPosition', [Math.round(x * 1000) / 10, Math.round(y * 1000) / 10], 10000)]; const a = r[1] || {}; if (a.AFResult === false) { const e = new Error('nofocus'); e.code = 'nofocus'; throw e; } }
  get canZoom() { return this.api.has('actZoom'); }
  zoom(dir) { if (dir) this.zoomed = dir > 0 ? 'in' : 'out'; return this.call('actZoom', [this.zoomed || 'in', dir ? 'start' : 'stop']); }
  async formats() { // what the camera itself offers for its own recordings
    const out = [], ask = async (get, set, name, list) => { if (!this.api.has(get)) return; const r = await this.call(get).catch(() => null); if (!r) return; const c = list(r); if (c.choices.length) out.push({ name, value: c.value, choices: c.choices, can: this.api.has(set), set: v => this.call(set, [c.wrap ? c.wrap(v) : v]) }); };
    await ask('getAvailableMovieFileFormat', 'setMovieFileFormat', 'File format', r => ({ value: (r[0] || {}).movieFileFormat, choices: (r[0] || {}).candidate || [], wrap: v => ({ movieFileFormat: v }) }));
    await ask('getAvailableMovieQuality', 'setMovieQuality', 'Resolution and quality', r => ({ value: r[0], choices: r[1] || [] }));
    return out;
  }
  get recording() { return /MovieRecording|MovieWaitRecStart/.test(this.status); }
  get canRecord() { return this.api.has('startMovieRec') || this.api.has('stopMovieRec') || this.shootModes.includes('movie'); }
  async to(mode) { if (this.shootMode !== mode && this.shootModes.includes(mode)) { await this.call('setShootMode', [mode]); this.shootMode = mode; await sleep(600); } }
  async record() {
    if (this.recording) { await this.call('stopMovieRec', [], 15000); return this.fetchMovie(); }
    await this.to('movie');
    return this.call('startMovieRec', [], 15000);
  }
  get canPhoto() { return this.api.has('actTakePicture') || this.shootModes.includes('still'); }
  async photo() {
    await this.to('still');
    let r; try { r = await this.call('actTakePicture', [], 30000); } catch (e) { if (e.code !== 40403) throw e; r = await this.call('awaitTakePicture', [], 60000); } // long exposure still running
    r.flat(2).forEach(u => this.got(u));
  }
  // Some cameras can switch to "Contents Transfer" and hand over the clip.
  get sendsVideo() { return this.functions.includes('Contents Transfer'); }
  async fetchMovie() {
    if (!this.sendsVideo) return false;
    for (let i = 0; i < 40 && !/IDLE/.test(this.status); i++) await sleep(250);
    await this.call('setCameraFunction', ['Contents Transfer'], 15000);
    try {
      for (let i = 0; i < 20 && this.status !== 'ContentsTransfer'; i++) await sleep(250);
      const src = (await this.call('getSourceList', [{ scheme: 'storage' }], 8000, '1.0', 'avContent')).flat()[0];
      const list = (await this.call('getContentList', [{ uri: src.source, stIdx: 0, cnt: 1, view: 'flat', sort: 'descending' }], 15000, '1.3', 'avContent')).flat();
      const o = list[0] && list[0].content && list[0].content.original && list[0].content.original[0];
      if (o) await this.onMedia({ url: o.url, name: o.fileName || nameFrom(o.url, 'clip.mp4') });
      return !!o;
    } finally {
      await this.call('setCameraFunction', ['Remote Shooting'], 15000).catch(() => {});
      for (let i = 0; i < 20 && !this.api.has('startLiveview'); i++) await sleep(250);
      await this.picture(this.quality).catch(() => {});
    }
  }
  // Photo mode at 3:2 shows the whole sensor instead of the 16:9 movie crop.
  async openGate(on) {
    if (this.recording) return;
    if (on) { this.before = this.shootMode; await this.to('still'); const r = await this.call('getAvailableStillSize').catch(() => null); const c = r && (r[1] || []).find(x => x.aspect === '3:2'); if (c) await this.call('setStillSize', [c.aspect, c.size]).catch(() => {}); }
    else await this.to(this.before || 'movie');
    await this.setQuality(this.quality);
  }
  async close() { this.alive = false; await this.host.stopStream(this.sid).catch(() => {}); if (this.url) await this.call('stopLiveview', [], 2000).catch(() => {}); }
}
const nameFrom = (u, d) => { const n = decodeURIComponent(u.split('?')[0].split('/').pop() || '').replace(/[^\w.-]/g, '_'); return /\.\w{2,4}$/.test(n) ? n : d; };

/* ------------------------------------------------------ Sony PTP (USB, IP) --
   "PC Remote". The same commands travel over a USB cable or over the network.
   Codes follow the public notes of libgphoto2 and alpha2go.
   `host.ptp(sid, code, params, bytes)` -> { rc, data }. */
const OK = 0x2001, LIVE = 0xffffc002, SHOT = 0xffffc001;
const PROP = { shutter: 0xd20d, iris: 0x5007, iso: 0xd21e, ev: 0x5010, wb: 0x5005 };
const SIZE = { 1: 1, 2: 1, 3: 2, 4: 2, 5: 4, 6: 4, 7: 8, 8: 8 };
const WBN = { 2: 'Auto', 4: 'Day', 6: 'Tungsten', 7: 'Flash', 0x8001: 'Fluor. −1', 0x8002: 'Fluor. 0', 0x8003: 'Fluor. +1', 0x8004: 'Fluor. +2', 0x8010: 'Cloudy', 0x8011: 'Shade', 0x8012: 'Kelvin', 0x8020: 'Custom 1', 0x8021: 'Custom 2', 0x8022: 'Custom 3', 0x8023: 'Custom', 0x8030: 'Underwater' };

function parseProps(buf) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength), out = {};
  let o = 8;
  const read = t => {
    if (t === 0xffff) { const n = v.getUint8(o); let s = ''; for (let i = 0; i < n; i++) { const c = v.getUint16(o + 1 + i * 2, true); if (c) s += String.fromCharCode(c); } o += 1 + n * 2; return s; }
    if (t & 0x4000) { const n = v.getUint32(o, true); o += 4; const a = []; for (let i = 0; i < n; i++) a.push(read(t & ~0x4000)); return a; }
    const n = SIZE[t]; if (!n) throw new Error('type');
    const r = t === 1 ? v.getInt8(o) : t === 2 ? v.getUint8(o) : t === 3 ? v.getInt16(o, true) : t === 4 ? v.getUint16(o, true) : t === 5 ? v.getInt32(o, true) : t === 6 ? v.getUint32(o, true) : Number(v.getBigUint64(o, true));
    o += n; return r;
  };
  const list = type => { const n = v.getUint16(o, true), a = []; o += 2; for (let i = 0; i < n; i++) a.push(read(type)); return a; };
  try {
    while (o + 6 < v.byteLength) {
      const code = v.getUint16(o, true), type = v.getUint16(o + 2, true), enabled = v.getUint8(o + 5);
      o += 6; read(type); const value = read(type), form = v.getUint8(o++); let choices = [];
      out[code] = { value, type, enabled, choices };
      if (form === 1) { read(type); read(type); read(type); }
      if (form === 2) { choices = list(type); if (o + 2 <= v.byteLength && v.getUint16(o, true) < 0x200) { const all = list(type); if (!choices.length) choices = all; } } // newer bodies add a second list
      out[code].choices = choices;
    }
  } catch (e) { /* truncated tail: keep what was read */ }
  return out;
}
function jpegFromLive(d) {
  if (d.length < 8) return null;
  const off = (d[0] | d[1] << 8 | d[2] << 16 | d[3] << 24) >>> 0;
  if (off + 1 < d.length && d[off] === 0xff && d[off + 1] === 0xd8) return d.subarray(off);
  for (let i = 0; i + 1 < d.length; i++) if (d[i] === 0xff && d[i + 1] === 0xd8) return d.subarray(i);
  return null;
}
// File name inside a PTP ObjectInfo block.
function objectName(d) { let s = ''; for (let i = 0; i < d[52]; i++) { const c = d[53 + i * 2] | d[54 + i * 2] << 8; if (c) s += String.fromCharCode(c); } return s.replace(/[^\w.-]/g, '_'); }
// Card listing of newer bodies (0x923C). Returns videos and photos with their files.
function parseContents(d) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength); let o = 0x90; const u32 = () => { o += 4; return v.getUint32(o - 4, true); }, u64 = () => { o += 8; return Number(v.getBigUint64(o - 8, true)); };
  const n = u32(), out = [];
  for (let i = 0; i < n; i++) {
    const c = { type: u32(), id: u32(), files: [] }; o += 20; c.created = u64(); o += 24 + 4 + 4 + 4; const marks = u32(); o += marks; const f = u32();
    for (let k = 0; k < f; k++) {
      const id = v.getUint16(o, true); o += 4; const l = u32(); let path = ''; for (let q = 0; q < l; q++) { const x = v.getUint8(o + q); if (x) path += String.fromCharCode(x); } o += l;
      const format = u32(), size = u64(); o += 32; if (u32()) o += 8; if (u32()) o += 76; if (u32()) o += 16;
      c.files.push({ id, path, format, size });
    }
    out.push(c);
  }
  return out;
}
const usbText = {
  shutter: n => { let a = n >>> 16, b = n & 0xffff; if (!n) return 'BULB'; if (b === 10 && a % 10 === 0) { a /= 10; b = 1; } return b === 1 ? a + '"' : a === 1 ? '1/' + b : a >= b ? (a / b).toFixed(1).replace('.0', '') + '"' : a + '/' + b; },
  iris: n => (n / 100).toFixed(1).replace(/^(\d\d)\.0$/, '$1'),
  iso: n => (n & 0xffffff) === 0xffffff ? 'AUTO' : String(n & 0xffffff),
  ev: n => evText(n / 1000),
  wb: n => WBN[n] || 'Other',
};
const FORMATS = { 1: 'AVCHD', 2: 'MP4', 3: 'XAVC S 4K', 4: 'XAVC S HD', 5: 'XAVC HS 8K', 6: 'XAVC HS 4K', 7: 'XAVC S-L 4K', 8: 'XAVC S-L HD', 9: 'XAVC S-I 4K', 10: 'XAVC S-I HD' };
const pack = (v, type) => { const n = SIZE[type], a = new Uint8Array(n); let x = v < 0 ? v + 2 ** (8 * n) : v; for (let i = 0; i < n; i++) { a[i] = x % 256; x = Math.floor(x / 256); } return a; };

class PtpCamera {
  constructor(host, sid, onChange, onMedia) {
    this.host = host; this.sid = sid; this.onChange = onChange || (() => {}); this.onMedia = onMedia || (() => {}); this.kind = 'ptp';
    this.params = {}; this.alive = false; this.recording = false; this.battery = null; this.codes = new Set(); this.q = Promise.resolve(); this.cursor = 0;
  }
  // PTP allows one transaction at a time.
  turn(fn) { return (this.q = this.q.catch(() => {}).then(fn)); }
  ptp(code, params = [], bytes = null) { return this.turn(() => this.host.ptp(this.sid, code, params, bytes)); }
  async must(code, params, bytes) { const r = await this.ptp(code, params, bytes); if (r.rc !== OK) throw new Error('USB error 0x' + r.rc.toString(16)); return r; }
  async connect({ onFrame, quality = 'mid' }) {
    await this.must(0x9201, [1, 0, 0]); await this.must(0x9201, [2, 0, 0]);
    // Ask for the 2020 protocol; older bodies answer with their own (0xC8).
    for (let i = 0; i < 20; i++) {
      const { data: d } = await this.must(0x9202, [0x12c, 1]);
      if (d.length > 2) { this.version = d[0] | d[1] << 8; for (let o = 2; o + 4 <= d.length;) { const n = d[o] | d[o + 1] << 8; o += 4; for (let k = 0; k < n && o + 1 < d.length; k++, o += 2) this.codes.add(d[o] | d[o + 1] << 8); } break; }
      await sleep(100);
    }
    this.modern = this.version >= 0x12c;
    await this.must(0x9201, [3, 0, 0]);
    this.alive = true; await this.refresh().catch(() => {});
    await this.prefer(0xd222, 0x11); // photos to the card and to us
    await this.prefer(0xd268, 1); // at full size
    await this.setQuality(quality);
    this.loop(onFrame); return this;
  }
  async prefer(code, value) { const p = this.all && this.all[code]; if (p && p.value !== value && p.choices.includes(value)) await this.ptp(0x9205, [code], pack(value, p.type)).catch(() => {}); }
  async setQuality(q) { await this.prefer(0xd26a, q === 'fast' ? 1 : 2); }
  async refresh() {
    const r = await this.must(0x9209), all = this.all = parseProps(r.data);
    for (const k in PROP) { const p = all[PROP[k]]; if (p) this.params[k] = { value: usbText[k](p.value), raw: p.value, type: p.type, raws: p.choices, choices: [...new Set(p.choices.map(usbText[k]))] }; }
    if (all[0xd21d]) this.recording = all[0xd21d].value === 1; if (all[0xd241]) this.format = all[0xd241];
    if (all[0xd218] && all[0xd218].value > 0) this.battery = all[0xd218].value;
    this.onChange(this);
    if (all[0xd215] && all[0xd215].value >= 0x8000) await this.fetchShot();
  }
  async fetchShot() { // the camera is holding a new photo for us
    const i = await this.ptp(0x1008, [SHOT]); if (i.rc !== OK) return;
    const name = objectName(i.data) || 'photo.jpg';
    await this.turn(() => this.onMedia({ ptp: [0x1009, [SHOT]], name }));
  }
  async loop(onFrame) {
    let bad = 0, ready = false, last = 0;
    while (this.alive) {
      try {
        if (!ready) { const i = await this.ptp(0x1008, [LIVE]); if (i.rc === OK) ready = true; else await sleep(50); }
        const r = await this.ptp(0x1009, [LIVE]);
        const j = r.rc === OK && jpegFromLive(r.data);
        if (j) { bad = 0; onFrame(j); }
        else { if (r.rc !== 0x200f) ready = false; if (++bad > 250) throw new Error('No picture'); await sleep(20); }
        if (Date.now() - last > 700) { last = Date.now(); await this.refresh(); }
      } catch (e) { if (!this.alive) return; this.alive = false; this.lost = true; this.onChange(this); }
    }
  }
  can(p) { return !!this.params[p] && (p !== 'wb' || this.modern && this.params.wb.choices.length > 0); }
  async step(p, d) {
    const P = this.params[p];
    if (this.modern && P.choices.length) { const n = P.choices[P.choices.indexOf(P.value) + d]; return n === undefined ? undefined : this.set(p, n); }
    // Older bodies move settings one notch at a time, like turning the dial.
    const was = P.value; await this.must(0x9207, [PROP[p]], Uint8Array.of(d > 0 ? 1 : 0xff));
    for (let k = 0; k < 9 && this.params[p].value === was; k++) { await sleep(120); await this.refresh(); }
    this.kept(p, was);
  }
  async set(p, text) {
    const P = this.params[p], raw = P.raws.find(x => usbText[p](x) === text); if (raw === undefined) return;
    if (this.modern) { await this.must(0x9205, [PROP[p]], pack(raw, P.type)); const was = P.value; for (let k = 0; k < 8; k++) { await sleep(120); await this.refresh(); if (this.params[p].value === text) return; } if (was !== text) this.kept(p, was); return; }
    const first = P.value;
    for (let i = 0; i < 12 && this.params[p].value !== text; i++) { // walk the dial to the wanted value
      const now = this.params[p], d = now.choices.indexOf(text) - now.choices.indexOf(now.value), was = now.value;
      await this.must(0x9207, [PROP[p]], Uint8Array.of((i ? Math.sign(d) : Math.max(-120, Math.min(120, d))) & 255));
      for (let k = 0; k < 8 && this.params[p].value === was; k++) { await sleep(120); await this.refresh(); }
      if (this.params[p].value === was) break;
    }
    if (first !== text) this.kept(p, first);
  }
  // Say so when the camera ignores a change, instead of quietly showing the old value.
  kept(p, was) { if (this.params[p] && this.params[p].value === was) { const e = new Error('kept'); e.code = 'kept'; e.what = p; e.value = was; throw e; } }
  get canFocus() { return this.codes.has(0xd2dc) || this.codes.has(0xd2e4); }
  async focusAt(x, y) {
    const at = pack((Math.round(x * 639) << 16 | Math.round(y * 479)) >>> 0, 6), area = this.all && this.all[0xd22c], touch = this.all && this.all[0xd284];
    if (this.codes.has(0xd2e4) && touch && touch.value === 1) { await this.must(0x9207, [0xd2e4], at); return; }
    // Only the movable spot areas can be placed: switch to one once, then it stays put.
    if (area && ![0x101, 0x102, 0x103].includes(area.value)) { const spot = [0x102, 0x101, 0x103].find(v => area.choices.includes(v)); if (spot) { await this.ptp(0x9205, [0xd22c], pack(spot, area.type)); await sleep(80); } }
    await this.must(0x9207, [0xd2dc], at); await this.must(0x9207, [0xd2c1], this.u16(2));
    try { for (let i = 0; i < 12; i++) { await sleep(70); await this.refresh(); const f = this.all[0xd213]; if (f && f.value === 2) return; if (f && f.value === 3) { const e = new Error('nofocus'); e.code = 'nofocus'; throw e; } } } finally { await this.ptp(0x9207, [0xd2c1], this.u16(1)); }
  }
  get canZoom() { const z = this.all && this.all[0xd25b]; return this.codes.has(0xd2dd) && (!z || z.value === 1); }
  zoom(dir) { return this.must(0x9207, [0xd2dd], Uint8Array.of(dir & 255)); }
  async formats() {
    const p = this.format; if (!p) return []; const n = v => FORMATS[v] || 'Format ' + v;
    return [{ name: 'File format', value: n(p.value), choices: p.choices.map(n), can: p.choices.length > 0, set: async t => { await this.must(0x9205, [0xd241], pack(p.choices.find(v => n(v) === t), p.type)); await sleep(300); await this.refresh(); } }];
  }
  u16(n) { return Uint8Array.of(n & 255, n >> 8); }
  get canRecord() { return true; }
  get sendsVideo() { return this.codes.has(0x923c); }
  async record() {
    const stop = this.recording;
    await this.must(0x9207, [0xd2c8], this.u16(2)); await sleep(150); await this.must(0x9207, [0xd2c8], this.u16(1));
    if (stop && this.sendsVideo) { await sleep(1500); return this.fetchMovies(); }
  }
  async contents() {
    const out = []; let at = this.cursor;
    for (let i = 0; i < 100; i++) {
      const page = parseContents((await this.must(0x923c, [at % 2 ** 32, Math.floor(at / 2 ** 32), 100, 1, 0])).data);
      out.push(...page); if (page.length) at = page[page.length - 1].created; if (page.length < 100) break;
    }
    this.cursor = at; return out;
  }
  async fetchMovies() { // the clip that was just recorded, from slot 1
    if (!this.primed) { const n = await this.ptp(0x923b, [1]); if (n.rc !== OK || !n.data[0] && !n.data[1]) return false; }
    const clips = (await this.contents()).filter(c => c.type === 4), last = this.primed ? clips : clips.slice(-1); this.primed = true;
    for (const c of last) for (const f of c.files.filter(f => f.format === 0xb982)) {
      const name = f.path.split('/').pop().replace(/[^\w.-]/g, '_'), part = 4 << 20;
      for (let at = 0; at < f.size; at += part) { // in pieces, so the picture keeps moving
        const n = Math.min(part, f.size - at), end = at + n >= f.size;
        await this.turn(() => this.onMedia({ ptp: [0x923d, [c.id, (1 << 24 | f.id) >>> 0, at % 2 ** 32, Math.floor(at / 2 ** 32), (n | (end ? 2 ** 31 : 0)) >>> 0]], name, at, size: f.size, end }));
      }
    }
    return last.length > 0;
  }
  get canPhoto() { return true; }
  async photo() {
    await this.must(0x9207, [0xd2c1], this.u16(2)); await sleep(400); await this.must(0x9207, [0xd2c2], this.u16(2)); await sleep(150);
    await this.must(0x9207, [0xd2c2], this.u16(1)); await this.must(0x9207, [0xd2c1], this.u16(1));
  }
  async close() { this.alive = false; await this.host.closePtp(this.sid).catch(() => {}); }
}

/* ---------------------------------------------------- Canon (CCAPI, Wi-Fi) */
class CanonCamera {
  constructor(host, sid, onChange, onMedia) { this.host = host; this.sid = sid; this.onChange = onChange || (() => {}); this.onMedia = onMedia || (() => {}); this.kind = 'canon'; this.params = {}; this.recording = false; this.battery = null; this.alive = false; }
  async req(method, path, body, raw) {
    const r = await this.host.http(this.base + path, method, body ? JSON.stringify(body) : '', 15000);
    if (r.status >= 400) { const e = new Error('Canon ' + r.status); e.code = r.status === 503 ? 40400 : 1; throw e; }
    return raw ? r.data : r.data.length ? JSON.parse(new TextDecoder().decode(r.data)) : {};
  }
  async connect({ url, quality = 'mid', onFrame }) {
    this.base = url.replace(/\/ccapi\/?$/, ''); this.v = '/ccapi/ver100';
    const root = await this.req('GET', '/ccapi'); this.paths = new Set(Object.values(root).flat().map(x => x.path)); this.alive = true;
    await this.settings(); await this.setQuality(quality); this.loop(onFrame); this.events(); return this;
  }
  async settings() {
    const s = await this.req('GET', this.v + '/shooting/settings');
    for (const [k, c] of [['shutter', 'tv'], ['iris', 'av'], ['iso', 'iso'], ['ev', 'exposure'], ['wb', 'wb']]) if (s[c] && s[c].value !== undefined) this.params[k] = { value: this.text(k, s[c].value), choices: (s[c].ability || []).map(x => this.text(k, x)), raws: s[c].ability || [] };
    this.onChange(this);
  }
  text(k, v) { return k === 'iris' ? String(v).replace(/^f\/?/, '') : k === 'iso' ? String(v).toUpperCase() : k === 'ev' ? String(v).replace(/^-/, '−') : String(v); }
  async setQuality(q) { await this.req('POST', this.v + '/shooting/liveview', { liveviewsize: q === 'fast' ? 'small' : 'medium', cameradisplay: 'on' }); }
  async loop(onFrame) {
    let bad = 0; while (this.alive) try { const j = await this.req('GET', this.v + '/shooting/liveview/flip', null, true); if (!this.alive) return; bad = 0; if (j[0] === 0xff) onFrame(j); }
      catch (e) { if (++bad > 60) { this.alive = false; this.lost = true; this.onChange(this); } await sleep(60); }
  }
  async events() {
    while (this.alive) { try {
      const e = await this.req('GET', this.v + '/event/polling');
      if (e.recbutton) this.recording = e.recbutton.status === 'start'; if (e.battery && /^\d+$/.test(e.battery.level)) this.battery = +e.battery.level;
      for (const u of e.addedcontents || []) this.onMedia({ url: /^http/.test(u) ? u : this.base + u, name: nameFrom(u, 'photo.jpg') });
      if (e.tv || e.av || e.iso || e.exposure || e.wb) await this.settings(); else this.onChange(this);
    } catch (e) { /* next round */ } await sleep(500); }
  }
  can(p) { return !!(this.params[p] && this.params[p].choices.length); }
  async set(p, v) { const P = this.params[p]; await this.req('PUT', `${this.v}/shooting/settings/${{ shutter: 'tv', iris: 'av', iso: 'iso', ev: 'exposure', wb: 'wb' }[p]}`, { value: P.raws[P.choices.indexOf(v)] }); P.value = v; this.onChange(this); }
  async step(p, d) { const P = this.params[p], n = P.choices[P.choices.indexOf(P.value) + d]; if (n !== undefined) await this.set(p, n); }
  get canRecord() { return this.paths.has(this.v + '/shooting/control/recbutton'); } get sendsVideo() { return true; } get canPhoto() { return true; }
  async record() { await this.req('POST', this.v + '/shooting/control/recbutton', { action: this.recording ? 'stop' : 'start' }); this.recording = !this.recording; this.onChange(this); }
  async photo() { await this.req('POST', this.v + '/shooting/control/shutterbutton', { af: true }); }
  async close() { this.alive = false; await this.req('POST', this.v + '/shooting/liveview', { liveviewsize: 'off', cameradisplay: 'on' }).catch(() => {}); }
}

/* ------------------------------------------- the camera's card, over USB (MTP) --
   Standard PTP: works when the camera's USB Connection is MTP. */
class CardReader {
  constructor(host, sid) { this.host = host; this.sid = sid; }
  async must(code, params) { const r = await this.host.ptp(this.sid, code, params); if (r.rc !== OK) { const e = new Error('mtp'); e.rc = r.rc; throw e; } return r.data; }
  static u32s(d) { const v = new DataView(d.buffer, d.byteOffset, d.byteLength), n = d.length >= 4 ? v.getUint32(0, true) : 0; return Array.from({ length: Math.min(n, (d.length - 4) >> 2) }, (_, i) => v.getUint32(4 + i * 4, true)); }
  static info(d) {
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength); let o = 52; const str = () => { const n = d[o] || 0; let s = ''; for (let i = 0; i < n; i++) { const c = v.getUint16(o + 1 + i * 2, true); if (c) s += String.fromCharCode(c); } o += 1 + n * 2; return s; };
    const name = str(), date = str(), m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/.exec(date); return { format: v.getUint16(4, true), size: v.getUint32(8, true), name, time: m ? +new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : 0 };
  }
  async list(progress) {
    const out = [];
    for (const st of CardReader.u32s(await this.must(0x1004, []))) {
      const ids = CardReader.u32s(await this.must(0x1007, [st, 0, 0])); let n = 0;
      for (const h of ids) { const i = CardReader.info(await this.must(0x1008, [h])); if (progress) progress(++n, ids.length); if (i.format !== 0x3001 && /\.(jpe?g|arw|hif|mp4|mts|m2ts|mov)$/i.test(i.name)) out.push({ handle: h, ...i }); }
    }
    return out.sort((a, b) => b.time - a.time);
  }
  // `save(code, params, at, end)` stores one 4 MB part, so long clips never fill the memory.
  static async copy(f, save) {
    const step = 4 << 20;
    for (let at = 0; at < f.size; at += step) {
      const n = Math.min(step, f.size - at);
      try { await save(0x101b, [f.handle, at, n], at, at + n >= f.size); } catch (e) { if (at) throw e; await save(0x1009, [f.handle], 0, true); return; } // some bodies only send whole files
    }
  }
}

/* ----------------------------------------------------------- steady picture --
   Follows how the whole picture moves from frame to frame, separates the smooth
   move from the shake, and says how far to shift the picture to hide the shake. */
class Steady {
  constructor() { this.W = 160; this.H = 90; this.reset(); }
  reset() { this.prev = null; this.small = null; this.px = this.py = this.sx = this.sy = 0; this.v = [0, 0]; this.shift = [0, 0]; }
  // rgba: 160x90 picture. Returns motion of the content since the last one, in fractions of the picture.
  measure(rgba) {
    const { W, H } = this, g = new Uint8Array(W * H); for (let i = 0; i < g.length; i++) g[i] = (rgba[i * 4] * 54 + rgba[i * 4 + 1] * 183 + rgba[i * 4 + 2] * 19) >> 8;
    const w = W >> 2, h = 22, s = new Uint8Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let t = 0; for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) t += g[(y * 4 + j) * W + x * 4 + i]; s[y * w + x] = t >> 4; }
    const p = this.prev, q = this.small; this.prev = g; this.small = s; if (!p) return [0, 0, 1];
    const sad = (a, b, W, H, dx, dy, m, st) => { let t = 0, n = 0; for (let y = m; y < H - m; y += st) for (let x = m; x < W - m; x += st) { t += Math.abs(a[y * W + x] - b[(y - dy) * W + x - dx]); n++; } return t / n; };
    let best = [0, 0, 1e9]; for (let dy = -4; dy <= 4; dy++) for (let dx = -5; dx <= 5; dx++) { const e = sad(s, q, w, h, dx, dy, 5, 1) + (Math.abs(dx) + Math.abs(dy)) * .02; if (e < best[2]) best = [dx, dy, e]; }
    const cx = best[0] * 4, cy = best[1] * 4, at = new Map(), E = (dx, dy) => { const k = dx * 100 + dy; if (!at.has(k)) at.set(k, sad(g, p, W, H, dx, dy, 26, 2)); return at.get(k); };
    let fx = cx, fy = cy, fe = 1e9; for (let dy = cy - 3; dy <= cy + 3; dy++) for (let dx = cx - 3; dx <= cx + 3; dx++) { const e = E(dx, dy); if (e < fe) { fe = e; fx = dx; fy = dy; } }
    const sub = (a, b, c) => { const d = a - 2 * b + c; return d > 1e-6 ? Math.max(-.5, Math.min(.5, (a - c) / (2 * d))) : 0; }, lim = v => Math.max(-25, Math.min(25, v));
    const mx = fx + sub(E(lim(fx - 1), fy), fe, E(lim(fx + 1), fy)), my = fy + sub(E(fx, lim(fy - 1)), fe, E(fx, lim(fy + 1)));
    return fe > 34 ? [0, 0, 0] : [mx / W, my / H, 1]; // a cut or a flash: do not trust it
  }
  next(rgba, margin, smooth = .92) {
    const [dx, dy, ok] = this.measure(rgba); this.v = [dx, dy]; if (!ok) { this.px = this.sx = this.py = this.sy = 0; }
    this.px += dx; this.py += dy; this.sx = this.sx * smooth + this.px * (1 - smooth); this.sy = this.sy * smooth + this.py * (1 - smooth);
    const hold = (p, s) => { const d = p - s; return Math.abs(d) > margin ? p - Math.sign(d) * margin : s; }; this.sx = hold(this.px, this.sx); this.sy = hold(this.py, this.sy);
    return this.shift = [this.px - this.sx, this.py - this.sy];
  }
}

/* --------------------------------------------------------------- colour -- */
function evText(n) { const r = Math.round(n * 10) / 10; return r === 0 ? '0.0' : (r > 0 ? '+' : '−') + Math.abs(r).toFixed(1); }

// Reads a .cube file and resamples it to 33 points a side.
function parseCube(text) {
  let n = 0, n1 = 0, min = [0, 0, 0], max = [1, 1, 1]; const d = [];
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim(); if (!l || l[0] === '#') continue;
    const w = l.split(/\s+/);
    if (w[0] === 'LUT_3D_SIZE') n = +w[1];
    else if (w[0] === 'LUT_1D_SIZE') n1 = +w[1];
    else if (w[0] === 'DOMAIN_MIN') min = w.slice(1, 4).map(Number);
    else if (w[0] === 'DOMAIN_MAX') max = w.slice(1, 4).map(Number);
    else if (w[0] === 'LUT_3D_INPUT_RANGE' || w[0] === 'LUT_1D_INPUT_RANGE') { min = [+w[1], +w[1], +w[1]]; max = [+w[2], +w[2], +w[2]]; }
    else if (/^[-+.\d]/.test(w[0]) && w.length >= 3) d.push(+w[0], +w[1], +w[2]);
  }
  if (!n && n1) throw new Error('That is a 1D LUT. Export a 3D .cube from Resolve instead.');
  if (n1) throw new Error('That LUT has an extra 1D shaper. Export a plain 3D .cube from Resolve instead.');
  if (n < 2 || n > 129 || d.length !== n * n * n * 3 || d.some(x => !isFinite(x))) throw new Error('That .cube file looks incomplete.');
  const N = 33, out = new Float32Array(N * N * N * 3), at = (r, g, b, c) => d[(b * n * n + g * n + r) * 3 + c];
  const ax = c => Array.from({ length: N }, (_, i) => { const t = Math.min(1, Math.max(0, (i / (N - 1) - min[c]) / (max[c] - min[c]))) * (n - 1), k = Math.min(n - 2, Math.floor(t)); return [k, t - k]; });
  const X = ax(0), Y = ax(1), Z = ax(2); let o = 0;
  for (const [b, fb] of Z) for (const [g, fg] of Y) for (const [r, fr] of X) for (let c = 0; c < 3; c++) {
    const m = (p, q, f) => p + (q - p) * f;
    out[o++] = m(m(m(at(r, g, b, c), at(r + 1, g, b, c), fr), m(at(r, g + 1, b, c), at(r + 1, g + 1, b, c), fr), fg),
      m(m(at(r, g, b + 1, c), at(r + 1, g, b + 1, c), fr), m(at(r, g + 1, b + 1, c), at(r + 1, g + 1, b + 1, c), fr), fg), fb);
  }
  return out;
}
function packLut(f) { // float -> compact text for saving
  const u = new Uint8Array(f.length * 2);
  f.forEach((x, i) => { const v = Math.round(Math.min(1, Math.max(0, x)) * 65535); u[i * 2] = v & 255; u[i * 2 + 1] = v >> 8; });
  let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(s);
}
function unpackLut(s) { const b = atob(s), f = new Float32Array(b.length / 2); for (let i = 0; i < f.length; i++) f[i] = (b.charCodeAt(i * 2) | b.charCodeAt(i * 2 + 1) << 8) / 65535; return f; }

const slog2 = {
  toLinear: y => (y < 0.030001222851889303 ? (y - 0.030001222851889303) / 3.53881278538813 : 219 * (Math.pow(10, (y - 0.616596 - 0.03) / 0.432699) - 0.037584) / 155) * 0.9,
};

root.Core = { WifiCamera, PtpCamera, CanonCamera, CardReader, Steady, parseProps, parseContents, objectName, jpegFromLive, usbText, parseCube, packLut, unpackLut, slog2, evText, sleep, ENDPOINTS };
if (typeof module !== 'undefined') module.exports = root.Core;
})(typeof window !== 'undefined' ? window : globalThis);
