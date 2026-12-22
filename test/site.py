import subprocess, time, os, tempfile, pathlib, sys
from playwright.sync_api import sync_playwright
T=pathlib.Path(tempfile.mkdtemp()); (T/'a7s-monitor').symlink_to(pathlib.Path('../docs').resolve())
srv=subprocess.Popen(['python3','-m','http.server','8899','--bind','127.0.0.1','-d',str(T)],stderr=subprocess.DEVNULL); time.sleep(.8)
U=sys.argv[1] if len(sys.argv)>1 else 'http://localhost:8899/a7s-monitor/'; fails=0
def ok(c,m):
  global fails; fails+=not c; print(('ok   ' if c else 'FAIL ')+m)
FAKE='''(()=>{ // an A7S-type body (old protocol) behind navigator.usb
const le=(v,k)=>Array.from({length:k},(_,i)=>Math.floor(v/2**(8*i))&255), SH=[30,50,60,100]; let i=1,phase=0,rec=0,shot=0,box=null,q=[],jpg; window.__usb={log:[]};
const c=document.createElement('canvas');c.width=640;c.height=360;const g=c.getContext('2d');let n=0;const pic=()=>{g.fillStyle='#456';g.fillRect(0,0,640,360);g.fillStyle='#fff';g.fillRect(n++*9%600,150,40,40);return Uint8Array.from(atob(c.toDataURL('image/jpeg').split(',')[1]),x=>x.charCodeAt(0))};
const prop=(c,t,s,v,en)=>[...le(c,2),...le(t,2),0,1,...le(0,s),...le(v,s),...(en?[2,...le(en.length,2),...en.flatMap(e=>le(e,s))]:[0])];
function run(c,p,d){ if(![0x1009,0x1008,0x9209].includes(c))__usb.log.push([c,...p,...(d||[])]); switch(c){case 0x1002:return[0x2001];case 0x9201:phase=p[0];return[0x2001,le(0,8)];case 0x9202:return[0x2001,[0xc8,0,1,0,0,0,0x0d,0xd2,0,0,0,0]];
case 0x9209:return[0x2001,[...le(5,8),...prop(0x5007,4,2,280),...prop(0xd20d,6,4,65536+SH[i]),...prop(0xd21e,6,4,1600),...prop(0xd21d,2,1,rec),...prop(0xd215,4,2,shot?0x8001:0)]];
case 0x9207:if(p[0]===0xd20d)i+=d[0]===1?1:-1;if(p[0]===0xd2c8&&d[0]===2)rec^=1;if(p[0]===0xd2c2&&d[0]===2)shot=1;return[0x2001];
case 0x1008:{const s='DSC00001.JPG';return[0x2001,p[0]===0xffffc001?[...new Array(52).fill(0),s.length+1,...[...s+'\\0'].flatMap(x=>le(x.charCodeAt(0),2))]:[1]]}
case 0x1009:if(p[0]===0xffffc001)shot=0;const j=pic();return[0x2001,p[0]===0xffffc001?j:[...le(136,4),...le(j.length,4),...new Array(128).fill(0),...j]]}return[0x2005]}
const pack=(k,code,tid,b)=>Uint8Array.from([...le(12+b.length,4),...le(k,2),...le(code,2),...le(tid,4),...b]);
const go=(d)=>{const[rc,out]=run(box.c,box.p,d);if(out){const a=pack(2,box.c,box.t,out);for(let o=0;o<a.length;o+=16384)q.push(a.slice(o,o+16384));if(a.length%512===0)q.push(new Uint8Array(0))}q.push(pack(3,rc,box.t,[]))};let need=false;
const dev={vendorId:0x054c,productName:'ILCE-7S',configuration:{interfaces:[{interfaceNumber:0,alternates:[{interfaceClass:6,endpoints:[{type:'bulk',direction:'in',endpointNumber:1,packetSize:512},{type:'bulk',direction:'out',endpointNumber:2,packetSize:512},{type:'interrupt',direction:'in',endpointNumber:3,packetSize:8}]}]}]},
async open(){},async close(){},async claimInterface(){},async clearHalt(){},
async transferOut(e,b){const v=new DataView(b.buffer,b.byteOffset),k=v.getUint16(4,true);if(k===1){const p=[];for(let o=12;o<b.length;o+=4)p.push(v.getUint32(o,true));box={c:v.getUint16(6,true),t:v.getUint32(8,true),p};need=[0x9205,0x9207].includes(box.c);if(!need)go()}else go([...b.slice(12)]);return{status:'ok'}},
async transferIn(e,n){await new Promise(r=>setTimeout(r,1));const a=q.shift();return{status:'ok',data:new DataView(a.buffer,a.byteOffset,a.length)}}};
let given=!!sessionStorage.g;const usb={async requestDevice(o){if(!navigator.userActivation.isActive)throw new Error('gesture');given=true;sessionStorage.g=1;return dev},async getDevices(){return given?[dev]:[]},addEventListener(){}};Object.defineProperty(navigator,'usb',{value:usb});})()'''
try:
  with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'])
    errs=[]
    def page(w,h,init=None,**k):
      c=b.new_context(viewport={'width':w,'height':h},**k); 
      if init: c.add_init_script(init)
      g=c.new_page(); g.on('pageerror',lambda e:errs.append(str(e))); g.on('console',lambda m:errs.append(m.text) if m.type=='error' else None); g.goto(U); return g
    def wait(g,e,t=15000):
      try: g.wait_for_function(e,timeout=t); return True
      except Exception: return False
    m=page(1280,760,FAKE); m.wait_for_selector('.pick'); m.screenshot(path='shots/site-start.png'); m.click('text=USB cable, full control'); m.click('.go'); ok(wait(m,"__test.active&&__test.active.fps>4"),'USB picture in the browser '+str(m.evaluate("[document.querySelector('.err')?.textContent,__test.active&&__test.active.fps]")))
    m.click('.ex:has-text("Shutter")'); m.click('#opts [aria-label="Shutter up"]'); ok(wait(m,"document.querySelector('#expo').innerText.includes('1/60')"),'shutter changes from the page'); m.keyboard.press('Escape')
    m.click('#shot'); ok(wait(m,"document.querySelector('#arrived').textContent.includes('DSC00001')"),'photo lands in the library'); m.click('#rec'); m.wait_for_timeout(3000); ok(m.evaluate("__test.active.cam.recording"),'camera records'); m.click('#rec'); ok(wait(m,"document.querySelector('#arrived').textContent.includes('Preview')"),'preview copy kept')
    with m.context.expect_page() as o:
      m.click('#share'); m.click('text=Open clean window')
    o=o.value; ok(wait(o,"window.__test&&__test.cams.length==1 && __test.active.fps>1"),'clean window shows the camera'); ok(o.evaluate("!document.querySelector('#top').offsetParent"),'and nothing else'); o.close(); m.keyboard.press('Escape')
    m.click('#lib'); m.wait_for_timeout(600); ok(m.evaluate("document.querySelectorAll('.media').length")==2,'library has both'); m.screenshot(path='shots/site-lib.png'); m.click('.media:has-text("DSC00001")'); m.wait_for_timeout(300); ok(m.evaluate("document.querySelector('#viewer img').naturalWidth")==640,'photo opens')
    with m.expect_download() as d: m.click('#viewer a')
    ok(d.value.suggested_filename=='DSC00001.JPG','photo downloads'); m.reload(); m.wait_for_selector('.pick'); m.click('.pick:has-text("Library")'); m.wait_for_timeout(600); ok(m.evaluate("document.querySelectorAll('.media').length")==2,'library survives a reload'); m.click('.media:has-text("Preview")'); ok(wait(m,"document.querySelector('#viewer video').videoWidth>0"),'preview plays'); m.click('#viewer >> text=Delete'); m.click('#viewer >> text=Delete for good?'); m.wait_for_timeout(500); ok(m.evaluate("document.querySelectorAll('.media').length")==1,'delete works'); m.click('#libdone')
    ok(m.inner_text('#found').count('ILCE-7S')==1,'remembers the camera for one-click connect'); m.click('text=Camera on Wi-Fi?'); m.wait_for_timeout(200); m.screenshot(path='shots/site-app.png'); m.click('text=Back')
    if len(sys.argv)<2: m.wait_for_timeout(1500); srv.kill(); m.reload(); ok(wait(m,"document.querySelectorAll('.pick').length>3"),'opens without internet'); srv=subprocess.Popen(['python3','-m','http.server','8899','--bind','127.0.0.1','-d',str(T)],stderr=subprocess.DEVNULL); time.sleep(.8)
    errs[:]=[e for e in errs if 'ERR_' not in e]; m.context.close()
    f=page(390,844,"Object.defineProperty(navigator,'usb',{value:undefined})",device_scale_factor=2,is_mobile=True,has_touch=True); f.wait_for_selector('.pick'); f.screenshot(path='shots/site-phone.png'); ok('USB' not in f.inner_text('#choices'),'phone is not offered USB'); f.click('.pick >> nth=0'); f.wait_for_timeout(800); f.click('.go'); ok(wait(f,"__test.active&&__test.active.fps>2"),'phone camera works as a source'); f.click('#t-zebra'); f.wait_for_timeout(400); f.screenshot(path='shots/site-phone2.png'); f.context.close()
    ok(not errs,'no page errors '+str(errs[:5]))
finally: srv.kill()
print('FAILED' if fails else 'ALL PASS',fails)
