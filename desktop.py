"""Install optional DMS widget and login launcher for the stable Linux client."""
import json
import shutil
import subprocess
from pathlib import Path
from time import time_ns

home = Path.home()
here = Path(__file__).resolve().parent
dms = home / ".config/dms"
auto = home / ".config/autostart/ai.opencode.desktop.desktop"
widget = dms / "plugins/okayJarvis"
data = home / ".local/share/rune-opencode.stable/plugin-data/voice-dictation"
if not Path("/usr/bin/opencode").is_file() or not (dms / "settings.json").is_file():
    raise SystemExit("Requires DMS and /usr/bin/opencode")
if auto.exists() or widget.exists():
    raise SystemExit("Move existing OpenCode autostart and okayJarvis widget aside first")
data.mkdir(parents=True, exist_ok=True, mode=0o700)
for name in ("request", "status"):
    (data / name).touch()
auto.parent.mkdir(parents=True, exist_ok=True)
backup = dms / f"before-jarvis-{time_ns()}"
backup.mkdir()
print("Backup:", backup)
ctl = ["systemctl", "--user"]
subprocess.run(ctl + ["stop", "dms.service"], check=True)
try:
    settings = dms / "settings.json"
    plugins = dms / "plugin_settings.json"
    cfg = json.loads(settings.read_text())
    enabled = json.loads(plugins.read_text()) if plugins.exists() else {}
    items = cfg["barConfigs"][0]["rightWidgets"]
    if not any(x == "okayJarvis" or isinstance(x, dict) and x.get("id") == "okayJarvis" for x in items):
        items.insert(0, {"id": "okayJarvis", "enabled": True})
    enabled.setdefault("okayJarvis", {})["enabled"] = True
    for path in (settings, plugins):
        if path.exists():
            shutil.copy2(path, backup)
    shutil.copytree(here / "okayJarvis", widget)
    shutil.copy2(here / auto.name, auto)
    for path, obj in ((settings, cfg), (plugins, enabled)):
        temp = backup / (path.name + ".new")
        temp.write_text(json.dumps(obj, indent=2))
        temp.replace(path)
finally:
    subprocess.run(ctl + ["start", "dms.service"], check=True)
subprocess.run(ctl + ["daemon-reload"], check=True)
