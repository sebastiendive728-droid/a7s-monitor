# Describes the newest iPhone build for SideStore: source.py file.ipa version build
import json, os, plistlib, sys, zipfile
from datetime import datetime, timezone
ipa, version, build = sys.argv[1:]
SITE, FILES = 'https://sebastiendive728-droid.github.io/a7s-monitor/', 'https://github.com/sebastiendive728-droid/a7s-monitor/releases/download/iphone/'
with zipfile.ZipFile(ipa) as z: info = plistlib.loads(z.read('Payload/A7SMonitor.app/Info.plist'))
assert (info['CFBundleShortVersionString'], info['CFBundleVersion']) == (version, build), 'version in the app differs'
about = 'A field monitor for Sony cameras on a USB cable or Wi-Fi: zebras, focus peaking, false color, scopes, LUTs and camera control.'
json.dump({
    'name': 'A7S Monitor', 'identifier': 'media.seb.a7smonitor.source', 'sourceURL': FILES + 'source.json', 'website': SITE, 'iconURL': SITE + 'icon.png', 'news': [],
    'apps': [{
        'name': 'A7S Monitor', 'bundleIdentifier': info['CFBundleIdentifier'], 'developerName': 'seb.media24', 'subtitle': 'Field monitor for Sony cameras', 'localizedDescription': about, 'iconURL': SITE + 'icon.png', 'tintColor': 'ffc23d',
        'versions': [{'version': version, 'buildVersion': build, 'date': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), 'localizedDescription': 'Newest build.', 'downloadURL': FILES + 'A7SMonitor.ipa', 'size': os.path.getsize(ipa), 'minOSVersion': info['MinimumOSVersion']}],
        'appPermissions': {'entitlements': [], 'privacy': {k: v for k, v in info.items() if k.endswith('UsageDescription')}},
    }]}, sys.stdout, indent=1)
