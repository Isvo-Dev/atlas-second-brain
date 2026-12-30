#!/usr/bin/env bash
# Atlas First-Run Hardware Auto-Detect & 3-Way Model Setup Wizard (macOS Apple Silicon / Linux)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
LOCAL_DIR="${REPO_ROOT}/.local"
CONFIG_PATH="${REPO_ROOT}/atlas-layer/02-settings/atlas.config.json"

MODE=""
DRY_RUN=0
SKIP_PULL=0
SKIP_PACKAGES=0
NON_INTERACTIVE=0
SPEECH_MODEL=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode) MODE="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --skip-pull) SKIP_PULL=1; shift ;;
    --skip-packages) SKIP_PACKAGES=1; shift ;;
    --non-interactive) NON_INTERACTIVE=1; shift ;;
    --speech-model) SPEECH_MODEL=1; shift ;;
    *) shift ;;
  esac
done

RAM_GB=8
ARCH="$(uname -m)"
OS_NAME="$(uname -s)"
if [[ "${OS_NAME}" == "Darwin" ]]; then
  MEM_BYTES="$(sysctl -n hw.memsize 2>/dev/null || echo 8589934592)"
  RAM_GB=$(( MEM_BYTES / 1073741824 ))
elif [[ -r /proc/meminfo ]]; then
  MEM_KB="$(awk '/MemTotal/ {print $2}' /proc/meminfo)"
  RAM_GB=$(( MEM_KB / 1048576 ))
fi

PROFILE="balanced-16gb"
LOCAL_CHAT="qwen3:4b-instruct"
ABLIT_CHAT="huihui_ai/qwen3-abliterated:4b"
REASON="16 GB unified/system memory class: fast 4B Qwen + bge-m3 embeddings."

if [[ "${RAM_GB}" -le 10 ]]; then
  PROFILE="air-8gb"
  LOCAL_CHAT="qwen3:1.7b"
  ABLIT_CHAT="huihui_ai/qwen3-abliterated:4b"
  REASON="8 GB MacBook Air / compact laptop class (${RAM_GB} GB RAM): compact 1.7B Qwen + Air Mode memory ceiling."
elif [[ "${RAM_GB}" -ge 24 ]]; then
  PROFILE="desktop-gpu"
  LOCAL_CHAT="qwen3:8b"
  REASON="24 GB+ unified memory / workstation (${RAM_GB} GB RAM): 8B Qwen + warm bge-m3."
fi

echo ""
echo "========================================================="
echo "  ATLAS — First-Run Hardware & Model Setup Wizard (Mac)  "
echo "========================================================="
echo ""
echo "Detected Hardware:"
echo "  OS/Arch: ${OS_NAME}/${ARCH}"
echo "  RAM:     ${RAM_GB} GB"
echo "  Profile: ${PROFILE}"
echo "  Reason:  ${REASON}"
echo ""

if [[ -z "${MODE}" ]]; then
  if [[ "${NON_INTERACTIVE}" -eq 1 ]]; then
    MODE="local-qwen"
  else
    echo "Choose your Atlas Model Mode:"
    echo "  [1] Local Qwen (Recommended · 100% private offline · ${LOCAL_CHAT})"
    echo "  [2] Local Qwen Abliterated (${ABLIT_CHAT})"
    echo "      The safety limits of this model were removed. It can give harmful or wrong answers."
    echo "  [3] Sign in with ChatGPT (OpenAI OAuth Gateway / BYO API Key · gpt-4o-mini)"
    echo ""
    read -r -p "Enter choice [1-3] (default: 1): " CHOICE
    case "${CHOICE}" in
      2) MODE="local-qwen-abliterated" ;;
      3) MODE="openai-oauth" ;;
      *) MODE="local-qwen" ;;
    esac
  fi
fi

ACTIVE_MODEL="${LOCAL_CHAT}"
MODELS_TO_PULL=("${LOCAL_CHAT}" "bge-m3:latest")
if [[ "${MODE}" == "local-qwen-abliterated" ]]; then
  ACTIVE_MODEL="${ABLIT_CHAT}"
  MODELS_TO_PULL=("${ABLIT_CHAT}" "bge-m3:latest")
elif [[ "${MODE}" == "openai-oauth" ]]; then
  ACTIVE_MODEL="gpt-4o-mini"
  MODELS_TO_PULL=("bge-m3:latest")
fi
if [[ "${MODE}" == "openai-oauth" ]]; then
  echo ""
  echo "Choice 3 is for people who already run a ChatGPT gateway or have an OpenAI key."
  echo "After setup nothing answers yet: finish it in Atlas under Settings, Models, and turn on online AI there."
fi

echo ""
echo "Selected Mode:    ${MODE}"
echo "Active Model:     ${ACTIVE_MODEL}"
echo "Hardware Profile: ${PROFILE}"
echo "Local Models:     ${MODELS_TO_PULL[*]}"

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[DryRun] Skipping Ollama pulls and config file write."
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo "[!] Node.js was not found. Install it from https://nodejs.org and start Setup Atlas.command again."
  exit 1
fi
INSTALL_ARGS=(--models "$(IFS=,; echo "${MODELS_TO_PULL[*]}")")
if [[ "${MODE}" != "openai-oauth" ]]; then INSTALL_ARGS+=(--chat "${ACTIVE_MODEL}"); fi
if [[ "${SKIP_PULL}" -eq 1 ]]; then INSTALL_ARGS+=(--skip-models); fi
if [[ "${SKIP_PACKAGES}" -eq 1 ]]; then INSTALL_ARGS+=(--skip-packages); fi
# The speech model is fetched only after a yes. Without it Atlas cannot listen to podcasts and sound files.
# A download that broke off leaves a folder without the finished model, so look for the model itself.
SPEECH_THERE="$(find "${LOCAL_DIR}/whisper-models" -name model.bin 2>/dev/null | head -n 1)"
if [[ "${SPEECH_MODEL}" -eq 0 && "${NON_INTERACTIVE}" -eq 0 && "${SKIP_PACKAGES}" -eq 0 && -z "${SPEECH_THERE}" ]]; then
  echo ""
  echo "Atlas can turn podcasts, sound files and microphone speech into text on this computer."
  echo "For this it needs a small speech model: Whisper tiny, about 75 MB, from Hugging Face (huggingface.co/Systran/faster-whisper-tiny, MIT licence)."
  read -r -p "Download the speech model now? [Y/n]: " SPEECH_ANSWER
  case "${SPEECH_ANSWER}" in [nN]*) ;; *) SPEECH_MODEL=1 ;; esac
fi
if [[ "${SPEECH_MODEL}" -eq 1 ]]; then INSTALL_ARGS+=(--speech-model); fi
node "${SCRIPT_DIR}/install_atlas.mjs" "${INSTALL_ARGS[@]}"

mkdir -p "${LOCAL_DIR}"
python3 - "${CONFIG_PATH}" "${PROFILE}" "${MODE}" "${ACTIVE_MODEL}" <<'PY'
import json, pathlib, sys
cfg_path, profile, mode, model = sys.argv[1:5]
p = pathlib.Path(cfg_path)
data = {}
if p.exists():
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        data = {}
data["hardwareProfile"] = profile
data["modelMode"] = mode
data["activeModel"] = model
p.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
PY

echo ""
echo "Saved Atlas setup to ${CONFIG_PATH}"
echo "Double-click 'Start Atlas.command' to launch Atlas on http://127.0.0.1:3001"
echo ""
