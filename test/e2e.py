import subprocess, time, json, sys, urllib.request, os, pathlib, datetime
from playwright.sync_api import sync_playwright
import tempfile
T=pathlib.Path(tempfile.mkdtemp()); LIB=T/'lib'; VOL=T/'vol'
os.environ.update(XDG_CONFIG_HOME=str(T/'cfg'),A7S_LIBRARY=str(LIB),A7S_VOLUMES=str(VOL)); (VOL/'SONY'/'DCIM'/'100MSDCF').mkdir(parents=True); (VOL/'SONY'/'PRIVATE'/'M4ROOT'/'CLIP').mkdir(parents=True); (VOL/'Backup disk').mkdir()
old=VOL/'SONY/DCIM/100MSDCF/DSC00001.JPG'; old.write_bytes(open('frames/01.jpg','rb').read()); os.utime(old,(1.6e9,1.6e9)); (VOL/'SONY/PRIVATE/M4ROOT/CLIP/C0001.MP4').write_bytes(b'x'*3000000); (VOL/'SONY/PRIVATE/M4ROOT/CLIP/C0001M01.XML').write_text('x')
ps=[]
def run(*a): p=subprocess.Popen(a); ps.append(p); return p
emb=run('node','fake-a7s.js','embedded'); run('node','fake-ptp.js'); run('node','fake-canon.js','8081'); run('node','fake-a7s.js','full','8090'); run('../out/linux','-test'); time.sleep(1.2)
fails=0
def ok(c,m):
  global fails; fails+=not c; print(('ok   ' if c else 'FAIL ')+m)
def js(u): return json.load(urllib.request.urlopen(u))
def hit(u): urllib.request.urlopen(u).read()
def lib(): return sorted(p.name for p in LIB.iterdir() if not p.name.startswith('.'))
SH='shots'; os.makedirs(SH,exist_ok=True)
try:
  with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'])
    errs=[]
    def page(w,h,url='http://localhost:8737/',**k):
      c=b.new_context(viewport={'width':w,'height':h},**k); g=c.new_page(); g.on('pageerror',lambda e:errs.append(str(e))); g.on('console',lambda m:errs.append(m.text) if m.type=='error' and '404' not in m.text else None); g.goto(url); return g
    def wait(g,expr,t=15000):
      try: g.wait_for_function(expr,timeout=t); return True
      except Exception: return False
    m=page(1280,760); ok(wait(m,"document.querySelectorAll('#found .pick').length>=2"),'search finds cameras by itself: '+m.inner_text('#found').replace('\n',' ')); m.screenshot(path=SH+'/start.png')
    # --- newer Sony over the network
    m.click('#found .pick >> nth=%d'%[i for i,f in enumerate(m.evaluate("fetch('/api/find',{headers:{'X-A7S':'1'}}).then(r=>r.json())")) if f['kind']=='ptp'][0])
    ok(wait(m,"__test.cams.length==1 && __test.active.fps>5"),'newer Sony: picture '+str(m.evaluate("__test.active&&__test.active.fps")))
    m.click('.ex:has-text("Shutter")'); m.click('#opts .chip:has-text("1/100")'); m.wait_for_timeout(500); m.click('.ex:has-text("ISO")'); m.click('#opts .chip:has-text("3200")'); m.wait_for_timeout(500)
    L=js('http://127.0.0.1:15741/log'); ok([0x9205,[0xd20d],[100,0,1,0]] in L and [0x9205,[0xd21e],[128,12,0,0]] in L,'shutter and ISO set from the app'); ok('1/100' in m.inner_text('#expo') and '3200' in m.inner_text('#expo'),'new values shown'); ok([0x9205,[0xd222],[17,0]] in L,'photos asked for on card and in app')
    m.click('#shot'); ok(wait(m,"document.querySelector('#arrived').textContent.includes('DSC00042')"),'photo arrives by itself'); ok((LIB/'DSC00042.JPG').read_bytes()==open('frames/02.jpg','rb').read(),'photo is intact')
    hit('http://127.0.0.1:15741/shutter'); m.wait_for_timeout(1800); ok('DSC00042-2.JPG' in lib(),'photo taken on the camera arrives too, nothing overwritten')
    m.click('#rec'); m.wait_for_timeout(3000); ok('REC' in m.inner_text('#info'),'camera records'); m.click('#rec'); ok(wait(m,"document.querySelector('#arrived').textContent.includes('media: C0002.MP4')",20000),'full clip copied after recording'); ok((LIB/'C0002.MP4').stat().st_size==(9<<20)+123,'clip complete'); m.wait_for_timeout(1500); ok(not any('Preview' in x for x in lib()),'no small preview next to the full clip')
    # --- quality
    m.click('#menu'); m.click('#sheet .chip:has-text(\"Fast\")'); m.keyboard.press('Escape'); m.wait_for_timeout(500); ok([0x9205,[0xd26a],[1]] in js('http://127.0.0.1:15741/log'),'fast mode asks for the small picture'); m.click('#menu'); m.click('#sheet .chip:has-text(\"Balanced\")'); m.keyboard.press('Escape')
    # --- second camera, older Sony with the built-in app
    m.click('#cams'); m.screenshot(path=SH+'/cams.png'); m.click('text=Add camera'); m.wait_for_selector('#found .pick'); m.click('#found .pick:has-text("Sony") >> nth=0'); ok(wait(m,"__test.cams.length==2 && __test.grid && __test.active.fps>5"),'second camera, both showing')
    m.click('.ex:has-text("Shutter")'); ok('USB control' in m.inner_text('#opts'),'older Sony without the add-on: points to USB'); m.keyboard.press('Escape')
    hit('http://127.0.0.1:8080/shutter'); m.wait_for_timeout(1200); ok('DSC09000.JPG' in lib(),'older Sony: photo from its own button arrives')
    # --- third, Canon
    m.evaluate("__test.connectCanon('http://127.0.0.1:8081/ccapi','Canon EOS R6')"); ok(wait(m,"__test.cams.length==3 && __test.active.fps>5"),'Canon picture'); m.click('.ex:has-text("ISO")'); m.click('#opts .chip:has-text("1600")'); m.wait_for_timeout(400); ok('1600' in m.inner_text('#expo'),'Canon ISO set')
    m.click('#rec'); m.wait_for_timeout(2500); ok(m.evaluate("__test.cams.every(s=>s.cam.recording)"),'one press records on all three'); m.screenshot(path=SH+'/multi.png'); m.click('#rec'); m.wait_for_timeout(5000); ok(m.evaluate("!__test.cams.some(s=>s.cam.recording)"),'one press stops all three'); ok('MVI_0008.MP4' in lib(),'Canon clip arrives')
    fps=m.evaluate("__test.cams.map(s=>s.fps)"); ok(min(fps)>3,'all three keep moving '+str(fps))
    # --- phone and webcam output
    key=next((T/'cfg').rglob('phone-key')).read_text(); ip=subprocess.check_output("hostname -I",shell=True,text=True).split()[0]
    ph=page(390,844,f'http://{ip}:8737/?k={key}',device_scale_factor=2,has_touch=True,is_mobile=True); ok(wait(ph,"__test.cams.length==3 && __test.cams.every(s=>s.fps>0)",20000),'phone sees all three '+str(ph.evaluate("__test.cams.map(s=>s.fps)"))); ph.screenshot(path=SH+'/phone-multi.png')
    ph.evaluate("(async()=>{const s=__test.cams.find(s=>s.kind=='canon');await s.cam.set('iso','800')})()"); m.wait_for_timeout(1200); ok(m.evaluate("__test.cams.find(s=>s.kind=='canon').cam.params.iso.value")=='800','phone changes a setting'); ph.click('#lib'); ph.wait_for_timeout(700); ok('DSC00042.JPG' in ph.inner_text('#grid'),'phone sees the library'); ph.screenshot(path=SH+'/phone-lib.png')
    for q in ['import?path=SONY','cards','quit','ptp','save']: ok(ph.evaluate(f"fetch('/api/{q}',{{headers:{{'X-A7S':'{key}'}}}}).then(r=>r.status)")==403,'phone may not '+q)
    ok(ph.evaluate("fetch('/api/media',{headers:{'X-A7S':'1'}}).then(r=>r.status)")==403,'no key, no library'); errs[:]=[e for e in errs if '403' not in e]; ph.context.close()
    o=page(1280,720,'http://localhost:8737/?out=1'); o.wait_for_function('window.__test'); ok(wait(o,"__test.cams.length==1 && __test.active.fps>2",15000),'webcam output runs'); ok(o.evaluate("!document.querySelector('#tools').offsetParent&&!document.querySelector('#top').offsetParent"),'webcam output is clean'); o.screenshot(path=SH+'/out.png'); o.context.close()
    m.click('#menu'); m.click('#sheet >> text=Share'); m.wait_for_timeout(300); m.screenshot(path=SH+'/share.png'); m.keyboard.press('Escape')
    # --- library and card
    m.click('#lib'); m.wait_for_selector('#card .chip'); ok('2 new files' in m.inner_text('#card') and 'Backup' not in m.inner_text('#card'),'card found: '+m.inner_text('#card').replace('\n',' ')); m.screenshot(path=SH+'/library.png')
    m.click('#card .chip:has-text("today")'); ok(wait(m,"document.querySelector('#card').innerText.includes('1 new file')"),"today's files copied"); ok('C0001.MP4' in lib() and 'DSC00001.JPG' not in lib(),'only today’s'); m.click('#card .chip:has-text("Copy all")'); ok(wait(m,"document.querySelector('#card').innerText.includes('already in your library')"),'rest copied, no duplicates'); n=len(lib())
    m.click('.media:has-text("DSC00042.JPG")'); m.wait_for_timeout(400); ok(m.evaluate("document.querySelector('#viewer img').naturalWidth")==640,'photo opens'); m.screenshot(path=SH+'/viewer.png'); m.click('#viewer .chip:has-text("Close")'); m.click('#libdone')
    # --- lose and regain older Sony
    emb.kill(); m.wait_for_timeout(7000); ok('Lost' in m.evaluate("__test.cams[1].note"),'loss is announced'); run('node','fake-a7s.js','embedded'); ok(wait(m,"__test.cams[1].fps>5 && !__test.cams[1].note",15000),'reconnects by itself')
    m.context.close(); 
    # --- older Sony with the full app, open gate, cable, recording quality
    m=page(1280,760); m.wait_for_function('window.__test'); m.evaluate("__test.connectSony('http://127.0.0.1:8090/sony/camera','A7S')"); ok(wait(m,"__test.active&&__test.active.fps>5"),'A7S with full Smart Remote'); m.click('.ex:has-text("Shutter")'); m.click('#opts .chip:has-text("1/100")'); m.wait_for_timeout(400); ok(['setShutterSpeed',['1/100']] in js('http://127.0.0.1:8090/log'),'shutter over Wi-Fi')
    m.evaluate("__test.S.tools.push('gate');__test.paintAll()"); m.click('#t-gate'); m.wait_for_timeout(2500); L=js('http://127.0.0.1:8090/log'); ok(['setShootMode',['still']] in L and ['setStillSize',['3:2','12M']] in L,'open gate switches to the full 3:2 sensor view'); m.click('#rec'); m.wait_for_timeout(2500); m.click('#rec'); ok(wait(m,"document.querySelector('#arrived').textContent.includes('Open gate')"),'open gate view recorded')
    f=[x for x in lib() if 'Open gate' in x][0]; pr=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-count_frames','-of','json',str(LIB/f)])); ok(int(pr['streams'][0]['nb_read_frames'])>20,'recording plays, frames '+pr['streams'][0]['nb_read_frames']+' '+f); m.context.close()
    m=page(1280,760); m.click('.pick:has-text("HDMI")'); m.wait_for_timeout(800); m.screenshot(path=SH+'/hdmi.png'); m.click('.go'); ok(wait(m,"__test.active&&__test.active.fps>3"),'cable picture '+str(m.evaluate("__test.active&&[__test.active.fps,__test.active.w]"))); m.click('#shot'); ok(wait(m,"document.querySelector('#arrived').textContent.includes('.jpg')"),'photo from cable'); m.click('#rec'); m.wait_for_timeout(3000); m.click('#rec'); ok(wait(m,"document.querySelector('#arrived').textContent.includes('Recording')"),'recording from cable'); m.click('#menu'); m.click('#sheet .chip:has-text(\"Fast\")'); m.keyboard.press('Escape'); m.wait_for_timeout(2500); ok(m.evaluate("__test.active.w")==640,'fast mode on cable'); m.context.close()
    # --- layouts
    for name,w,h in [('mac',1280,760),('land',844,390),('port',390,844),('se',320,568),('ipad',1024,768)]:
      g=page(w,h,device_scale_factor=2 if w<1000 else 1)
      if name=='port': g.screenshot(path=SH+'/start-port.png')
      g.wait_for_function('window.__test'); g.evaluate("__test.S.tools=['zebra','peak','gate','scope','look','audio','stab','af']"); g.click('.pick:has-text("Try it")'); g.wait_for_timeout(700); g.click('#t-zebra'); g.click('#t-peak'); g.wait_for_timeout(500); g.screenshot(path=f'{SH}/demo-{name}.png')
      off=g.evaluate("[...document.querySelectorAll('button,#info,.ex b')].filter(e=>e.offsetParent&&!e.closest('#opts,#start,#library')&&(()=>{const r=e.getBoundingClientRect();return r.right>innerWidth+1||r.bottom>innerHeight+1||r.left<-1})()).map(e=>e.textContent)"); ok(not off,f'{name}: nothing off screen {off}')
      if name in('mac','port','land'):
        g.click('#t-zebra'); g.click('#t-peak'); g.click('#t-gate'); g.click('#opts .chip:has-text("9:16")'); g.wait_for_timeout(500); g.screenshot(path=f'{SH}/gate-{name}.png'); g.click('#t-gate')
        for i in range(3): g.click('#cams'); g.click('text=Add camera'); g.click('.pick:has-text("test scene")')
        g.wait_for_timeout(900); g.screenshot(path=f'{SH}/grid-{name}.png')
      g.wait_for_timeout(500); g.context.close()
    bad=[e for e in errs if '502' not in e and '503' not in e]; ok(not bad,'no page errors '+str(bad[:6]))
finally:
  for x in ps: x.kill()
print('FAILED' if fails else 'ALL PASS',fails)
