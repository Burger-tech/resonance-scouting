"""User-initiated updates of the setup app from the desktop channel only."""
from __future__ import annotations

import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request

from runtime import HIDDEN, SetupError, WINDOWS, windows_dir

BASE = 'https://scout.chatfieldrobotics.org/downloads/'
WIN = 'Resonance-Setup-Windows-x64.exe'
LINUX = 'Resonance-Setup-Linux-x86_64'
ARCH = 'Resonance-Setup-Arch-x86_64.pkg.tar.zst'
DEB = 'Resonance-Setup-Debian-amd64.deb'
LIMIT = 128 * 1024 * 1024


def package():
    if WINDOWS:
        return WIN
    if Path(sys.executable).resolve() == Path('/usr/bin/resonance-setup'):
        return ARCH if Path('/var/lib/pacman/local').is_dir() else DEB
    return LINUX


def version_number(value):
    if not re.fullmatch(r'[0-9]{1,8}\.[0-9]{1,8}\.[0-9]{1,8}', value):
        raise SetupError('The desktop release version is invalid.')
    return tuple(map(int, value.split('.')))


def install_launcher(version, env):
    """Keep a stable user application beside the runner, not a shortcut into Downloads."""
    if not getattr(sys, 'frozen', False) or package() in (ARCH, DEB):
        return  # Managed by the system package manager.
    data = Path(os.environ['LOCALAPPDATA']) if WINDOWS else Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share')
    directory = data / 'Resonance' / 'Desktop'
    directory.mkdir(parents=True, exist_ok=True)
    marker = directory / 'VERSION'
    target = directory / (WIN if WINDOWS else LINUX)
    source = Path(sys.executable).resolve()
    if marker.exists() and version_number(marker.read_text().strip()) > version_number(version):
        return
    if target != source:
        if target.exists() and not marker.is_file():
            raise SetupError('The desktop application path is occupied.')
        if not target.exists() or marker.read_text().strip() != version:
            with tempfile.TemporaryDirectory(dir=directory) as tmp:
                copy = Path(tmp) / target.name
                shutil.copyfile(source, copy)
                copy.chmod(0o755)
                os.replace(copy, target)
    marker.write_text(version + '\n', encoding='ascii')
    if WINDOWS:
        menu = Path(os.environ['APPDATA']) / 'Microsoft/Windows/Start Menu/Programs/Resonance Scouting.lnk'
        if not menu.exists():
            command = ("$ErrorActionPreference='Stop'; $link=(New-Object -ComObject WScript.Shell).CreateShortcut($env:RS_LINK); "
                       "$link.TargetPath=$env:RS_EXE; $link.Save()")
            subprocess.run([str(windows_dir() / 'WindowsPowerShell/v1.0/powershell.exe'), '-NoProfile', '-NonInteractive',
                            '-Command', command], env=dict(env, RS_LINK=str(menu), RS_EXE=str(target)), creationflags=HIDDEN,
                           capture_output=True, check=True, timeout=15)
    else:
        menu = data / 'applications/resonance-setup.desktop'
        if not menu.exists() and not Path('/usr/share/applications/resonance-setup.desktop').exists():
            menu.parent.mkdir(parents=True, exist_ok=True)
            # freedesktop Exec field, not a shell: escape reserved characters twice for string parsing.
            if any(ord(c) < 32 for c in str(target)):
                raise SetupError('Invalid application directory.')
            path = ''.join(('\\' + c if c in '\\"$`' else c) for c in str(target)).replace('\\', '\\\\').replace('%', '%%')
            menu.write_text('[Desktop Entry]\nType=Application\nName=Resonance Scouting\n'
                            f'Exec="{path}"\nTerminal=false\nCategories=Utility;\n', encoding='utf-8')


def request(name):
    url = BASE + name
    req = urllib.request.Request(url, headers={'Cache-Control': 'no-cache', 'User-Agent': 'Resonance-Setup'})
    response = urllib.request.urlopen(req, timeout=20)
    if response.geturl() != url or response.status != 200:
        response.close()
        raise SetupError('Unexpected response from the desktop download site.')
    return response


def latest(current):
    with request('VERSION') as response:
        raw = response.read(128)
    version = raw.decode('ascii').strip()
    if version_number(version) <= version_number(current):
        return None
    name = package()
    with request('SHA256SUMS') as response:
        entries = response.read(8192).decode('ascii')
    hashes = {file: digest for digest, file in re.findall(r'^([a-f0-9]{64})  (\S+)$', entries, re.M)}
    if hashes.get('VERSION') != hashlib.sha256(raw).hexdigest() or name not in hashes:
        raise SetupError('The release and checksums do not match. Try again after deployment finishes.')
    return version, name, hashes[name]


def download(name, digest, folder, progress):
    """Use a private, fresh folder and never expose a partial download as an installer."""
    if name not in (WIN, LINUX, DEB, ARCH):
        raise SetupError('Unknown package.')
    folder.mkdir(parents=True, exist_ok=True)
    path = Path(tempfile.mkdtemp(prefix='Resonance-update-', dir=folder)) / name
    hashed = hashlib.sha256()
    try:
        with request(name) as src, path.open('xb') as dest:
            total = int(src.headers.get('Content-Length', 0))
            while data := src.read(256 * 1024):
                if dest.tell() + len(data) > LIMIT:
                    raise SetupError('Unexpected update size.')
                dest.write(data)
                hashed.update(data)
                progress(dest.tell(), total)
            if not dest.tell() or hashed.hexdigest() != digest:
                raise SetupError('Checksum verification failed. Your installed version has not changed.')
    except Exception:
        path.unlink(missing_ok=True)
        path.parent.rmdir()
        raise
    return path


# Windows locks a running .exe (including the PyInstaller bootloader). Wait
# for it to close, recheck the staged bytes, then replace in one operation.
# Only fixed code goes in the command; folder names are data, not PowerShell.
_SWAP = r'''
$ErrorActionPreference = 'Stop'
$src = $env:RS_UPDATE_FILE
$dest = $env:RS_UPDATE_TARGET
try {
  if ((Get-FileHash -LiteralPath $src -Algorithm SHA256).Hash -ne $env:RS_UPDATE_HASH) { throw 'Bad checksum' }
  $backup = $src + '.previous'
  for ($n = 0; $n -lt 60; $n++) {
    try { [IO.File]::Replace($src, $dest, $backup); break }
    catch [IO.IOException] { Start-Sleep -Milliseconds 250 }
  }
  if (Test-Path -LiteralPath $src) { throw 'Application busy' }
  try { Start-Process -FilePath $dest }
  catch { [IO.File]::Replace($backup, $dest, $src); throw }
  [IO.File]::Delete($backup)
  [IO.Directory]::Delete([IO.Path]::GetDirectoryName($src))
} catch {
  Add-Type -AssemblyName System.Windows.Forms
  [Windows.Forms.MessageBox]::Show('Could not complete the update. Close all copies of Resonance Setup and try again.', 'Resonance Setup')
}
'''


def apply(path, digest, env):
    if not getattr(sys, 'frozen', False) or path.name != package():
        raise SetupError('Use a packaged copy of Resonance Setup to update the app.')
    target = Path(sys.executable).resolve()
    if path.name in (DEB, ARCH):
        try:
            subprocess.run(['xdg-open', str(path)], env=env, check=True, timeout=30)
        except (OSError, subprocess.SubprocessError):
            raise SetupError(f'Open the verified package with your software manager: {path}') from None
        return 'Finish the update in your software manager. Reopen Resonance Setup afterwards.'
    if WINDOWS:
        powershell = windows_dir() / 'WindowsPowerShell/v1.0/powershell.exe'
        subprocess.Popen([str(powershell), '-NoProfile', '-NonInteractive', '-Command', _SWAP], creationflags=HIDDEN,
                         env=dict(env, RS_UPDATE_FILE=str(path), RS_UPDATE_TARGET=str(target), RS_UPDATE_HASH=digest),
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        path.chmod(0o755)
        previous = path.parent / 'previous'
        os.link(target, previous)
        os.replace(path, target)
        try:
            subprocess.Popen([str(target)], env=env)
        except OSError:
            os.replace(previous, target)
            raise SetupError('Could not start the update. The previous version has been restored.') from None
        previous.unlink()
        path.parent.rmdir()
    return None  # leave this process so the replacement can start
