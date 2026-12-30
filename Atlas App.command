#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

ALREADY_UP=0
if curl -fsS --max-time 2 "http://127.0.0.1:3001/api/ping" >/dev/null 2>&1; then
  ALREADY_UP=1
else
  ./scripts/start_atlas.sh --with-mcp
fi

APP_URL="http://127.0.0.1:3001"
PROFILE_DIR="$ROOT_DIR/.local/atlas-app-profile"
mkdir -p "$PROFILE_DIR"

BROWSER=""
for candidate in \
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"; do
  if [ -x "$candidate" ]; then
    BROWSER="$candidate"
    break
  fi
done

if [ -n "$BROWSER" ]; then
  "$BROWSER" \
    --app="$APP_URL" \
    --user-data-dir="$PROFILE_DIR" \
    --window-size=1440,900 \
    --no-first-run \
    --no-default-browser-check
else
  open "$APP_URL"
  read -r -p "Atlas is open in your browser. Press Enter when done to stop Atlas cleanly... "
fi

if [ "$ALREADY_UP" -eq 0 ]; then
  ./scripts/start_atlas.sh --stop
fi
