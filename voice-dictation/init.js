// Voice Dictation: a microphone button in the OpenCode Desktop composer.
// Records while active (through the host's supervised microphone capture),
// transcribes locally with whisper.cpp and inserts the text at the caret.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

module.exports = plugin.defineWindow((ctx) => {
  const Audio = ctx.GetService("Audio");
  const Composer = ctx.GetService("Composer");
  const Process = ctx.GetService("Process");
  const App = ctx.GetService("App");
  const Toast = ctx.GetService("Toast");
  const Store = ctx.GetService("Store");
  const Tabs = ctx.GetService("Tabs");
  let draft = null;
  function inDraft() {
    return draft && Tabs.List().some(t => t.active && t.id === draft && !t.sessionId);
  }

  const options = ctx.options || {};
  const WHISPER_BIN =
    options.whisperBin ||
    "@VOICE_DIR@/whisper.cpp/build/bin/whisper-cli";
  const MODEL =
    options.model ||
    "@VOICE_DIR@/models/ggml-small-q5_1.bin";
  const VAD_MODEL =
    options.vadModel ||
    "@VOICE_DIR@/models/ggml-silero-v5.1.2.bin";
  const LISTENER_PYTHON = "@VOICE_DIR@/jarvis-venv/bin/python";
  const LISTENER = "@VOICE_DIR@/jarvis_listener.py";
  const PRESS_ENTER = "@VOICE_DIR@/press_enter.py";
  const LANGUAGE = options.language || "auto";
  const THREADS = String(options.threads || 12);
  const SAMPLE_RATE = 16000;
  const MAX_SECONDS = 300;
  const TITLE = "Voice Dictation";

  const changed = ctx.CreateSignal();

  // idle -> starting -> recording -> transcribing -> idle
  let state = "idle";
  let capture = null;
  let runId = 0;
  let startedAt = 0;
  let elapsed = 0;

  // "Okay Jarvis" / "Jarvis over": while on, the listener owns the microphone and
  // also records, so the first words after the keyword aren't lost.
  const wake = Store.Value("wake", false);
  let listener = null;
  let listenerReady = false;
  let viaListener = false;

  // The composer's cache ignores toolbar slots, but does follow ghost text:
  // changing the status text is what makes the button redraw.
  function redraw() {
    changed.Fire();
    if (state === "recording") {
      Composer.SetGhostText(`Listening… ${clock(elapsed)}`, { kind: "status" });
    } else if (state === "transcribing") {
      Composer.SetGhostText("Transcribing…", { kind: "status" });
    } else {
      // Set first: clearing nothing wouldn't refresh the composer.
      Composer.SetGhostText("…", { kind: "status" });
      Composer.ClearGhostText();
    }
  }

  function setState(next) {
    if (state === next) return;
    state = next;
    redraw();
  }

  function clock(seconds) {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function cleanTranscript(raw) {
    return String(raw || "")
      .replace(/\r/g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !/^\[[A-Z_ ]+\]$/.test(line) && !/^\(.*\)$/.test(line))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function stripKeywords(text, endedByVoice) {
    const name = "(?:j|dsch|tsch|ch|sh)[aeäu]r?[vw][aeiu]s+";
    const end = new RegExp(`(?:\\W*\\b${name}\\W+[\\wäöüß]{2,6})+\\W*$`, "i");
    let body = text.replace(new RegExp(`^\\W*(?:o\\W?k\\w*\\W+)?${name}\\b\\W*`, "i"), "");
    const punctuation = (hit) => (hit.match(/^[.!?]/) || [""])[0];
    if (end.test(body)) {
      body = body.replace(end, punctuation);
    } else if (endedByVoice) {
      // "Jarvis over" was said, but came out as something like "War bis uber".
      body = body.replace(/\W*[\wäöüß]+\W+(?:[\wäöüß]+\W+)?[oaäöuü][bvwf]\w{1,3}\W*$/i, punctuation);
    }
    body = body.trim();
    return body.charAt(0).toUpperCase() + body.slice(1);
  }

  // Uses the app's own Enter handling, so model, attachments and queueing behave as usual.
  async function send(text) {
    await task.wait(0.15);
    if (inDraft() && Composer.Focused() && Composer.Text() === text) {
      const out = await Process.RunAsync({ program: "python3", args: [PRESS_ENTER], timeout: 10 });
      if (out.ok) return;
      console.error("voice-dictation: send failed", out.error || out.stderr);
    }
    Toast.Info(TITLE, "Couldn't send automatically. Press Enter to send.");
  }

  function insertTranscript(text, trailing) {
    if (!text) return;
    let prefix = "";
    try {
      const current = Composer.Text() || "";
      if (current.length > 0) {
        const sel = Composer.Selection();
        const before =
          sel && typeof sel.start === "number" ? current.slice(0, sel.start) : current;
        if (before.length > 0 && !/\s$/.test(before)) prefix = " ";
      }
      Composer.InsertText(prefix + text + trailing);
      Composer.Focus();
    } catch (err) {
      console.error("voice-dictation: insert failed", err);
    }
  }

  async function ticker(id) {
    while (id === runId && state === "recording") {
      const sec = Math.min(MAX_SECONDS, Math.floor((Date.now() - startedAt) / 1000));
      if (sec !== elapsed) {
        elapsed = sec;
        redraw();
      }
      if (sec >= MAX_SECONDS) {
        await stop();
        return;
      }
      await task.wait(0.25);
    }
  }

  function beginRecording(fromListener) {
    viaListener = fromListener;
    startedAt = Date.now();
    elapsed = 0;
    setState("recording");
    try { Composer.Focus(); } catch (err) {}
    task.spawn(ticker, runId);
  }

  async function start() {
    draft = null;
    const id = ++runId;
    if (listener && listenerReady) {
      listener.Write("start\n");
      beginRecording(true);
      return;
    }

    elapsed = 0;
    setState("starting");

    let handle = null;
    try {
      handle = await Audio.StartCaptureAsync({
        sampleRate: SAMPLE_RATE,
        channels: 1,
        format: "wav",
        maxSeconds: MAX_SECONDS,
      });
    } catch (err) {
      console.error("voice-dictation: capture failed", err);
      handle = null;
    }

    if (id !== runId) {
      if (handle) {
        try { handle.Cancel(); } catch (err) {}
      }
      return;
    }
    if (!handle) {
      setState("idle");
      Toast.Error(TITLE, "Microphone unavailable. Check that a microphone is connected and allowed.");
      return;
    }

    capture = handle;
    beginRecording(false);
  }

  async function stop() {
    if (state !== "recording") return;
    if (viaListener) {
      // The listener answers with "SAVED <path>".
      runId++;
      setState("transcribing");
      if (!listener || !listener.Write("stop\n")) setState("idle");
      return;
    }
    if (!capture) return;
    const id = ++runId;
    const handle = capture;
    capture = null;
    setState("transcribing");

    let bytes = null;
    try {
      bytes = await handle.StopAsync();
    } catch (err) {
      console.error("voice-dictation: stop failed", err);
    }
    if (id !== runId) return;

    if (!bytes || bytes.length < 44) {
      setState("idle");
      Toast.Info(TITLE, "Didn't catch anything. Try again a little closer to the microphone.");
      return;
    }

    const name = `dictation-${Date.now()}-${id}.wav`;
    try {
      const written = await App.WriteDataFileAsync(name, bytes, { temp: true });
      if (!written || !written.ok) {
        throw new Error((written && written.error) || "could not write recording");
      }
      await transcribe(`${App.TempDir()}/${name}`, id, null);
    } catch (err) {
      fail(String((err && err.message) || err), id);
    }
    try { await App.DeleteDataFileAsync(name, { temp: true }); } catch (err) {}
  }

  function fail(detail, id) {
    console.error("voice-dictation: transcription failed", detail);
    Toast.Error(TITLE, `Transcription failed: ${detail.slice(0, 160)}`);
    if (id === runId) setState("idle");
  }

  async function transcribe(wavPath, id, keywords) {
    const out = await Process.RunAsync({
      program: WHISPER_BIN,
      args: [
        "-m", MODEL,
        "-f", wavPath,
        "-l", LANGUAGE,
        "-t", THREADS,
        "-bs", "1",
        "-bo", "1",
        "-nt",
        "-np",
        "--vad",
        "-vm", VAD_MODEL,
        ...(keywords ? ["--prompt", "Okay Jarvis. Jarvis over."] : []),
      ],
      timeout: 180,
    });
    if (id !== runId) return;
    if (!out.ok) {
      const detail = (out.error || out.stderr || "").trim().split("\n").slice(-2).join(" ");
      fail(detail || `whisper exited with ${out.code}`, id);
      return;
    }
    // Clear the status before inserting, so the edit and the idle button draw together.
    setState("idle");
    const heard = cleanTranscript(out.stdout);
    const text = keywords ? stripKeywords(heard, keywords.endedByVoice) : heard;
    if (text) {
      const sending = Boolean(draft && keywords && keywords.endedByVoice);
      if (draft && (!inDraft() || Composer.Text())) {
        Toast.Info(TITLE, "Draft changed. Voice prompt discarded.");
        return;
      }
      insertTranscript(text, sending ? "" : " ");
      if (sending) await send(text);
    } else {
      Toast.Info(TITLE, "Didn't catch anything. Try again a little closer to the microphone.");
    }
  }

  async function transcribeSaved(path, endedByVoice) {
    const id = ++runId;
    setState("transcribing");
    try {
      await transcribe(path, id, { endedByVoice });
    } catch (err) {
      fail(String((err && err.message) || err), id);
    }
    try { await Process.RunAsync({ program: "rm", args: ["-f", "--", path] }); } catch (err) {}
  }

  function onListenerLine(line) {
    if (line === "WAIT") {
      listenerReady = false;
      redraw();
    } else if (line === "READY") {
      listenerReady = true;
      redraw();
    } else if (line === "START") {
      if (state === "idle") {
        runId++;
        // A new chat tab per voice prompt; the text goes into its fresh draft.
        const before = Tabs.List();
        const current = before.find(t => t.active);
        draft = Tabs.Open(current ? {directory: current.directory, server: current.server} : {});
        if (!draft || before.some(t => t.id === draft)) {
          draft = null;
          console.error("voice-dictation: could not open a new chat tab");
          Toast.Error(TITLE, "Couldn't open a new chat tab.");
          listener.Write("cancel\n");
          return;
        }
        beginRecording(true);
      } else {
        listener.Write("cancel\n");
      }
    } else if (line.startsWith("STOP ")) {
      task.spawn(transcribeSaved, line.slice(5), true);
    } else if (line.startsWith("SAVED ")) {
      task.spawn(transcribeSaved, line.slice(6), false);
    } else if (line === "BUSY") {
      Toast.Info(TITLE, "\"Okay Jarvis\" is already listening in another window.");
    }
  }

  function startListener() {
    if (listener) return;
    const handle = Process.Spawn({
      program: LISTENER_PYTHON,
      args: ["-u", LISTENER],
      keepStdin: true,
    });
    listener = handle;
    let errors = "";
    handle.Output.Connect((stream, chunk) => {
      if (handle !== listener) return;
      if (stream === "stderr") {
        errors = (errors + chunk).slice(-400);
        return;
      }
      for (const line of chunk.split("\n")) {
        if (line.trim()) onListenerLine(line.trim());
      }
    });
    handle.Exited.Connect((exit) => {
      if (handle !== listener) return;
      listener = null;
      listenerReady = false;
      if (viaListener && (state === "recording" || state === "transcribing")) {
        runId++;
        state = "idle";
      }
      redraw();
      if (exit.error || exit.code) {
        console.error("voice-dictation: listener stopped", exit.error || errors);
        Toast.Error(TITLE, "The \"Okay Jarvis\" listener stopped. Turn it off and on again.");
      }
    });
    redraw();
  }

  function stopListener() {
    const handle = listener;
    listener = null;
    listenerReady = false;
    if (viaListener && state === "recording") {
      runId++;
      state = "idle";
    }
    if (handle) handle.Kill();
    redraw();
  }

  function applyWake() {
    if (wake.Get()) startListener();
    else stopListener();
  }

  function toggleWake() {
    if (wake.Get() && !listener) startListener();
    else wake.Set(!wake.Get());
  }

  async function toggle() {
    if (state === "idle") {
      await start();
    } else if (state === "starting") {
      // Cancel a pending start.
      runId++;
      setState("idle");
    } else if (state === "recording") {
      await stop();
    }
  }

  let disposed = false;
  async function syncBar() {
    let last = "", published = 0, seen = "";
    while (!disposed) {
      try {
        const request = await App.ReadDataFileAsync("request");
        if (request && request !== seen) {
          seen = request;
          await App.DeleteDataFileAsync("request");
          const [time, action] = request.trim().split(" ");
          if (Math.abs(Date.now() - Number(time)) < 20000) {
            if (action === "off") wake.Set(false);
            if (action === "on" && !listener) toggleWake();
          }
        }
        const mode = !listener ? "off" : !listenerReady ? "…" :
          state === "recording" ? "rec" : "on";
        if (mode !== last || Date.now() - published >= 2500) {
          const result = await App.WriteDataFileAsync("status", `${Date.now()} ${mode}`);
          if (result.ok) { last = mode; published = Date.now(); }
        }
      } catch (e) { console.error("Jarvis bar:", e); }
      await task.wait(0.5);
    }
  }
  task.spawn(syncBar);
  ctx.Disposing.Connect(() => {
    disposed = true;
    runId++;
    if (capture) {
      try { capture.Cancel(); } catch (err) {}
      capture = null;
    }
  });

  wake.Changed.Connect(applyWake);
  if (wake.Get()) startListener();

  ctx.AddCommand({
    id: "wake",
    title: "Dictate: Turn \"Okay Jarvis\" on/off",
    description: "Listen for \"Okay Jarvis\" to start dictating and \"Jarvis over\" to send",
    group: "Prompt",
    section: "prompt",
    keywords: "voice microphone keyword wake word jarvis listen",
    run: () => toggleWake(),
  });

  ctx.AddCommand({
    id: "toggle",
    title: "Dictate: Start/stop voice input",
    description: "Record from the microphone and insert the local transcription into the prompt",
    group: "Prompt",
    section: "prompt",
    keywords: "voice microphone speech to text stt dictation whisper transcribe",
    bind: "mod+alt+d",
    editable: true,
    enabled: () => state === "idle" || state === "starting" || state === "recording",
    run: () => toggle(),
  });

  ctx.AddSlot({
    id: "mic",
    at: "composer.toolbar",
    order: 50,
    render: (view, props) =>
      view.Memo("mic", `${changed.Version()}:${state}:${elapsed}:${wake.Version()}`, () => {
        const recording = state === "recording";
        const starting = state === "starting";
        const transcribing = state === "transcribing";
        const busy = starting || transcribing;

        const button = ui.iconButton({
          key: "dictation-button",
          icon: recording ? "stop" : "mic",
          label: recording ? "Stop dictation" : "Dictate",
          help: recording
            ? "Stop dictation"
            : starting
              ? "Starting microphone…"
              : transcribing
                ? "Transcribing…"
                : "Dictate",
          keybind: "voice-dictation.toggle",
          size: "small",
          variant: "ghost",
          pressed: recording,
          disabled: busy,
          color: recording ? "status-danger" : undefined,
          onPress: view.Handler(() => toggle()),
        });

        const wakeButton = ui.iconButton({
          key: "wake-button",
          icon: "ear",
          label: "Okay Jarvis",
          help: !listener
            ? "Turn on \"Okay Jarvis\""
            : listenerReady
              ? "Listening for \"Okay Jarvis\". Click to turn off"
              : "Starting \"Okay Jarvis\"…",
          size: "small",
          variant: "ghost",
          pressed: Boolean(listener),
          color: listenerReady ? "status-success" : undefined,
          onPress: view.Handler(() => toggleWake()),
        });

        const parts = [];
        if (recording) {
          parts.push(
            ui.box({
              key: "dot",
              w: 8,
              h: 8,
              radius: 4,
              fill: "status-danger",
              loop: "blink:1.2:0.25",
            })
          );
          parts.push(
            ui.text(clock(elapsed), {
              key: "clock",
              size: 12,
              color: "status-danger",
              weight: "medium",
            })
          );
          parts.push(button);
        } else if (transcribing) {
          parts.push(ui.loader({ key: "loader", size: 14 }));
          parts.push(ui.text("Transcribing…", { key: "label", size: 12, color: "text-weak" }));
        } else {
          parts.push(wakeButton);
          parts.push(button);
        }

        return ui.row(
          { key: "dictation", grow: 1000, mr: 4, justify: "end", align: "center", gap: 6 },
          parts
        );
      }),
  });
});
