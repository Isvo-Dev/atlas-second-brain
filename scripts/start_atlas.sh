#!/usr/bin/env bash
# Cross-platform Atlas v2 (MIT AnythingLLM + ICM Vault Sidecar) launcher
# for macOS Apple Silicon (M1-M4, 8GB/16GB+ unified memory) and Linux.
#
# Binds strictly to 127.0.0.1 with DISABLE_TELEMETRY=true & OLLAMA_NO_CLOUD=1.
# Usage:
#   ./scripts/start_atlas.sh                  # Auto-detects Air mode on <=18GB Macs
#   ./scripts/start_atlas.sh --air            # Force MacBook Air unified-memory limits
#   ./scripts/start_atlas.sh --desktop-gpu    # High-memory / GPU profile
#   ./scripts/start_atlas.sh --with-mcp       # Also start Atlas MCP bridge (127.0.0.1:8796)
#   ./scripts/start_atlas.sh --status         # Check health of all loopback services
#   ./scripts/start_atlas.sh --stop           # Stop tracked Atlas v2 processes
#   ./scripts/start_atlas.sh --dry-run        # Print launch plan JSON without starting

set -euo pipefail

# Ensure Homebrew binaries are discoverable on Apple Silicon & Intel macOS
export PATH="/opt/homebrew/bin:/usr/local/bin:${PATH}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

LOOPBACK_HOST="127.0.0.1"
SERVER_PORT="${ATLAS_SERVER_PORT:-3001}"
COLLECTOR_PORT="${ATLAS_COLLECTOR_PORT:-8888}"
SIDECAR_PORT="${ATLAS_SIDECAR_PORT:-8795}"
OLLAMA_PORT="${ATLAS_OLLAMA_PORT:-11435}"
MCP_PORT="${ATLAS_MCP_PORT:-8796}"

AIR_MODE="auto"
WITH_MCP=0
MCP_MODE="local"
SKIP_OLLAMA=0
ACTION="start"
VAULT_DIR="${REPO_ROOT}/.local/atlas-vault"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --air)          AIR_MODE="true"; shift ;;
    --desktop-gpu)  AIR_MODE="false"; shift ;;
    --with-mcp)     WITH_MCP=1; shift ;;
    --mcp-mode)     MCP_MODE="${2:-local}"; shift 2 ;;
    --skip-ollama)  SKIP_OLLAMA=1; shift ;;
    --vault-dir)    VAULT_DIR="$2"; shift 2 ;;
    --stop)         ACTION="stop"; shift ;;
    --status)       ACTION="status"; shift ;;
    --dry-run)      ACTION="dry-run"; shift ;;
    -h|--help)
      sed -n '2,14p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

# Auto-detect MacBook Air / compact unified memory budget (<= 18 GB RAM)
if [[ "${AIR_MODE}" == "auto" ]]; then
  AIR_MODE="false"
  if [[ "$(uname -s)" == "Darwin" ]]; then
    MEM_BYTES="$(sysctl -n hw.memsize 2>/dev/null || echo 0)"
    if [[ "${MEM_BYTES}" -gt 0 && "${MEM_BYTES}" -le 19327352832 ]]; then
      AIR_MODE="true"
    fi
  elif [[ -r /proc/meminfo ]]; then
    MEM_KB="$(awk '/MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
    if [[ "${MEM_KB}" -gt 0 && "${MEM_KB}" -le 18874368 ]]; then
      AIR_MODE="true"
    fi
  fi
fi

OLLAMA_HOST="${LOOPBACK_HOST}:${OLLAMA_PORT}"
OLLAMA_URL="http://${OLLAMA_HOST}"
SIDECAR_URL="http://${LOOPBACK_HOST}:${SIDECAR_PORT}"
COLLECTOR_URL="http://${LOOPBACK_HOST}:${COLLECTOR_PORT}"
SERVER_URL="http://${LOOPBACK_HOST}:${SERVER_PORT}"
MCP_URL="http://${LOOPBACK_HOST}:${MCP_PORT}"
OLLAMA_ORIGINS="http://127.0.0.1:*,http://localhost:*"

LOGS_DIR="${REPO_ROOT}/.local/logs"
PID_FILE="${REPO_ROOT}/.local/atlas-v2-pids.env"
OLLAMA_MODELS_DIR="${REPO_ROOT}/.local/diagnostics/models"
INDRA_CACHE_DIR="${REPO_ROOT}/.local/indra-models"
SERVER_DIR="${REPO_ROOT}/anything-llm/server"
COLLECTOR_DIR="${REPO_ROOT}/anything-llm/collector"
STORAGE_DIR="${SERVER_DIR}/storage"
# The sidecar writes and unpacks backups only here and in storage/atlas-restore.
BACKUP_DIR="${ATLAS_BACKUP_DIR:-${REPO_ROOT}/.local/backups}"
SIDECAR_SCRIPT="${REPO_ROOT}/atlas-layer/03-icm-vault-sidecar/server.py"
MCP_SCRIPT="${REPO_ROOT}/atlas-layer/05-mcp-bridge/mcp_server.py"

http_ok() {
  local url="$1"
  curl -fsS --max-time 2 "${url}" >/dev/null 2>&1
}

stop_pid_if_running() {
  local label="$1"
  local pid="${2:-}"
  if [[ -n "${pid}" && "${pid}" =~ ^[0-9]+$ ]]; then
    if kill -0 "${pid}" 2>/dev/null; then
      kill "${pid}" 2>/dev/null || true
      sleep 0.3
      kill -9 "${pid}" 2>/dev/null || true
      echo "Stopped ${label} (pid=${pid})"
    fi
  fi
}

if [[ "${ACTION}" == "stop" ]]; then
  if [[ -f "${PID_FILE}" ]]; then
    # shellcheck disable=SC1090
    source "${PID_FILE}"
    stop_pid_if_running "mcp" "${MCP_PID:-}"
    stop_pid_if_running "server" "${SERVER_PID:-}"
    stop_pid_if_running "collector" "${COLLECTOR_PID:-}"
    stop_pid_if_running "sidecar" "${SIDECAR_PID:-}"
    stop_pid_if_running "ollama" "${OLLAMA_PID:-}"
    rm -f "${PID_FILE}"
  else
    echo "No tracked Atlas v2 PID file found at ${PID_FILE}."
  fi
  exit 0
fi

if [[ "${ACTION}" == "status" ]]; then
  printf 'Atlas v2 Status (127.0.0.1)\n'
  printf '  Server    (%s): %s\n' "${SERVER_URL}" "$(http_ok "${SERVER_URL}/api/ping" && echo online || echo offline)"
  printf '  Collector (%s): %s\n' "${COLLECTOR_URL}" "$(http_ok "${COLLECTOR_URL}/accepts" && echo online || echo offline)"
  printf '  Sidecar   (%s): %s\n' "${SIDECAR_URL}" "$(http_ok "${SIDECAR_URL}/health" && echo online || echo offline)"
  printf '  Ollama    (%s): %s\n' "${OLLAMA_URL}" "$(http_ok "${OLLAMA_URL}/api/tags" && echo online || echo offline)"
  printf '  MCP       (%s): %s\n' "${MCP_URL}" "$(http_ok "${MCP_URL}/health" && echo online || echo offline)"
  exit 0
fi

if [[ "${ACTION}" == "dry-run" ]]; then
  cat <<EOF
{
  "dry_run": true,
  "platform": "$(uname -s)/$(uname -m)",
  "air_mode": ${AIR_MODE},
  "loopback_host": "${LOOPBACK_HOST}",
  "urls": {
    "server": "${SERVER_URL}",
    "collector": "${COLLECTOR_URL}",
    "sidecar": "${SIDECAR_URL}",
    "ollama": "${OLLAMA_URL}",
    "mcp": $( [[ "${WITH_MCP}" -eq 1 ]] && echo "\"${MCP_URL}\"" || echo "null" )
  },
  "ollama_env": {
    "OLLAMA_HOST": "${OLLAMA_HOST}",
    "OLLAMA_NO_CLOUD": "1",
    "OLLAMA_MAX_LOADED_MODELS": "$( [[ "${AIR_MODE}" == "true" ]] && echo "1" || echo "default" )",
    "OLLAMA_KEEP_ALIVE": "$( [[ "${AIR_MODE}" == "true" ]] && echo "2m" || echo "5m" )"
  },
  "telemetry": "DISABLE_TELEMETRY=true"
}
EOF
  exit 0
fi

stop_plain() {
  echo "  [!] $1" >&2
  exit 2
}

# A restore that was interrupted can leave the database moved aside. The server repairs that when it starts, and it can only do so
# when it is started. So with the plan of a restore in its place, a missing database does not mean "not set up".
NEEDED=("${SERVER_DIR}/node_modules" "${COLLECTOR_DIR}/node_modules")
if [[ ! -f "${STORAGE_DIR}/atlas-restore/plan.json" ]]; then NEEDED+=("${STORAGE_DIR}/anythingllm.db"); fi
for part in "${NEEDED[@]}"; do
  if [[ ! -e "${part}" ]] && ! http_ok "${SERVER_URL}/api/ping"; then
    stop_plain "Atlas is not set up yet. Run Setup Atlas first, and wait until it says that Atlas is installed."
  fi
done

mkdir -p "${LOGS_DIR}" "${VAULT_DIR}" "${OLLAMA_MODELS_DIR}"

PYTHON_BIN=""
for candidate in "${REPO_ROOT}/.local/sidecar-venv/bin/python" "$(command -v python3.11 || true)" "$(command -v python3 || true)" "$(command -v python || true)"; do
  if [[ -x "${candidate}" ]] && "${candidate}" -c "import sys; sys.exit(sys.version_info < (3, 11))" >/dev/null 2>&1; then
    PYTHON_BIN="${candidate}"
    break
  fi
done
[[ -n "${PYTHON_BIN}" ]] || stop_plain "Python does not work or was not found. Start Setup Atlas again. It says which Python to install and where to get it."
NODE_BIN="$(command -v node || true)"
[[ -n "${NODE_BIN}" ]] || stop_plain "Node.js was not found. Start Setup Atlas again. It says where to get it."
OLLAMA_BIN="$(command -v ollama || true)"

OLLAMA_PID=""
SIDECAR_PID=""
COLLECTOR_PID=""
SERVER_PID=""
MCP_PID=""

# 1. Isolated Ollama (127.0.0.1:11435)
if [[ "${SKIP_OLLAMA}" -eq 0 ]]; then
  if ! http_ok "${OLLAMA_URL}/api/tags"; then
    if [[ -z "${OLLAMA_BIN}" ]]; then
      stop_plain "Ollama was not found. Start Setup Atlas again. It says where to get it."
    fi
    if [[ "${AIR_MODE}" == "true" ]]; then
      OLLAMA_HOST="${OLLAMA_HOST}" \
      OLLAMA_MODELS="${OLLAMA_MODELS_DIR}" \
      OLLAMA_NO_CLOUD=1 \
      OLLAMA_ORIGINS="${OLLAMA_ORIGINS}" \
      OLLAMA_MAX_LOADED_MODELS=1 \
      OLLAMA_KEEP_ALIVE=2m \
      nohup "${OLLAMA_BIN}" serve >"${LOGS_DIR}/ollama-${OLLAMA_PORT}.stdout.log" 2>"${LOGS_DIR}/ollama-${OLLAMA_PORT}.stderr.log" &
    else
      OLLAMA_HOST="${OLLAMA_HOST}" \
      OLLAMA_MODELS="${OLLAMA_MODELS_DIR}" \
      OLLAMA_NO_CLOUD=1 \
      OLLAMA_ORIGINS="${OLLAMA_ORIGINS}" \
      nohup "${OLLAMA_BIN}" serve >"${LOGS_DIR}/ollama-${OLLAMA_PORT}.stdout.log" 2>"${LOGS_DIR}/ollama-${OLLAMA_PORT}.stderr.log" &
    fi
    OLLAMA_PID=$!
  fi
fi

# 2. Atlas ICM Vault Sidecar (127.0.0.1:8795)
if ! http_ok "${SIDECAR_URL}/health"; then
  PYTHONUNBUFFERED=1 \
  INDRA_CACHE_DIR="${INDRA_CACHE_DIR}" \
  nohup "${PYTHON_BIN}" -B "${SIDECAR_SCRIPT}" \
    --host "${LOOPBACK_HOST}" \
    --port "${SIDECAR_PORT}" \
    --vault-root "${VAULT_DIR}" \
    --backup-root "${BACKUP_DIR}" \
    --restore-root "${STORAGE_DIR}/atlas-restore" \
    --ollama-url "${OLLAMA_URL}" \
    >"${LOGS_DIR}/sidecar-${SIDECAR_PORT}.stdout.log" \
    2>"${LOGS_DIR}/sidecar-${SIDECAR_PORT}.stderr.log" &
  SIDECAR_PID=$!
fi

# 3. AnythingLLM Collector (127.0.0.1:8888)
if ! http_ok "${COLLECTOR_URL}/accepts"; then
  (
    cd "${COLLECTOR_DIR}"
    NODE_ENV=production \
    COLLECTOR_HOST="${LOOPBACK_HOST}" \
    COLLECTOR_PORT="${COLLECTOR_PORT}" \
    STORAGE_DIR="${STORAGE_DIR}" \
    DISABLE_TELEMETRY=true \
    nohup "${NODE_BIN}" index.js \
      >"${LOGS_DIR}/collector-${COLLECTOR_PORT}.stdout.log" \
      2>"${LOGS_DIR}/collector-${COLLECTOR_PORT}.stderr.log" &
    echo $! > "${LOGS_DIR}/.collector.pid"
  )
  COLLECTOR_PID="$(cat "${LOGS_DIR}/.collector.pid")"
  rm -f "${LOGS_DIR}/.collector.pid"
fi

# 4. AnythingLLM Server + Atlas UI (127.0.0.1:3001)
if ! http_ok "${SERVER_URL}/api/ping"; then
  (
    cd "${SERVER_DIR}"
    NODE_ENV=production \
    SERVER_HOST="${LOOPBACK_HOST}" \
    SERVER_PORT="${SERVER_PORT}" \
    COLLECTOR_HOST="${LOOPBACK_HOST}" \
    COLLECTOR_PORT="${COLLECTOR_PORT}" \
    STORAGE_DIR="${STORAGE_DIR}" \
    DISABLE_TELEMETRY=true \
    OLLAMA_BASE_PATH="${OLLAMA_URL}" \
    ATLAS_SIDECAR_URL="${SIDECAR_URL}" \
    ATLAS_VAULT_ROOT="${VAULT_DIR}" \
    ATLAS_BACKUP_DIR="${BACKUP_DIR}" \
    ATLAS_OLLAMA_URL="${OLLAMA_URL}" \
    ATLAS_MCP_URL="${MCP_URL}" \
    nohup "${NODE_BIN}" index.js \
      >"${LOGS_DIR}/server-${SERVER_PORT}.stdout.log" \
      2>"${LOGS_DIR}/server-${SERVER_PORT}.stderr.log" &
    echo $! > "${LOGS_DIR}/.server.pid"
  )
  SERVER_PID="$(cat "${LOGS_DIR}/.server.pid")"
  rm -f "${LOGS_DIR}/.server.pid"
fi

# 5. Optional Atlas MCP Bridge (127.0.0.1:8796)
if [[ "${WITH_MCP}" -eq 1 ]]; then
  if ! http_ok "${MCP_URL}/health"; then
    PYTHONUNBUFFERED=1 \
    nohup "${PYTHON_BIN}" -B "${MCP_SCRIPT}" \
      --transport http \
      --mode "${MCP_MODE}" \
      --host "${LOOPBACK_HOST}" \
      --port "${MCP_PORT}" \
      --sidecar-url "${SIDECAR_URL}" \
      --anythingllm-url "${SERVER_URL}" \
      >"${LOGS_DIR}/mcp-${MCP_PORT}.stdout.log" \
      2>"${LOGS_DIR}/mcp-${MCP_PORT}.stderr.log" &
    MCP_PID=$!
  fi
fi

cat > "${PID_FILE}" <<EOF
OLLAMA_PID=${OLLAMA_PID}
SIDECAR_PID=${SIDECAR_PID}
COLLECTOR_PID=${COLLECTOR_PID}
SERVER_PID=${SERVER_PID}
MCP_PID=${MCP_PID}
EOF

# Wait up to 90 seconds for services to come online: the first start on a computer is slow
for _ in $(seq 1 180); do
  OK_ALL=1
  if [[ "${SKIP_OLLAMA}" -eq 0 ]] && ! http_ok "${OLLAMA_URL}/api/tags"; then OK_ALL=0; fi
  if ! http_ok "${SIDECAR_URL}/health"; then OK_ALL=0; fi
  if ! http_ok "${COLLECTOR_URL}/accepts"; then OK_ALL=0; fi
  if ! http_ok "${SERVER_URL}/api/ping"; then OK_ALL=0; fi
  if [[ "${WITH_MCP}" -eq 1 ]] && ! http_ok "${MCP_URL}/health"; then OK_ALL=0; fi
  if [[ "${OK_ALL}" -eq 1 ]]; then break; fi
  sleep 0.5
done

# The server writes these and ends when it cannot tell how far a restore got, or when its settings file is damaged.
if ! http_ok "${SERVER_URL}/api/ping" && grep -qsE "^\[Atlas\] (A restore stopped halfway|Atlas cannot read how far a restore got)" "${LOGS_DIR}/server-${SERVER_PORT}.stderr.log"; then
  echo "Atlas did not start, because a restore did not finish. Nothing was deleted. Restart the computer and start Atlas again; if this comes back, ask for help." >&2
  exit 1
fi
if ! http_ok "${SERVER_URL}/api/ping" && grep -qsF "[Atlas] Atlas cannot use its settings file" "${LOGS_DIR}/server-${SERVER_PORT}.stderr.log"; then
  # The server says in the same line what to do.
  grep -m 1 -F "[Atlas] Atlas cannot use its settings file" "${LOGS_DIR}/server-${SERVER_PORT}.stderr.log" | sed 's/.*\[Atlas\] //' >&2
  exit 1
fi

echo "Atlas v2 Local Stack Ready"
echo "  Atlas UI     : ${SERVER_URL}"
echo "  Collector    : ${COLLECTOR_URL}"
echo "  ICM Sidecar  : ${SIDECAR_URL}"
echo "  Ollama       : ${OLLAMA_URL} (OLLAMA_NO_CLOUD=1, air_mode=${AIR_MODE})"
if [[ "${WITH_MCP}" -eq 1 ]]; then
  echo "  MCP Bridge   : ${MCP_URL} (mode=${MCP_MODE})"
fi
echo "  Stop Command : ./scripts/start_atlas.sh --stop"
# The server does a prepared restore before it answers. If the plan still waits, an old server kept running or another program held the files.
if grep -qsE '^  "state": "ready"' "${STORAGE_DIR}/atlas-restore/plan.json"; then
  echo ""
  echo "[!] The restore has not happened yet. Close Atlas completely and start it again. If you have just done that, restart the computer and start Atlas again."
fi
