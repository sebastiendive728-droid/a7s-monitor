# The website as an iPhone sees it: iPhone size and name, no USB. (The engine is Chrome's, not Safari's.)
import subprocess,time,os
from playwright.sync_api import sync_playwright
os.makedirs('shots',exist_ok=True); s=subprocess.Popen(['python3','-m','http.server','8799','-d','../docs'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); time.sleep(1); fails=0
if not os.path.exists('/tmp/real1440.mp4'): subprocess.run('ffmpeg -v error -f lavfi -i testsrc2=s=1440x1080:r=30 -t 8 -c:v libx264 -preset ultrafast -pix_fmt yuv420p /tmp/real1440.mp4',shell=True,check=True)
def ok(c,m):
  global fails; fails+=not c; print(('ok   ' if c else 'FAIL ')+m)
UA='Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
try:
  with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'])
    c=b.new_context(viewport={'width':390,'height':760},device_scale_factor=2,is_mobile=True,has_touch=True,user_agent=UA); c.add_init_script("delete Navigator.prototype.usb;window.shared=[];navigator.canShare=()=>true;navigator.share=async d=>{shared.push(d.url||d.files[0].name+' '+d.files[0].size+' '+d.files[0].type)}")
    errs=[]; g=c.new_page(); g.on('pageerror',lambda e:errs.append(str(e))); g.goto('http://localhost:8799/'); g.wait_for_function('window.__test'); g.wait_for_timeout(400); g.screenshot(path='shots/iphone-start.png')
    wait=lambda e:g.wait_for_function(e,timeout=20000)
    g.click('.pick:has-text("live picture")'); g.screenshot(path='shots/iphone-live.png'); ok('Download' not in g.inner_text('#steps') and '.zip' not in g.inner_html('#steps'),'no Mac download offered on the iPhone'); g.click('.go'); ok('localhost:8799' in g.evaluate('shared[0]'),'sends the address to the Mac'); g.click('text=Back')
    g.click('.pick:has-text("Get A7S clips")'); g.wait_for_timeout(200); g.screenshot(path='shots/iphone-clips.png')
    with g.expect_file_chooser() as f: g.click('#sheet .go')
    f.value.set_files('/tmp/real1440.mp4'); wait("document.querySelector('.media')"); g.click('.media'); wait("(v=>v&&v.videoWidth===1440&&v.videoHeight===1080)(document.querySelector('#viewer video'))"); ok(True,'clip added and plays at 1440 x 1080'); g.wait_for_timeout(400); g.screenshot(path='shots/iphone-clip.png')
    g.click('#viewer .chip:has-text("Save")'); g.wait_for_timeout(300); ok(g.evaluate('shared[1]')==f"real1440.mp4 {os.path.getsize('/tmp/real1440.mp4')} video/mp4",'saves the untouched file: '+str(g.evaluate('shared[1]'))); g.click('#viewer .chip:has-text("Close")'); g.click('#libdone')
    g.click('.pick:has-text("iPhone’s camera")'); wait('__test.active&&__test.active.fps>3'); ok(True,'own camera in one tap'); g.click('#t-zebra'); g.click('#rec'); g.wait_for_timeout(2500); g.click('#rec'); wait("document.querySelector('#arrived').textContent.includes('Recording')"); ok(True,'recording lands in Media'); g.screenshot(path='shots/iphone-cam.png')
    off=g.evaluate("[...document.querySelectorAll('button')].filter(e=>e.offsetParent&&(()=>{const r=e.getBoundingClientRect();return r.right>innerWidth+1||r.left<-1})()).map(e=>e.textContent)"); ok(not off,'nothing off screen '+str(off)); ok(not errs,'no errors '+str(errs))
finally: s.kill()
print('FAILED' if fails else 'ALL PASS',fails)
