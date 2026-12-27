"""Keyword listener for the OpenCode voice-dictation plugin.

Prints READY, START, "STOP <wav>", "SAVED <wav>" on stdout.
Reads "start", "stop" and "cancel" on stdin, and exits when stdin closes.
Audio stays in memory; a file is written only for a finished dictation.
A tiny voice detector runs all the time; Whisper only checks short snippets of speech.
"""
import collections
import fcntl
import os
import queue
import subprocess
import sys
import tempfile
import threading
import time
import wave

import numpy as np
import sherpa_onnx
from pywhispercpp.model import Model

import jarvis_phrases as phrases

RATE = 16000
CHUNK = RATE // 10
RECENT_CHUNKS = 35
ONSET_CHUNKS = 5
START_WINDOW = 25
STOP_WINDOW = 28
HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.path.join(HERE, "models")


def say(line):
    print(line, flush=True)


def make_vad():
    config = sherpa_onnx.VadModelConfig()
    config.silero_vad.model = os.path.join(MODELS, "silero_vad.onnx")
    config.silero_vad.threshold = 0.4
    config.silero_vad.min_speech_duration = 0.1
    config.silero_vad.min_silence_duration = 0.35
    config.sample_rate = RATE
    return sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=30)


class Checker:
    def __init__(self):
        self.whisper = Model(
            os.path.join(MODELS, "ggml-base-q5_1.bin"),
            n_threads=6,
            redirect_whispercpp_logs_to=os.devnull,
            print_progress=False,
            print_realtime=False,
        )

    def hear(self, chunks, prompt=""):
        audio = np.frombuffer(b"".join(chunks), dtype=np.int16).astype(np.float32) / 32768
        audio *= min(10.0, 0.3 / max(1e-4, float(np.abs(audio).max())))
        audio = np.concatenate([np.zeros(1600, np.float32), audio, np.zeros(4800, np.float32)])
        segments = self.whisper.transcribe(
            audio, language="en", audio_ctx=256, single_segment=True, no_context=True,
            temperature_inc=0.0, max_tokens=24, initial_prompt=prompt,
        )
        return " ".join(s.text for s in segments).strip()

    def is_start(self, chunks):
        return phrases.is_start(self.hear(chunks, phrases.PROMPT)) and phrases.sounds_like_start(self.hear(chunks))

    def is_stop(self, chunks):
        return phrases.is_stop(self.hear(chunks, phrases.PROMPT))


def save(chunks):
    fd, path = tempfile.mkstemp(prefix="dictation-", suffix=".wav")
    with os.fdopen(fd, "wb") as f, wave.open(f, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(b"".join(chunks))
    return path


def read_commands(commands):
    for line in sys.stdin:
        commands.put(line.strip())
    commands.put("quit")


def main():
    runtime = os.environ.get("XDG_RUNTIME_DIR", tempfile.gettempdir())
    lock = open(os.path.join(runtime, "jarvis-listener.lock"), "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        say("BUSY")
        return

    vad = make_vad()
    checker = Checker()
    commands = queue.Queue()
    threading.Thread(target=read_commands, args=(commands,), daemon=True).start()

    recent = collections.deque(maxlen=RECENT_CHUNKS)
    recording = None
    manual = False
    mic = None
    announced = False
    speaking = False
    spoken = 0
    checked = False
    try:
        while True:
            if mic is None:
                mic = subprocess.Popen(
                    ["parec", "--client-name=Jarvis", "--format=s16le", f"--rate={RATE}",
                     "--channels=1", "--latency-msec=50"],
                    stdout=subprocess.PIPE,
                )
            data = mic.stdout.read(CHUNK * 2)

            while not commands.empty():
                command = commands.get()
                if command == "quit":
                    return
                if command == "start" and recording is None:
                    recording = []
                    manual = True
                elif command == "stop" and recording is not None:
                    say(f"SAVED {save(recording)}")
                    recording = None
                elif command == "cancel":
                    recording = None

            if len(data) < CHUNK * 2:
                if announced:
                    say("WAIT")
                    announced = False
                mic.kill()
                mic.wait()
                mic = None
                time.sleep(2)
                continue
            if not announced:
                say("READY")
                announced = True

            recent.append(data)
            if recording is not None:
                recording.append(data)

            samples = np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768
            vad.accept_waveform(samples)
            while not vad.empty():
                vad.pop()
            was_speaking, speaking = speaking, vad.is_speech_detected()
            if speaking and not was_speaking:
                spoken = ONSET_CHUNKS
                checked = False
            elif speaking or was_speaking:
                spoken += 1
            ended = was_speaking and not speaking

            if recording is None:
                if not checked and (ended or (speaking and spoken >= START_WINDOW)):
                    checked = True
                    utterance = list(recent)[-spoken:]
                    if checker.is_start(utterance[:START_WINDOW]):
                        recording = utterance
                        manual = False
                        say("START")
            elif not manual and ended and checker.is_stop(list(recent)[-min(spoken, STOP_WINDOW):]):
                path = save(recording)
                recording = None
                say(f"STOP {path}")
    finally:
        if mic is not None:
            mic.kill()


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, BrokenPipeError):
        pass
