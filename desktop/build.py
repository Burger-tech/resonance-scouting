"""Build the desktop launcher on the target OS (x86-64). No team data in artifacts."""
from pathlib import Path
import platform
import subprocess
import sys
import tempfile

from connect import FILES, ROOT, WINDOWS

HERE = Path(__file__).resolve().parent
DIST = HERE / 'dist'


def build():
    if platform.machine().lower() not in ('amd64', 'x86_64'):
        raise SystemExit('Build on an x86-64 host.')
    name = 'Resonance-Setup-Windows-x64' if WINDOWS else 'Resonance-Setup-Linux-x86_64'
    resources = ['--add-data', f'{HERE / "VERSION"}:.']
    resources += ['--add-data', f'{HERE.parent / "web/public/apple-touch-icon.png"}:.']
    with tempfile.TemporaryDirectory() as work:
        for f in FILES:
            # Windows checkouts can have CRLF. The same Bash script runs in WSL.
            copy = Path(work) / f
            copy.write_bytes((ROOT / f).read_bytes().replace(b'\r\n', b'\n'))
            resources.extend(['--add-data', f'{copy}:.'])
        subprocess.run([sys.executable, '-m', 'PyInstaller', '--noconfirm', '--onefile', '--noupx',
                        '--distpath', str(DIST), '--specpath', work, '--workpath', work,
                        '--paths', str(ROOT),
                        '--name', name, *(['--windowed'] if WINDOWS else []), *resources, str(HERE / 'connect.py')], check=True)
    exe = DIST / (name + ('.exe' if WINDOWS else ''))
    subprocess.run([exe, '--smoke-test'], check=True, timeout=60)
    if WINDOWS:
        subprocess.run([exe, '--smoke-gui'], check=True, timeout=60)
    else:
        subprocess.run(['bash', str(HERE / 'package-linux.sh'), str(exe)], check=True)


if __name__ == '__main__':
    build()
