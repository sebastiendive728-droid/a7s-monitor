// Sound from the camera: listening, cleaning with two small neural networks that run
// on this device (RNNoise and GTCRN), and turning clips into other formats.
window.CamAudio = (() => {
'use strict';
const HERE = new URL('lib/', document.baseURI).href, RATE = 48000; let bins;
const load = () => bins = bins || (async () => {
  const simd = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])), get = async f => { const r = await fetch(HERE + f); if (!r.ok) throw new Error('Could not load the audio tools.'); return r.arrayBuffer(); };
  return { wind: await get(simd ? 'rnnoise_simd.wasm' : 'rnnoise.wasm'), voice: await get('gtcrn.wasm') };
})().catch(e => { bins = null; throw e; });
// Builds input -> cleaners -> output. Wind: cut the rumble first, then let RNNoise take the hiss and gusts.
async function chain(ctx, from, { wind, voice }) {
  let at = from; const made = []; const add = n => { at.connect(n); at = n; made.push(n); return n; };
  if (wind || voice) {
    if (!ctx.audioWorklet) throw new Error('This browser can’t clean sound here.');
    const b = await load(); if (!ctx.a7s) { await ctx.audioWorklet.addModule(HERE + 'rnnoise-worklet.js'); await ctx.audioWorklet.addModule(HERE + 'gtcrn-worklet.js'); ctx.a7s = true; }
    const node = (id, wasm) => new AudioWorkletNode(ctx, '@sapphi-red/web-noise-suppressor/' + id, { outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit', processorOptions: { maxChannels: 2, wasmBinary: wasm.slice(0) } });
    if (wind) { for (const f of [110, 90]) add(new BiquadFilterNode(ctx, { type: 'highpass', frequency: f, Q: .7 })); add(node('rnnoise', b.wind)); }
    if (voice) add(node('gtcrn', b.voice));
  }
  return { out: at, stop() { from.disconnect(); for (const n of made) { n.disconnect(); if (n.port) n.port.postMessage('destroy'); } } };
}

class Live {
  constructor() { this.ctx = null; this.level = 0; this.on = false; }
  get track() { return this.dest && this.dest.stream.getAudioTracks()[0]; }
  async open(deviceId, opt) {
    this.close(); this.stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 }, sampleRate: { ideal: RATE } } });
    const c = this.ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' }); await c.resume().catch(() => {});
    this.src = c.createMediaStreamSource(this.stream); this.mix = c.createGain(); this.ears = c.createGain(); this.meter = new AnalyserNode(c, { fftSize: 1024 }); this.dest = c.createMediaStreamDestination();
    this.mix.connect(this.meter); this.mix.connect(this.dest); this.mix.connect(this.ears); this.ears.connect(c.destination); this.on = true; await this.set(opt);
  }
  async set({ wind, voice, listen, volume, sink }) {
    if (!this.ctx) return; this.ears.gain.value = listen ? volume / 100 : 0; if (this.ctx.setSinkId) await this.ctx.setSinkId(sink || '').catch(() => {});
    const want = !!wind + 2 * !!voice; if (want === this.was && this.run) return; const mine = this.turn = (this.turn || 0) + 1; if (this.run) this.run.stop(); this.run = null;
    try { const r = await chain(this.ctx, this.src, { wind, voice }); if (mine !== this.turn) { r.stop(); return; } this.run = r; this.was = want; r.out.connect(this.mix); }
    catch (e) { if (mine !== this.turn) return; this.was = 0; this.run = await chain(this.ctx, this.src, {}); this.run.out.connect(this.mix); throw e; }
  }
  read() { if (!this.on) return 0; const d = this.buf = this.buf || new Float32Array(1024); this.meter.getFloatTimeDomainData(d); let p = 0; for (const x of d) p = Math.max(p, Math.abs(x)); return this.level = Math.max(p, this.level * .85); }
  // Hands over small pieces of sound, for a phone that is listening.
  tap(fn) { const n = this.ctx.createScriptProcessor(2048, 1, 1), quiet = new GainNode(this.ctx, { gain: 0 }); this.mix.connect(n); n.connect(quiet); quiet.connect(this.ctx.destination); n.onaudioprocess = e => { const f = e.inputBuffer.getChannelData(0), o = new Int16Array(f.length); for (let i = 0; i < f.length; i++) o[i] = Math.max(-1, Math.min(1, f[i])) * 32767; fn(o); }; this.untap = () => { n.disconnect(); quiet.disconnect(); this.untap = null; }; }
  close() { if (this.untap) this.untap(); if (this.run) this.run.stop(); this.run = null; this.was = -1; if (this.stream) this.stream.getTracks().forEach(t => t.stop()); if (this.ctx) this.ctx.close().catch(() => {}); this.ctx = this.stream = this.dest = null; this.on = false; this.level = 0; }
}

// Plays sound sent from the Mac, a fraction of a second behind.
class Player {
  constructor() { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); this.at = 0; this.ctx.resume(); }
  push(pcm) { const c = this.ctx, b = c.createBuffer(1, pcm.length, RATE), f = b.getChannelData(0); for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768; const n = c.createBufferSource(); n.buffer = b; n.connect(c.destination); if (this.at < c.currentTime + .02 || this.at > c.currentTime + 1) this.at = c.currentTime + .15; n.start(this.at); this.at += b.duration; }
  close() { this.ctx.close(); }
}

/* ---- clips: change the format, clean the sound */
let ff;
async function engine(say) {
  if (!ff) ff = (async () => {
    say('Loading the converter'); if (!window.FFmpegWASM) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = HERE + 'ffmpeg.js'; s.onload = res; s.onerror = () => rej(new Error('Could not load the converter.')); document.head.append(s); });
    const f = new FFmpegWASM.FFmpeg(); f.on('log', e => { f.tail = (f.tail || []).concat(e.message).slice(-40); }); await f.load({ coreURL: HERE + 'ffmpeg-core.js', wasmURL: HERE + 'ffmpeg-core.wasm' }); return f;
  })().catch(e => { ff = null; throw e; });
  return ff;
}
const wavOf = (chs, rate) => { const n = chs[0].length, b = new ArrayBuffer(44 + n * 4), v = new DataView(b), t = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0))); t(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); t(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); t(36, 'data'); v.setUint32(40, n * 4, true); const o = new Int16Array(b, 44); for (let i = 0; i < n; i++) for (let c = 0; c < 2; c++) o[i * 2 + c] = Math.max(-1, Math.min(1, (chs[c] || chs[0])[i])) * 32767; return new Uint8Array(b); };
async function clean(wav, opt) {
  const probe = new OfflineAudioContext(2, 1, RATE), a = await probe.decodeAudioData(wav), late = (opt.wind ? 480 : 0) + (opt.voice ? 768 : 0); // the networks answer a few milliseconds late
  const c = new OfflineAudioContext(2, a.length + late, RATE), s = c.createBufferSource(); s.buffer = a; const r = await chain(c, s, opt); r.out.connect(c.destination); await new Promise(r => setTimeout(r, 400)); s.start(); const o = await c.startRendering();
  return wavOf([0, 1].map(i => o.getChannelData(i).subarray(late)), RATE);
}
const KINDS = { mp4: { ext: 'mp4', type: 'video/mp4' }, mov: { ext: 'mov', type: 'video/quicktime' }, mts: { ext: 'MTS', type: 'video/mp2t' } };
async function convert(blob, name, to, opt = {}, say = () => {}) {
  if (blob.size > 1.9e9) throw new Error('This clip is too large to convert here (over 1.9 GB). Keep it as it is, or record shorter clips.');
  const f = await engine(say), run = async (args, on) => { f.tail = []; const cb = on && (e => on(Math.max(0, Math.min(1, e.progress)))); if (cb) f.on('progress', cb); try { const rc = await f.exec(args); if (rc) throw new Error('This clip could not be converted.'); } finally { if (cb) f.off('progress', cb); } };
  const ext = (/\.(\w+)$/.exec(name) || [0, 'mp4'])[1].toLowerCase(), file = new File([blob], 'in.' + ext), k = KINDS[to], out = 'out.' + k.ext;
  await f.createDir('/m').catch(() => {}); await f.mount('WORKERFS', { files: [file] }, '/m'); const src = '/m/in.' + ext;
  try {
    f.tail = []; await f.exec(['-hide_banner', '-i', src]); const seen = f.tail.join('\n'), codec = (/Video: (\w+)/.exec(seen) || [])[1], sound = /Audio: /.test(seen); if (!codec) throw new Error('This file has no picture that can be read.');
    const args = ['-hide_banner', '-fflags', '+genpts', '-i', src]; let a = ['-map', '0:a:0?'];
    if (sound && (opt.wind || opt.voice)) {
      say('Cleaning the sound'); await run(['-i', src, '-map', '0:a:0', '-ac', '2', '-ar', String(RATE), '-c:a', 'pcm_s16le', '-y', 'a.wav']); const w = await f.readFile('a.wav'); await f.writeFile('b.wav', await clean(w.buffer.slice(w.byteOffset, w.byteOffset + w.byteLength), opt)); await f.deleteFile('a.wav'); args.push('-i', 'b.wav'); a = ['-map', '1:a:0'];
    }
    const keep = codec === 'h264' || codec === 'hevc' && to !== 'mts'; say(keep ? 'Converting' : 'Converting. This picture has to be re-encoded, which is slow');
    args.push('-map', '0:v:0', ...a, ...(keep ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p']), ...(codec === 'hevc' && keep ? ['-tag:v', 'hvc1'] : []));
    if (to === 'mp4') args.push('-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart'); else if (to === 'mov') args.push('-c:a', 'pcm_s16le'); else args.push('-c:a', 'ac3', '-b:a', '256k', '-ar', '48000', '-f', 'mpegts', '-mpegts_m2ts_mode', '1');
    await run([...args, '-y', out], p => say(`${keep ? 'Converting' : 'Re-encoding'} ${Math.round(p * 100)}%`)); const d = await f.readFile(out); return { blob: new Blob([d], { type: k.type }), name: name.replace(/\.\w+$/, '') + (opt.wind || opt.voice ? ' clean' : '') + '.' + k.ext };
  } finally { await f.unmount('/m').catch(() => {}); for (const x of ['b.wav', out]) await f.deleteFile(x).catch(() => {}); }
}
return { Live, Player, convert, clean, wavOf };
})();
