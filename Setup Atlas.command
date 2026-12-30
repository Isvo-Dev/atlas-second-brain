#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
bash ./scripts/setup_atlas.sh
read -r -p "Launch Atlas right now? [Y/n]: " LAUNCH_NOW
if [[ ! "${LAUNCH_NOW}" =~ ^[Nn]$ ]]; then
  bash ./Start\ Atlas.command
fi
