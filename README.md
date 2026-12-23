# A7S Monitor

A field monitor for Sony cameras (and others): zebras, focus peaking, false color, scopes, frame guides, open gate crops, looks and LUTs, camera control, a photo and video library, several cameras at once, and webcam output.

**Open it in your browser: https://sebastiendive728-droid.github.io/a7s-monitor/**

The website does HDMI and webcams in any modern browser, and USB control of Sony cameras in Chrome or Edge on a computer or Android phone. Websites cannot reach cameras on Wi-Fi: for that, use the [Mac app](docs/A7S-Monitor-Mac.zip) or the [iPhone app](#iphone-app).

## Connections

| Connection | Cameras | Change shutter, iris, ISO | New photos copied by themselves | Full videos copied by themselves |
|---|---|---|---|---|
| USB cable, PC Remote | Sony with a PC Remote USB mode, the A7S included | Yes | Yes | Only newer bodies that offer their card over PC Remote |
| Wi-Fi, older Sony | Smart Remote / Camera Remote API bodies, about 2012 to 2017 | Only if the camera app allows it (Smart Remote Control yes, Smart Remote Embedded no) | Yes | Only if the camera offers Contents Transfer |
| Wi-Fi, newer Sony | PC Remote over Wi-Fi | Yes | Yes | Only if the camera offers its card over PC Remote |
| Wi-Fi, Canon | Camera Control API, once activated | Yes | Yes | Yes |
| HDMI or webcam (Mac) | Anything | No | Photos and recordings of the picture itself | Same |

Over USB and Wi-Fi a camera gives the monitor only a small picture (640 × 360 on the A7S). Full-quality clips are recorded by the camera and brought in afterwards: see below, or from a memory card, or from a camera plugged in as a drive (Mac) or as MTP (website, iPhone).

On an iPhone, open the website in Safari: it uses the phone's own camera, keeps and plays clips, and saves them to Photos. Safari cannot connect to a Sony by itself, so A7S clips come in through Sony's Imaging Edge Mobile, and the live A7S picture through the Mac app's Share page.

## Full-quality clips over Wi-Fi, after shooting

The Mac app receives what Sony cameras send with their own menu items. Open Receive from camera in Media. The website cannot do this, because browsers block it.

**Send to Smartphone** (Mac and iPhone app). On the camera: MENU, Wireless, Send to Smartphone, Select on This Device, and pick the clips. Join the camera's DIRECT- network. Copying starts by itself. Sony sends only photos and MP4 this way: on the A7S set File Format to MP4 and Record Setting to 1440x1080 12M, or turn on Dual Video REC to record that next to XAVC S or AVCHD. Raw photos arrive as JPEG.

**Send to Computer** (Mac app). The camera must be set up for this Mac once: USB Connection on Mass Storage, plug it in, press Set up this Mac, and enter your Mac password, which macOS requires for talking to a drive directly. The camera also has to know your Wi-Fi network (Access Point Set.). After that, MENU, Wireless, Send to Computer copies everything new, AVCHD included. The camera remembers one computer at a time, so this replaces Sony's software.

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

The A7S on a USB cable, with no Mac in between: **https://sebastiendive728-droid.github.io/a7s-monitor/iphone/**

Open that page on the iPhone. It has the install steps for your iOS version. Set the camera to PC Remote, plug it in, and the picture opens by itself.

GitHub builds the app after every change on `main` and puts it in the [iphone release](https://github.com/sebastiendive728-droid/a7s-monitor/releases/tag/iphone), with `source.json` for SideStore. The app is unsigned: Apple requires each copy to be signed with an Apple ID, and with a free one the signature lasts 7 days.

With Xcode: open `ios/A7SMonitor.xcodeproj`, choose your Apple ID under Signing & Capabilities, plug in the phone and press Run.

## For developers

`web/` is the interface used everywhere. `site/` adds what the website needs, and `site/build.sh` assembles it into `docs/`, which GitHub Pages serves. `mac/` is the Go helper (`mac/build.sh`). Tests: `node --test test/core.test.js`, `go test ./mac`, `python3 test/site.py` (from `test/`), `python3 iphone.py`, `python3 cable.py` (the iPhone app with a pretend A7S on its cable), `python3 receive.py` (Send to Smartphone and Send to Computer), then `go build -o out/linux ./mac && cd test && python3 e2e.py`.

Protocol notes: libgphoto2, Knallli/alpha2go, ImagingEdge4Linux, airmtp and sony-pm-alt. Libraries: FFmpeg via ffmpeg.wasm (GPL-2.0-or-later), web-noise-suppressor with GTCRN and RNNoise (MIT, BSD), purego (Apache 2.0), libusb (LGPL 2.1, unmodified, in the Mac app's Frameworks folder), golang.org/x/crypto (BSD), qrcode-generator by Kazuhiko Arase (MIT).
