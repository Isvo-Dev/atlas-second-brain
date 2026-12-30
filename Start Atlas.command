#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "Starting Atlas (Local Workspace Server + ICM Sidecar + Ollama + MCP)..."
bash ./scripts/start_atlas.sh --with-mcp
echo "Atlas is online! Opening http://127.0.0.1:3001..."
open "http://127.0.0.1:3001" 2>/dev/null || true
