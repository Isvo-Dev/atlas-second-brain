#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "Stopping all local Atlas services..."
bash ./scripts/start_atlas.sh --stop
echo "Atlas stopped."
