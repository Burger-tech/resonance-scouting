"""Build the app and its installers on the target OS (x86-64). No team data in artifacts.

Windows: dist/Resonance (the app) and Resonance-Setup-Windows-x64.exe (its installer, made with Inno Setup 6).
Linux: a portable single file, and Debian and Arch packages of the app folder.
"""
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile

from connect import FILES, ROOT, WINDOWS, resource

HERE = Path(__file__).resolve().parent
DIST = HERE / 'dist'
VERSION = (HERE / 'VERSION').read_text(encoding='ascii').strip()


def version_resource(path):
    """What Windows shows under the file's Properties and in Task Manager."""
    numbers = tuple(map(int, VERSION.split('.'))) + (0,)
    strings = {'CompanyName': 'Resonance Scouting', 'FileDescription': 'Resonance Desktop', 'FileVersion': VERSION,
               'ProductName': 'Resonance Desktop', 'ProductVersion': VERSION, 'OriginalFilename': 'Resonance.exe'}
    table = ', '.join(f'StringStruct({k!r}, {v!r})' for k, v in strings.items())
    path.write_text(f"VSVersionInfo(ffi=FixedFileInfo(filevers={numbers}, prodvers={numbers}), kids=[StringFileInfo([StringTable('040904B0', [{table}])]), "
                    "VarFileInfo([VarStruct('Translation', [1033, 1200])])])", encoding='utf-8')


def package(name, kind, work, resources):
    subprocess.run([sys.executable, '-m', 'PyInstaller', '--noconfirm', kind, '--noupx', '--distpath', str(DIST),
                    '--specpath', work, '--workpath', work, '--paths', str(ROOT), '--name', name, *resources, str(HERE / 'main.py')], check=True)


def inno_setup():
    folders = [os.environ.get(k) for k in ('ProgramFiles(x86)', 'ProgramFiles')] + [os.path.join(os.environ.get('LOCALAPPDATA', ''), 'Programs')]
    for path in [shutil.which('iscc'), *(Path(f) / 'Inno Setup 6/ISCC.exe' for f in folders if f)]:
        if path and Path(path).is_file():
            return str(path)
    raise SystemExit('Install Inno Setup 6 (choco install innosetup, or winget install JRSoftware.InnoSetup).')


def build():
    if platform.machine().lower() not in ('amd64', 'x86_64'):
        raise SystemExit('Build on an x86-64 host.')
    compiler = inno_setup() if WINDOWS else None
    resources = ['--add-data', f'{HERE / "VERSION"}:.']
    resources += ['--add-data', f'{HERE.parent / "web/public/apple-touch-icon.png"}:.']
    with tempfile.TemporaryDirectory() as work:
        for f in FILES:
            # Windows checkouts can have CRLF. The same Bash script runs in WSL.
            copy = Path(work) / f
            copy.write_bytes(resource(f).read_bytes().replace(b'\r\n', b'\n'))
            resources.extend(['--add-data', f'{copy}:.'])
        if WINDOWS:
            info = Path(work) / 'version.txt'
            version_resource(info)
            package('Resonance', '--onedir', work, [*resources, '--windowed', '--icon', str(HERE / 'icon.ico'), '--version-file', str(info)])
            program = DIST / 'Resonance/Resonance.exe'
        else:
            package('resonance-desktop', '--onedir', work, resources)
            package('Resonance-Setup-Linux-x86_64', '--onefile', work, resources)
            program = DIST / 'resonance-desktop/resonance-desktop'
            subprocess.run([DIST / 'Resonance-Setup-Linux-x86_64', '--smoke-test'], check=True, timeout=60)
    subprocess.run([program, '--smoke-test'], check=True, timeout=60)
    if WINDOWS:
        subprocess.run([program, '--smoke-gui'], check=True, timeout=60)
        subprocess.run([compiler, '/Qp', f'/DVersion={VERSION}', str(HERE / 'installer.iss')], check=True)
    else:
        subprocess.run(['bash', str(HERE / 'package-linux.sh'), str(program.parent)], check=True)


if __name__ == '__main__':
    build()
