# Jarvis for OpenCode Desktop

Unofficial Linux desktop plugin for the experimental Rune GUI API (contract 1.22).
Tested with OpenCode Desktop 2.6.7, niri, PipeWire with PulseAudio compatibility,
and Dux Modular Shell. This is a desktop extension, not a CLI plugin.

## Install

On Linux x86-64, install Python 3.13 with venv and pip, a C/C++ toolchain,
CMake, Git, curl, coreutils and PulseAudio utilities (`parec`). Use a regular
user account with default XDG paths. Review the scripts before running.

1. Download and unpack the release. In the extracted directory run `bash install.sh`.
   It downloads Python dependencies and about 240 MiB of checksum-verified models,
   builds whisper.cpp locally and installs into `~/.local/share/opencode-jarvis`
   and `~/.config/opencode/plugins/voice-dictation`. Keep this directory in place.
2. Open or relaunch OpenCode Desktop and review the microphone and process permissions.
3. Optional: `python3 desktop.py` installs the DMS widget on the first configured
   bar and enables `/usr/bin/opencode` at login. Requires the stable Rune client,
   DMS with `dms.service` running under user systemd, and default config paths.
   It backs up DMS settings and restarts the shell. No PC reboot needed.

## Use

- Click the microphone or press Ctrl+Alt+D to start and stop editable dictation.
- Use the waveform or Jarvis bar button to enable the microphone. The choice
  persists. `on` means listening, `rec` recording, `…` starting and `?` no recent
  status. Status may lag several seconds. Clicking while closed starts OpenCode.
- Say **Okay Jarvis**, pause briefly, dictate in English or German, then pause
  and say **Jarvis over**. Each voice request opens a fresh draft and sends
  automatically. English trigger phrases work best. Keep one OpenCode window
  open and avoid changing focus or typing while a prompt is being submitted.
  Automatic send requires niri and the Wayland virtual keyboard protocol.
- Choose a model in OpenCode. Inference costs and account limits still apply.
  No API credentials, model files or account settings are bundled.

## Privacy and limitations

Wake detection and transcription use local CPU models. The listener keeps a
rolling memory buffer and writes a temporary WAV for completed recordings.
An abnormal exit can leave temporary files. Submitted text and tool context
go to the selected provider. Spoken commands have the same permissions as typed
prompts. Nearby voices or playback can trigger a send; disable listening in
untrusted environments. The app checks the active draft before calling a
virtual Enter helper, but focus can still change in between. Recognition and
keyword removal are imperfect, especially with accented or continuous speech.

Run `python3 -B test.py`, `node --check voice-dictation/init.js` and
`bash -n install.sh` for offline checks. The installer substitutes the
`@VOICE_DIR@` placeholder; copying the source plugin alone will not work.

To uninstall, disable the listener, remove the widget through DMS, quit
OpenCode, and remove only the installed plugin and runtime directories above.
If installed, remove `~/.config/dms/plugins/okayJarvis` and
`~/.config/autostart/ai.opencode.desktop.desktop`. Backups of DMS JSON are
under `~/.config/dms/before-jarvis-*`.

Dependencies: [whisper.cpp](https://github.com/ggml-org/whisper.cpp),
[pywhispercpp](https://github.com/absadiki/pywhispercpp),
[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx),
[Silero VAD](https://github.com/snakers4/silero-vad), and NumPy.
Dependencies and models are downloaded separately under their respective terms.
