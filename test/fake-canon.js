// Stand-in for a Canon with Camera Control API.
const http = require('http'), fs = require('fs'), jpgs = fs.readdirSync(__dirname + '/frames').sort().map(f => fs.readFileSync(__dirname + '/frames/' + f));
const st = { tv: '1/50', av: 'f2.8', iso: '800', rec: 'stop', add: [] }; let n = 0;
http.createServer(async (q, r) => {
  let s = ''; for await (const c of q) s += c; const b = s ? JSON.parse(s) : {}, V = '/ccapi/ver100', u = q.url, J = x => r.end(JSON.stringify(x));
  if (u === '/ccapi') return J({ ver100: ['/shooting/control/recbutton', '/shooting/settings', '/event/polling'].map(p => ({ path: V + p, get: true })) }); if (u === V + '/deviceinformation') return J({ productname: 'Canon EOS R6' });
  if (u === V + '/shooting/settings') return J({ tv: { value: st.tv, ability: ['1/25', '1/50', '1/100'] }, av: { value: st.av, ability: ['f2.8', 'f4.0'] }, iso: { value: st.iso, ability: ['auto', '800', '1600'] }, exposure: { value: '+0.0', ability: ['-0.3', '+0.0', '+0.3'] } });
  if (q.method === 'PUT') { st[u.split('/').pop()] = b.value; return J(b); }
  if (u.endsWith('/liveview/flip')) return setTimeout(() => r.end(jpgs[n++ % jpgs.length]), 33);
  if (u.endsWith('/shutterbutton')) { st.add.push('/ccapi/ver100/contents/sd/100CANON/IMG_0007.JPG'); return J({}); } if (u.endsWith('/recbutton')) { st.rec = b.action; if (b.action === 'stop') st.add.push('/ccapi/ver100/contents/sd/100CANON/MVI_0008.MP4'); return J({}); }
  if (u.endsWith('/polling')) return J(st.add.length ? { addedcontents: st.add.splice(0) } : {}); if (u.includes('/contents/')) return r.end(jpgs[2]); J({});
}).listen(+process.argv[2] || 8081);
