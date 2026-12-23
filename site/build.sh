#!/bin/sh
# Assembles the website in docs/, which GitHub Pages serves.
set -e
cd "$(dirname "$0")/.."
mkdir -p docs/lib docs/iphone; cp site/iphone.html docs/iphone/index.html; cp web/lib/* docs/lib/; cp web/audio.js web/app.css web/core.js web/qr.js web/gl.js web/app.js web/icon.png site/host.js site/sw.js site/manifest.json docs/
sed -e 's#<script src="app.js">#<script src="host.js"></script>\n<script src="app.js">#' -e 's#<link rel="stylesheet"#<link rel="manifest" href="manifest.json">\n<meta name="description" content="A free field monitor for Sony cameras: zebras, focus peaking, false color, scopes, LUTs and camera control in your browser.">\n<link rel="stylesheet"#' web/index.html > docs/index.html
touch docs/.nojekyll
