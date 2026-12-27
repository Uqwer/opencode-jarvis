"""Presses Enter in the OpenCode window (niri), then gives focus back to the previous window.

Exits with 1, without pressing anything, when the OpenCode window can't be focused.
"""
import array
import json
import os
import socket
import struct
import subprocess
import sys
import tempfile
import time

APP_ID = "ai.opencode.desktop"
KEY_ENTER = 28


def niri(*args):
    return subprocess.run(["niri", "msg", *args], capture_output=True, text=True, timeout=3, check=True).stdout


def focused():
    return json.loads(niri("-j", "focused-window")) or {}


def focus(window_id):
    niri("action", "focus-window", "--id", str(window_id))
    for _ in range(20):
        if focused().get("id") == window_id:
            return True
        time.sleep(0.025)
    return False


class Keyboard:
    """A minimal zwp_virtual_keyboard_v1 client."""

    KEYMAP = (
        b'xkb_keymap { xkb_keycodes { include "evdev+aliases(qwerty)" }; xkb_types { include "complete" }; '
        b'xkb_compat { include "complete" }; xkb_symbols { include "pc+us+inet(evdev)" }; };\0'
    )

    def __init__(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(3)
        self.sock.connect(os.path.join(os.environ["XDG_RUNTIME_DIR"], os.environ["WAYLAND_DISPLAY"]))
        self.globals = {}
        self.send(1, 1, struct.pack("=I", 2))
        self.sync(3)
        self.bind("wl_seat", 4)
        self.bind("zwp_virtual_keyboard_manager_v1", 5)
        self.send(5, 0, struct.pack("=II", 4, 6))
        with tempfile.TemporaryFile() as f:
            f.write(self.KEYMAP)
            f.flush()
            self.send(6, 0, struct.pack("=II", 1, len(self.KEYMAP)), f.fileno())
            self.sync(7)

    def send(self, obj, opcode, data=b"", fd=None):
        message = struct.pack("=II", obj, ((8 + len(data)) << 16) | opcode) + data
        fds = [] if fd is None else [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", [fd]))]
        self.sock.sendmsg([message], fds)

    def sync(self, callback):
        self.send(1, 0, struct.pack("=I", callback))
        buf = b""
        while True:
            data = self.sock.recv(65536)
            if not data:
                raise OSError("Wayland connection closed")
            buf += data
            while len(buf) >= 8:
                obj, word = struct.unpack("=II", buf[:8])
                size, opcode = word >> 16, word & 0xFFFF
                if len(buf) < size:
                    break
                body, buf = buf[8:size], buf[size:]
                if obj == 1 and opcode == 0:
                    raise OSError(f"Wayland error {body!r}")
                if obj == 2 and opcode == 0:
                    name, length = struct.unpack("=II", body[:8])
                    self.globals[body[8:7 + length].decode()] = name
                if obj == callback:
                    return

    def bind(self, interface, new_id):
        raw = interface.encode() + b"\0"
        padded = raw + b"\0" * (-len(raw) % 4)
        self.send(2, 0, struct.pack("=II", self.globals[interface], len(raw)) + padded + struct.pack("=II", 1, new_id))

    def tap(self, key):
        for pressed in (1, 0):
            self.send(6, 1, struct.pack("=III", int(time.time() * 1000) & 0xFFFFFFFF, key, pressed))
            time.sleep(0.03)
        self.sync(8)


def main():
    before = focused()
    keyboard = Keyboard()
    if before.get("app_id") != APP_ID:
        windows = [w for w in json.loads(niri("-j", "windows")) if w["app_id"] == APP_ID]
        if len(windows) != 1 or not focus(windows[0]["id"]):
            sys.exit("OpenCode window could not be focused")
        time.sleep(0.15)
    if focused().get("app_id") != APP_ID:
        sys.exit("OpenCode is not focused")
    keyboard.tap(KEY_ENTER)
    time.sleep(0.1)
    if before.get("id") is not None and before.get("app_id") != APP_ID:
        focus(before["id"])


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, subprocess.SubprocessError) as err:
        sys.exit(str(err))
