# The iPhone app's page with an A7S on the cable: plugging in is all it should take. (Chrome's engine; Apple's own USB code is not covered.)
import subprocess,time,os,urllib.request
from playwright.sync_api import sync_playwright
os.makedirs('shots',exist_ok=True); B='http://localhost:8798'; s=subprocess.Popen(['node','fake-iphone.js']); time.sleep(.8); fails=0
def ok(c,m):
  global fails; fails+=not c; print(('ok   ' if c else 'FAIL ')+m)
get=lambda p: urllib.request.urlopen(B+p).read().decode()
try:
  with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'])
    g=b.new_page(viewport={'width':390,'height':760},device_scale_factor=2); g.add_init_script("window.webkit={messageHandlers:{store:{postMessage(){}},media:{postMessage(){}}}};window.__store=null")
    errs=[]; g.on('pageerror',lambda e:errs.append(str(e))); g.goto(B); g.wait_for_selector('#choices .pick')
    live="__test.cams.length===1&&__test.cams[0].n>5&&!__test.cams[0].cam.lost&&!document.querySelector('#monitor').hidden"
    def wait(js,m,t=9000):
      try: g.wait_for_function(js,timeout=t); ok(True,m)
      except Exception: ok(False,m)
    get('/plug?mode=storage'); wait("/not in PC Remote/.test(document.querySelector('#cable').textContent)",'wrong USB mode is explained'); time.sleep(2.5); ok(get('/log').count('open')==1,'and tried only once'); g.screenshot(path='shots/cable-mode.png')
    get('/unplug'); wait("!document.querySelector('#cable').textContent",'message goes away when unplugged')
    get('/plug?mode=remote'); wait(live,'picture opens by itself'); g.screenshot(path='shots/cable-live.png'); g.set_viewport_size({'width':844,'height':390}); time.sleep(.6); g.screenshot(path='shots/cable-wide.png'); g.set_viewport_size({'width':390,'height':760})
    get('/unplug'); wait("/Connection lost/.test(document.querySelector('#msg').textContent)",'loose cable is noticed')
    get('/plug?mode=slow'); wait(live,'picture comes back by itself, also when the first try fails',12000)
    g.click('#cams'); g.click('text=Disconnect'); wait("!document.querySelector('#start').hidden",'disconnecting by hand'); time.sleep(3); ok(g.evaluate('__test.cams.length')==0,'stays disconnected')
    get('/unplug'); time.sleep(1.5); get('/plug?mode=remote'); wait(live,'until plugged in again')
    ok(not errs,'no page errors '+str(errs[:2])); b.close()
finally: s.kill()
print('FAILED' if fails else 'ALL PASSED'); raise SystemExit(fails)
