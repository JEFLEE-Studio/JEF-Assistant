#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "$0")/../.."
[[ "$(uname -s)" == Darwin ]] || { echo 'A Mac with Xcode command line tools is required.' >&2; exit 1; }
node_arch=$(node -p 'process.arch')
[[ "$node_arch" == arm64 || "$node_arch" == x64 ]] || exit 1
version=$(node -p "require('./package.json').version")
build="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/jef-macos.XXXXXX")"
trap 'rm -rf -- "$build"' EXIT
app="$build/JEF Assistant.app"
resources="$app/Contents/Resources"
mkdir -p "$app/Contents/MacOS" "$resources/app" build release
cp "$(command -v node)" "$resources/node"
cp packaging/licenses/NODE-LICENSE.txt "$resources/Node-LICENSE.txt"
cp server.mjs collector.ps1 distribution-runtime.mjs distribution-config.json package.json package-lock.json LICENSE NOTICE THIRD_PARTY_NOTICES.md "$resources/app/"
cp -R public src assets licenses "$resources/app/"
export npm_config_cache="$build/npm-cache"
npm ci --prefix "$resources/app" --omit=dev --ignore-scripts --no-audit --no-fund
swiftc -swift-version 5 -O -framework AppKit -framework CoreGraphics -framework Security -target "$(uname -m)-apple-macosx13.0" packaging/macos/Launcher.swift -o "$app/Contents/MacOS/JEF Assistant"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>JEF Assistant</string>
<key>CFBundleIdentifier</key><string>studio.jeflee.assistant.public</string>
<key>CFBundleName</key><string>JEF Assistant</string>
<key>CFBundleVersion</key><string>$version</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign - "$resources/node"
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
"$app/Contents/MacOS/JEF Assistant" --version | grep -Fx "$version"
bash packaging/macos/smoke.sh "$app"
asset="JEF-Assistant-$version-macos-$node_arch.zip"
ditto -c -k --sequesterRsrc --keepParent "$app" "release/$asset"
(cd release && shasum -a 256 "$asset" > "$asset.sha256")
