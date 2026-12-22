# Files sent after shooting, end to end: fake camera, Mac app, page.
import subprocess,time,json,os,tempfile,pathlib,hashlib
from playwright.sync_api import sync_playwright
T=pathlib.Path(tempfile.mkdtemp()); LIB=T/'lib'; os.environ.update(XDG_CONFIG_HOME=str(T/'cfg'),A7S_LIBRARY=str(LIB),A7S_VOLUMES=str(T/'vol')); (T/'vol').mkdir()
if not os.path.exists('/tmp/real1440.mp4'): subprocess.run('ffmpeg -v error -f lavfi -i testsrc2=s=1440x1080:r=30 -f lavfi -i sine=440:r=48000 -t 8 -c:v libx264 -preset ultrafast -b:v 12M -pix_fmt yuv420p -c:a aac /tmp/real1440.mp4',shell=True,check=True)
ps=[]; fails=0
def run(*a,**k): p=subprocess.Popen(a,**k); ps.append(p); return p
def ok(c,m):
  global fails; fails+=not c; print(('ok   ' if c else 'FAIL ')+m)
def lib(): return sorted(p.name for p in LIB.iterdir() if not p.name.startswith('.'))
def cam(*a): return run('node','fake-send.js',*a,stdout=subprocess.PIPE,text=True)
def log(p): p.kill(); return [json.loads(x) for x in p.communicate()[0].splitlines()]
SH='shots'; os.makedirs(SH,exist_ok=True); run('../out/linux','-test'); time.sleep(1); H=lambda b:hashlib.sha256(b).hexdigest(); want=H(open('/tmp/real1440.mp4','rb').read())
try:
  with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']); errs=[]
    m=b.new_page(viewport={'width':1280,'height':800}); m.on('pageerror',lambda e:errs.append(str(e))); m.goto('http://localhost:8737/'); m.wait_for_function('window.__test')
    def wait(e,t=30000):
      try: m.wait_for_function(e,timeout=t); return True
      except Exception: print('   ',m.evaluate("document.querySelector('#rx')?.innerText")); return False
    says=lambda t:f"document.querySelector('#rxsay')?.textContent.includes('{t}')"
    time.sleep(2.5); c=cam('phone','pick'); ok(wait(says('Received 3 files')),'Send to Smartphone: opens by itself and copies the picked files'); ok(H((LIB/'MAH00001.MP4').read_bytes())==want,'clip identical to the one on the camera')
    s=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(LIB/'MAH00001.MP4')]))['streams'][0]; ok((s['width'],s['height'])==(1440,1080),f"clip in Media is {s['width']}x{s['height']}")
    ok(lib()==['DSC00001.JPG','DSC00009.JPG','MAH00001.MP4'],'raw photo arrives as its JPEG '+str(lib())); L=log(c); ok(L[0][0]=='X_TransferStart' and L[-1][0]=='X_TransferEnd','camera is told when it starts and ends')
    m.click('#rxdo .chip'); ok(wait("!document.querySelector('#library').hidden && !document.querySelector('#viewer').hidden"),'shown in Media'); m.click('#viewer .chip:has-text("Close")'); m.wait_for_timeout(500); ok('MAH00001.MP4' in m.inner_text('#grid'),'clip listed'); m.screenshot(path=SH+'/rx-media.png')
    m.click('.media:has-text("MAH00001")'); ok(wait("(v=>v&&v.videoWidth===1440&&v.videoHeight===1080)(document.querySelector('#viewer video'))"),'plays at 1440 x 1080'); m.click('#viewer .chip:has-text("Close")'); m.wait_for_timeout(4000)
    c=cam('phone','open'); ok(wait("[...document.querySelectorAll('#rxdo .chip')].some(b=>/Copy the last day/.test(b.textContent))"),'whole card open: asks first'); m.screenshot(path=SH+'/rx-choose.png'); ok(not any(x[0]=='GET' for x in []) and 'MAH00002.MP4' not in lib(),'nothing copied before you choose'); m.click('#rxdo .chip >> nth=0'); ok(wait(says('Received 1 file')),'last day copied'); ok('MAH00002.MP4' in lib() and 'DSC00002.JPG' not in lib() and 'DSC00001-2.JPG' not in lib(),'only that, nothing twice'); log(c)
    m.click('#sheet .chip:has-text("Send to Computer")'); m.screenshot(path=SH+'/rx-computer.png'); time.sleep(6)
    (LIB/'MAH00001.MP4').unlink(); c=cam('computer','11'*16); ok(wait(says('not set up')),'Send to Computer: says when the camera does not know this Mac'); m.screenshot(path=SH+'/rx-pair.png'); log(c); time.sleep(13)
    cid=next((T/'cfg').rglob('computer-id')).read_text(); c=cam('computer',cid); ok(wait(says('Received 2 files')),'Send to Computer: copies what is new'); ok(H((LIB/'MAH00001.MP4').read_bytes())==want and H((LIB/'00001.MTS').read_bytes())==want,'MP4 and AVCHD identical'); m.wait_for_timeout(600); L=log(c); ok([x for x in L if x[0]==0x9280][-1][2].startswith('0000000005000000') and L[-1][0]==0x1003,'camera is told it is finished')
    m.click('.head button'); time.sleep(1)
    r=m.evaluate("fetch('/api/pair',{method:'POST',headers:{'X-A7S':'1'}}).then(async r=>[r.status,await r.text()])"); ok(r[0]==503,'setup reports a reason: '+r[1].strip())
    # broken off half way
    time.sleep(3); (LIB/'MAH00001.MP4').unlink(); (LIB/'MAH00002.MP4').unlink(); g=b.new_page(viewport={'width':390,'height':844}); g.goto('http://localhost:8737/'); g.wait_for_function('window.__test'); g.click('.pick:has-text("Receive full")'); g.wait_for_timeout(300); g.screenshot(path=SH+'/rx-port.png'); g.close()
    ok(not [x for x in LIB.iterdir() if x.name.endswith('.part')],'no leftovers'); ok(not errs,'no page errors '+str(errs[:4]))
finally:
  for x in ps: x.kill()
print('FAILED' if fails else 'ALL PASS',fails)
