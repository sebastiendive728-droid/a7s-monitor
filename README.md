# A7S Monitor

A field monitor for Sony cameras (and others): zebras, focus peaking, false color, scopes, frame guides, open gate crops, looks and LUTs, camera control, a photo and video library, several cameras at once, and webcam output.

**Open it in your browser: https://sebastiendive728-droid.github.io/a7s-monitor/**

The website does HDMI and webcams in any modern browser, and USB control of Sony cameras in Chrome or Edge on a computer or Android phone. Websites cannot reach cameras on Wi-Fi: for that, use the [Mac app](docs/A7S-Monitor-Mac.zip) or build the iPhone app.

## Connections

| Connection | Cameras | Change shutter, iris, ISO | New photos copied by themselves | Full videos copied by themselves |
|---|---|---|---|---|
| USB cable, PC Remote | Sony with a PC Remote USB mode, the A7S included | Yes | Yes | Only newer bodies that offer their card over PC Remote |
| Wi-Fi, older Sony | Smart Remote / Camera Remote API bodies, about 2012 to 2017 | Only if the camera app allows it (Smart Remote Control yes, Smart Remote Embedded no) | Yes | Only if the camera offers Contents Transfer |
| Wi-Fi, newer Sony | PC Remote over Wi-Fi | Yes | Yes | Only if the camera offers its card over PC Remote |
| Wi-Fi, Canon | Camera Control API, once activated | Yes | Yes | Yes |
| HDMI or webcam (Mac) | Anything | No | Photos and recordings of the picture itself | Same |

Whatever the camera, a small preview copy of each recording is kept at once. Full clips can be copied in Library from a memory card, or from a camera plugged in as a drive (Mac) or as MTP (iPhone).

Tested against pretend cameras in `test/`, not yet against real ones.

## What else it does

- **Media:** everything you shoot in the app, plus copies from the camera's card over USB (set USB Connection to MTP), from a memory card, or from files.
- **Convert:** AVCHD (.MTS) to MOV for DaVinci Resolve or MP4 without touching the picture, and back to AVCHD. Runs on your own device. Clips up to 1.9 GB.
- **Recording in the app:** up to 4K, H.264, HEVC where the browser has it, WebM, or AVCHD-style .MTS up to 1080p. Real 4K needs a 4K HDMI source.
- **Audio (HDMI only):** listen live, pick the output, AI wind reduction (RNNoise) and AI voice isolation (GTCRN).
- **Touch focus, lens zoom and digital zoom, stabilization, rolling shutter correction, customizable buttons.**
- **Connection report** in the menu lists exactly what a camera allows. Attach it when something does not respond.

## Open gate

The Open gate button asks older Sony cameras for their 3:2 photo view, shows several crops at once, and undoes anamorphic squeeze. Recording there saves the monitor picture, which is small. It does not change what the camera can record.

## Mac

Open `A7S Monitor.app`. The first time, macOS will block it because it is not from the App Store: open System Settings, Privacy & Security, scroll down and choose Open Anyway. The library is in Pictures, A7S Monitor.

## iPhone app

With Xcode: open `ios/A7SMonitor.xcodeproj`, choose your Apple ID under Signing & Capabilities, plug in the phone and press Run. A free Apple ID works, but the app has to be reinstalled every 7 days.

Without Xcode: push this folder to GitHub. The included workflow builds `A7SMonitor.ipa`, which a sideloading tool can sign with your Apple ID and install.

## For developers

`web/` is the interface used everywhere. `site/` adds what the website needs, and `site/build.sh` assembles it into `docs/`, which GitHub Pages serves. `mac/` is the Go helper (`mac/build.sh`). Tests: `node --test test/core.test.js`, `go test ./mac`, `python3 test/site.py` (from `test/`), then `go build -o out/linux ./mac && cd test && python3 e2e.py`.

Protocol notes: libgphoto2 and Knallli/alpha2go. Libraries: FFmpeg via ffmpeg.wasm (GPL-2.0-or-later), web-noise-suppressor with GTCRN and RNNoise (MIT, BSD), purego (Apache 2.0), golang.org/x/crypto (BSD), qrcode-generator by Kazuhiko Arase (MIT).
