#!/bin/sh
# Builds "A7S Monitor.app" for Apple silicon. SIGN may point at rcodesign when building off a Mac.
set -e
cd "$(dirname "$0")/.."
A="out/A7S Monitor.app"; rm -rf "$A"; mkdir -p "$A/Contents/MacOS" "$A/Contents/Resources" "$A/Contents/Frameworks"
CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath -ldflags "-s -w" -o "$A/Contents/MacOS/a7s-monitor" ./mac
cp mac/lib/libusb-1.0.dylib "$A/Contents/Frameworks/"
cp mac/app/Info.plist "$A/Contents/"; cp mac/app/AppIcon.icns "$A/Contents/Resources/"
if [ -n "$SIGN" ]; then "$SIGN" sign "$A"; else codesign --force --sign - "$A"; fi
