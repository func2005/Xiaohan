"""Build a stand-alone Windows runtime from the pinned distributions."""
import base64
import hashlib
from importlib import metadata
from pathlib import Path
import platform
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.request import urlopen
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
BASE = Path(sys.base_prefix)
SITE = Path(sys.prefix) / "Lib/site-packages"
NODE_LICENSE_SHA = "5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace"
LAUNCH = r"""@echo off
setlocal
cd /d "%~dp0" || exit /b 1
set "NODE_OPTIONS="
set "DB_PATH=%~dp0data\schedule.sqlite"
if not defined PORT set "PORT=4173"
echo Open http://127.0.0.1:%PORT% in your browser. Keep this window open.
"%~dp0node.exe" server.mjs
if errorlevel 1 pause
"""


def add_wheels(archive):
    for line in (ROOT / "requirements.txt").read_text().splitlines():
        name, version = line.split("==")
        dist = metadata.distribution(name)
        if dist.version != version or not dist.files:
            raise ValueError(f"Reinstall {line}")
        for entry in dist.files:
            # Use package records, never copy the surrounding environment.
            if ".." in entry.parts or entry.is_absolute() or entry.suffix == ".pyc":
                continue
            if entry.name in ("direct_url.json", "INSTALLER", "REQUESTED", "RECORD"):
                continue
            path = entry.locate().resolve()
            if not path.is_relative_to(SITE.resolve()) or not entry.hash:
                raise ValueError(f"Unexpected file: {entry}")
            data = path.read_bytes()
            digest = hashlib.new(entry.hash.mode, data).digest()
            if base64.urlsafe_b64encode(digest).decode().rstrip("=") != entry.hash.value:
                raise ValueError(f"Modified dependency: {entry}")
            archive.writestr(f"AutoSchedule/runtime/Lib/site-packages/{entry}", data)
            if entry.parts[0] == "numpy.libs" and entry.name.startswith("msvcp140-"):
                # The solver loads the shared runtime under its original DLL name.
                archive.writestr("AutoSchedule/runtime/msvcp140.dll", data)


def build(out, license_path=None):
    if platform.system() != "Windows" or platform.machine() != "AMD64" or sys.version_info[:2] != (3, 13):
        raise RuntimeError("Use Windows x64 and Python 3.13")
    node = Path(shutil.which("node.exe"))
    if subprocess.check_output([node, "-p", "process.version+' '+process.arch"], text=True).strip() != "v24.20.0 x64":
        raise RuntimeError("Use Node.js 24.20.0 x64 and its matching license")
    if license_path:
        license_text = Path(license_path).read_bytes()
    else:
        with urlopen("https://raw.githubusercontent.com/nodejs/node/v24.20.0/LICENSE", timeout=30) as response:
            license_text = response.read()
    license_text = license_text.replace(b"\r\n", b"\n")
    if hashlib.sha256(license_text).hexdigest() != NODE_LICENSE_SHA:
        raise ValueError("Unexpected Node.js license checksum")
    out.parent.mkdir(parents=True, exist_ok=True)
    if out.exists() or out.suffix.lower() != ".zip":
        raise ValueError("Use a new .zip filename")
    with TemporaryDirectory(dir=out.parent) as temp:
        pending = Path(temp) / "build.zip"
        with ZipFile(pending, "x", ZIP_DEFLATED, compresslevel=6) as z:
            z.writestr("AutoSchedule/Start-AutoSchedule.cmd", LAUNCH.replace("\n", "\r\n"))
            z.write(node, "AutoSchedule/node.exe")
            z.writestr("AutoSchedule/licenses/Node-LICENSE.txt", license_text)
            for project in ("vue", "@vue/runtime-dom", "@vue/runtime-core", "@vue/reactivity", "@vue/shared"):
                z.write(ROOT / "node_modules" / project / "LICENSE",
                        f"AutoSchedule/licenses/{project.split('/')[-1]}-LICENSE.txt")
            for file in ("README.md", "LICENSE", "requirements.txt", "server.mjs", "generation.mjs",
                         "week-templates.mjs", "demand-import.mjs", "solver/schedule_solver.py"):
                z.write(ROOT / file, f"AutoSchedule/{file}")
            for file in sorted((ROOT / "dist").rglob("*")):
                if file.is_file() and file.suffix in {".html", ".js", ".css"}:
                    z.write(file, f"AutoSchedule/{file.relative_to(ROOT).as_posix()}")
            for file in ("python.exe", "python313.dll", "python3.dll", "LICENSE.txt",
                         "vcruntime140.dll", "vcruntime140_1.dll"):
                z.write(BASE / file, f"AutoSchedule/runtime/{file}")
            z.writestr("AutoSchedule/runtime/python313._pth", "Lib\nDLLs\nLib/site-packages\n")
            for file in sorted((BASE / "DLLs").iterdir()):
                if file.suffix in (".dll", ".pyd") and not file.name.startswith(("_test", "_ctypes_test", "_tkinter", "tk86", "tcl86")):
                    z.write(file, f"AutoSchedule/runtime/DLLs/{file.name}")
            for file in sorted((BASE / "Lib").rglob("*.py")):
                rel = file.relative_to(BASE)
                if not set(rel.parts) & {"site-packages", "test", "tests", "idlelib", "tkinter", "ensurepip", "venv", "turtledemo"}:
                    z.write(file, f"AutoSchedule/runtime/{rel.as_posix()}")
            add_wheels(z)
            if "AutoSchedule/runtime/msvcp140.dll" not in z.namelist():
                raise RuntimeError("C++ runtime missing")
        pending.rename(out)


if __name__ == "__main__":
    build(Path(sys.argv[1]), *sys.argv[2:])
