#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="$ROOT_DIR/macos/Fireside.app"
INSTALL_DIR="/Applications/Fireside.app"

rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

# Generate high-res macOS AppIcon.icns from vector Swift renderer
ICON_SRC="$ROOT_DIR/macos/icon_1024.png"
ICON_TMP="$ROOT_DIR/macos/.icon_tmp"
swift "$ROOT_DIR/macos/make_icon.swift" "$ICON_SRC"
rm -rf "$ICON_TMP"
mkdir -p "$ICON_TMP"
for sz in 16 32 64 128 256 512 1024; do
  sips -z $sz $sz "$ICON_SRC" --out "$ICON_TMP/${sz}.png" >/dev/null
done
python3 - "$ICON_TMP" "$APP_DIR/Contents/Resources/AppIcon.icns" <<'PY'
import pathlib, struct, sys
src = pathlib.Path(sys.argv[1])
out = pathlib.Path(sys.argv[2])
entries = [
    (b"icp4", 16),
    (b"icp5", 32),
    (b"icp6", 64),
    (b"ic07", 128),
    (b"ic08", 256),
    (b"ic09", 512),
    (b"ic10", 1024),
    (b"ic11", 32),
    (b"ic12", 64),
    (b"ic13", 256),
    (b"ic14", 512),
]
body = bytearray()
for tag, sz in entries:
    png = (src / f"{sz}.png").read_bytes()
    body += tag + struct.pack(">I", 8 + len(png)) + png
out.write_bytes(b"icns" + struct.pack(">I", 8 + len(body)) + body)
print(f"ICNS_OK {out} ({out.stat().st_size} bytes)")
PY
rm -rf "$ICON_TMP" "$ICON_SRC"

cat > "$APP_DIR/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Fireside</string>
  <key>CFBundleDisplayName</key>
  <string>Fireside</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.fireside.macapp</string>
  <key>CFBundleVersion</key>
  <string>1.2</string>
  <key>CFBundleShortVersionString</key>
  <string>1.2</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleExecutable</key>
  <string>Fireside</string>
  <key>FiresideProjectRoot</key>
  <string>${ROOT_DIR}</string>
  <key>NSMicrophoneUsageDescription</key>
  <string>Fireside uses your microphone for voice conversations in English, Hindi, and Hinglish.</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST

swiftc "$ROOT_DIR/macos/FiresideApp.swift" \
  -framework AppKit -framework WebKit \
  -o "$APP_DIR/Contents/MacOS/Fireside"

chmod +x "$APP_DIR/Contents/MacOS/Fireside"
touch "$APP_DIR"
echo "✅ Built $APP_DIR"

# Move directly into /Applications so Spotlight ONLY shows ONE Fireside app (no duplicate in macos/)
if [ -w "/Applications" ]; then
  rm -rf "$INSTALL_DIR"
  mv "$APP_DIR" "$INSTALL_DIR"
  touch "$INSTALL_DIR"
  LSREG="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
  if [ -x "$LSREG" ]; then
    "$LSREG" -f "$INSTALL_DIR" || true
  fi
  echo "✅ Installed persistently at $INSTALL_DIR (single Spotlight entry!)"
else
  echo "⚠️  /Applications is not writable without admin rights. Drag $APP_DIR into /Applications manually."
fi
