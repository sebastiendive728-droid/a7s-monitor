// A stand-in for an A7S running Smart Remote. `node fake-a7s.js [embedded]`
const port = +process.argv[3] || 8080;
const http = require('http'), fs = require('fs'), embedded = process.argv[2] === 'embedded';
const jpgs = fs.readdirSync(__dirname + '/frames').sort().map(f => fs.readFileSync(__dirname + '/frames/' + f));
const st = { rec: false, sh: '1/50', f: '2.8', iso: '1600', ev: 0, shootMode: 'movie', wb: 'Auto WB', shots: [], started: false };
const SH = ['1/25', '1/30', '1/50', '1/60', '1/100', '1/125'], F = ['1.8', '2.8', '4.0', '5.6'], ISO = ['AUTO', '800', '1600', '3200', '6400'];
const base = ['getVersions', 'getMethodTypes', 'getApplicationInfo', 'getAvailableApiList', 'getEvent'];
const names = () => !st.started ? [...base, 'startRecMode'] : [...base, 'stopRecMode', 'startLiveview', 'stopLiveview', 'startLiveviewWithSize', 'actTakePicture', st.rec ? 'stopMovieRec' : 'startMovieRec', 'setExposureCompensation', ...(embedded ? [] : ['setShutterSpeed', 'setFNumber', 'setIsoSpeedRate', 'setWhiteBalance', 'getAvailableWhiteBalance']), 'setShootMode', 'setPostviewImageSize', 'getAvailableStillSize', 'setStillSize'];
let waiting = []; const wake = () => { waiting.splice(0).forEach(f => f()); };
const ev = () => [{ type: 'availableApiList', names: names() }, { type: 'cameraStatus', cameraStatus: st.rec ? 'MovieRecording' : 'IDLE' }, null, { type: 'liveviewStatus', liveviewStatus: true }, null, st.shots.length ? [{ type: 'takePicture', takePictureUrl: [st.shots[st.shots.length - 1]] }] : [], null, null, null, null,
  [{ type: 'storageInformation', recordTarget: true, recordableTime: 84, numberOfRecordableImages: -1, storageDescription: 'Memory Card' }], null, null, null, null, null, null, null, { type: 'exposureMode', currentExposureMode: 'Manual', exposureModeCandidates: [] }, null, null, { type: 'shootMode', currentShootMode: st.shootMode, shootModeCandidates: ['still', 'movie'] }, null, null, null,
  { type: 'exposureCompensation', currentExposureCompensation: st.ev, maxExposureCompensation: 6, minExposureCompensation: -6, stepIndexOfExposureCompensation: 1 }, null, { type: 'fNumber', currentFNumber: st.f, fNumberCandidates: F }, null, { type: 'isoSpeedRate', currentIsoSpeedRate: st.iso, isoSpeedRateCandidates: ISO }, null, null, { type: 'shutterSpeed', currentShutterSpeed: st.sh, shutterSpeedCandidates: SH }, { type: 'whiteBalance', checkAvailability: true, currentWhiteBalanceMode: st.wb, currentColorTemperature: -1 }, null];
const log = [];
http.createServer(async (q, r) => {
  if (q.url === '/log') return r.end(JSON.stringify(log));
  if (q.url.startsWith('/turn?')) { st.sh = decodeURIComponent(q.url.slice(6)); wake(); return r.end(); } // dial turned on the camera
  if (q.url === '/shutter') { st.shots.push('http://127.0.0.1:' + port + '/postview/DSC0' + (9000 + st.shots.length) + '.JPG?x=1'); wake(); return r.end(); } // shutter pressed on the camera
  if (q.url.startsWith('/postview')) return r.end(jpgs[0]);
  if (q.url.startsWith('/liveview')) {
    r.writeHead(200, { 'Content-Type': 'application/octet-stream' }); let n = 0;
    const t = setInterval(() => {
      const j = jpgs[n % jpgs.length], pad = (4 - j.length % 4) % 4, h = Buffer.alloc(136); h[0] = 0xff; h[1] = 1; h.writeUInt16BE(n++ & 65535, 2); h.writeUInt32BE(Date.now() % 1e9, 4); h.set([0x24, 0x35, 0x68, 0x79], 8); h.writeUIntBE(j.length, 12, 3); h[15] = pad;
      const b = Buffer.concat([h, j, Buffer.alloc(pad)]), k = 1 + Math.floor(Math.random() * (b.length - 1)); r.write(b.subarray(0, k)); r.write(b.subarray(k)); // split at awkward places
      if (n % 5 === 0) { const f = Buffer.alloc(136 + 16); f[0] = 0xff; f[1] = 2; f.set([0x24, 0x35, 0x68, 0x79], 8); f.writeUIntBE(16, 12, 3); r.write(f); } // focus frame info packets
    }, 33); q.on('close', () => clearInterval(t)); return;
  }
  let s = ''; for await (const c of q) s += c; if (!s) { r.statusCode = 404; return r.end(); } const m = JSON.parse(s), P = m.params, ok = x => r.end(JSON.stringify({ result: x, id: m.id })), no = (c, t) => r.end(JSON.stringify({ error: [c, t], id: m.id }));
  if (m.method !== 'getEvent') log.push([m.method, P]);
  if (m.method !== 'getEvent' && !names().includes(m.method)) return no(12, 'No Such Method');
  switch (m.method) {
    case 'getAvailableApiList': return ok([names()]);
    case 'startRecMode': st.started = true; return ok([0]);
    case 'startLiveview': case 'startLiveviewWithSize': return ok(['http://127.0.0.1:' + port + '/liveview/liveviewstream?%211234%21http%2dget%3a%2a%3aimage%2fjpeg%3a%2a%21%21%21%21%21']);
    case 'setShootMode': st.shootMode = P[0]; break; case 'setPostviewImageSize': case 'setStillSize': break; case 'getAvailableStillSize': return ok([{ aspect: '16:9', size: '10M' }, [{ aspect: '3:2', size: '12M' }, { aspect: '16:9', size: '10M' }]]);
    case 'actTakePicture': if (st.shootMode !== 'still') return no(1, 'Any'); st.shots.push('http://127.0.0.1:' + port + '/postview/DSC0' + (9000 + st.shots.length) + '.JPG?x=1'); ok([[st.shots[st.shots.length - 1]]]); return wake();
    case 'getEvent': if (!P[0]) return ok(ev()); { const t = setTimeout(() => no(2, 'Timeout'), 5000); waiting.push(() => { clearTimeout(t); ok(ev()); }); } return;
    case 'getAvailableWhiteBalance': return ok([{ whiteBalanceMode: 'Auto WB', colorTemperature: -1 }, [{ whiteBalanceMode: 'Auto WB', colorTemperatureRange: [] }, { whiteBalanceMode: 'Daylight', colorTemperatureRange: [] }, { whiteBalanceMode: 'Color Temperature', colorTemperatureRange: [9900, 2500, 100] }]]);
    case 'setShutterSpeed': if (!SH.includes(P[0])) return no(3, 'Illegal Argument'); st.sh = P[0]; break; case 'setFNumber': st.f = P[0]; break; case 'setIsoSpeedRate': st.iso = P[0]; break;
    case 'setExposureCompensation': st.ev = P[0]; break; case 'setWhiteBalance': st.wb = P[0]; break; case 'startMovieRec': st.rec = true; break; case 'stopMovieRec': st.rec = false; ok(['']); return wake();
  } ok([0]); wake();
}).listen(port);
