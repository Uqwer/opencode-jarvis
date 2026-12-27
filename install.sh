#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
base="$HOME/.local/share/opencode-jarvis"
plugin="$HOME/.config/opencode/plugins/voice-dictation"
for cmd in git cmake curl python3 parec sha256sum; do command -v "$cmd" >/dev/null; done
if [[ -e "$plugin" ]]; then echo "Move the existing $plugin aside first." >&2; exit 1; fi
mkdir -p "$base/models" "$(dirname "$plugin")"
cp voice/*.py "$base/"
python3 -m venv "$base/jarvis-venv"
"$base/jarvis-venv/bin/python" -m pip install numpy==2.5.5 pywhispercpp==1.5.3 sherpa-onnx==2.0.4
repo="$base/whisper.cpp"
rev=c331e9ca30b539cb5104150cabd654b6d6cd011c
git init -q "$repo"
git -C "$repo" fetch --depth=1 https://github.com/ggml-org/whisper.cpp.git "$rev"
git -C "$repo" checkout --detach "$rev"
cmake -S "$repo" -B "$repo/build" -DCMAKE_BUILD_TYPE=Release -DWHISPER_BUILD_TESTS=OFF
cmake --build "$repo/build" --target whisper-cli -j4
(
cd "$base/models"
while read -r hash file url; do
  if [[ ! -f "$file" ]] || ! echo "$hash  $file" | sha256sum -c --status; then
    curl --retry 3 -fLsS "$url" -o "$file.part"
    echo "$hash  $file.part" | sha256sum -c -
    mv "$file.part" "$file"
  fi
done <<'MODELS'
422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898 ggml-base-q5_1.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin
ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb ggml-small-q5_1.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin
29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf ggml-silero-v5.1.2.bin https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin
9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6 silero_vad.onnx https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx
MODELS
)
python3 - "$base" "$plugin" <<'PY'
import json,sys,shutil,pathlib
dest=pathlib.Path(sys.argv[2])
shutil.copytree("voice-dictation",dest)
f=dest/"init.js"
f.write_text(f.read_text().replace("@VOICE_DIR@",json.dumps(sys.argv[1])[1:-1]))
PY
echo "Open OpenCode Desktop and review the Voice Dictation permissions."
