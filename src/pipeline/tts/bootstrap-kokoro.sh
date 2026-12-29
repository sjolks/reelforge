#!/usr/bin/env bash
# Installs the local English voice: Python packages plus about 354 MB of model files.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
VENV_DIR="${VF_TTS_KOKORO_VENV:-$ROOT_DIR/.venv-kokoro}"
BASE_URL="https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"

[ -x "$VENV_DIR/bin/python" ] || python3 -m venv "$VENV_DIR"
"$VENV_DIR/bin/python" -m pip install --disable-pip-version-check "kokoro-onnx==0.7.0"
mkdir -p "$VENV_DIR/models"

fetch() {
  local name="$1" sha256="$2" target="$VENV_DIR/models/$1"
  if [ ! -f "$target" ]; then
    curl -fL --retry 3 -o "$target.part" "$BASE_URL/$name"
    if ! "$VENV_DIR/bin/python" -c 'import hashlib, sys; sys.exit(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest() != sys.argv[2])' "$target.part" "$sha256"; then
      rm -f "$target.part"
      echo "$name does not match its checksum; not installed" >&2
      exit 1
    fi
    mv "$target.part" "$target"
  fi
}
fetch kokoro-v1.0.onnx 7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5
fetch voices-v1.0.bin bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d

echo "Kokoro English voice ready: $VENV_DIR"
