#!/usr/bin/env bash
# One-time setup on macOS (Apple Silicon). Safe to re-run.
# Installs: ffmpeg (Homebrew), a Python venv in ~/.reels-brain, and a launchd agent.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
VAULT="$(cd "$HERE/../.." && pwd)"
BASE="$HOME/.reels-brain"
LABEL="com.reelsbrain.server"

command -v brew >/dev/null || { echo "Install Homebrew first: https://brew.sh"; exit 1; }
brew list ffmpeg >/dev/null 2>&1 || brew install ffmpeg

PY=""
for c in python3.12 python3.11 python3.10; do
  if command -v "$c" >/dev/null; then PY="$(command -v $c)"; break; fi
done
if [ -z "$PY" ]; then brew install python@3.12; PY="$(brew --prefix python@3.12)/bin/python3.12"; fi

mkdir -p "$BASE/app" "$BASE/state" "$BASE/tmp"
# Code runs from ~/.reels-brain/app (outside Documents/iCloud); the venv lives there too.
cp "$HERE"/*.py "$HERE"/*.json "$BASE/app/"
[ -d "$BASE/venv" ] || "$PY" -m venv "$BASE/venv"
"$BASE/venv/bin/pip" install -q -U pip
"$BASE/venv/bin/pip" install -q -r "$HERE/requirements.txt"

if [ ! -f "$BASE/config.json" ]; then
  TOKEN="$("$BASE/venv/bin/python" -c 'import secrets; print(secrets.token_urlsafe(24))')"
  "$BASE/venv/bin/python" - "$BASE/config.json" "$VAULT" "$TOKEN" <<'EOF'
import json, sys
path, vault, token = sys.argv[1:4]
json.dump({"vault": vault, "token": token}, open(path, "w"), indent=2)
EOF
  chmod 600 "$BASE/config.json"
fi
TOKEN="$("$BASE/venv/bin/python" -c "import json;print(json.load(open('$BASE/config.json'))['token'])")"

PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>$BASE/venv/bin/python</string><string>$BASE/app/brain.py</string><string>serve</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$BASE/launchd.out</string>
  <key>StandardErrorPath</key><string>$BASE/launchd.err</string>
</dict></plist>
EOF

echo
echo "Installed. Vault: $VAULT"
echo "Your extension token (paste it in the extension options): $TOKEN"
echo
echo "FIRST RUN: start the server once in this Terminal so macOS can ask permission to"
echo "write into Documents, then press Ctrl+C and load the background service:"
echo "    $BASE/venv/bin/python $BASE/app/brain.py serve"
echo "    launchctl bootstrap gui/\$(id -u) $PLIST"
