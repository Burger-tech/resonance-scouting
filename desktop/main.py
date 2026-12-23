"""Entry point of the packaged app. Run as a normal desktop user, never as root."""
import subprocess
import sys


def ask_password():
    """sudo's graphical password prompt on Linux (SUDO_ASKPASS)."""
    import tkinter as tk
    from tkinter import simpledialog
    root = tk.Tk()
    root.withdraw()
    password = simpledialog.askstring('Resonance Desktop', 'Your Linux password, to install system packages and services:', show='•', parent=root)
    if password is None:
        return 1
    print(password, flush=True)
    return 0


def main(argv):
    import connect
    from theme import dpi_aware
    version = (connect.ROOT if getattr(sys, 'frozen', False) else connect.Path(__file__).parent) / 'VERSION'
    version = version.read_text(encoding='ascii').strip()
    if '--askpass' in argv:
        return ask_password()
    connect.find_certificates()
    if '--background' in argv:
        import background
        return background.run()
    # For the Windows installer: before it replaces files, after, and when uninstalling.
    if '--pause' in argv:
        import background
        background.pause()
        return 0
    if '--resume' in argv:
        # Inno Setup calls this even on silent installs and when the user skips opening Desktop.
        warning = connect.upgrade_account_program(version)
        try:
            connect.upgrade_installed_runner(version)
        except (connect.SetupError, OSError, ValueError, subprocess.SubprocessError):
            return 1  # logged by the upgrade helper; the window retries independently
        return 1 if warning else 0
    if '--uninstall' in argv:
        import services
        services.uninstall()
        return 0
    if '--smoke-test' in argv:
        import tkinter
        import app  # noqa: F401  and through it every page and the agent's modules
        tkinter.Tcl()
        return 0 if all(connect.resource(name).is_file() for name in connect.FILES) else 1
    dpi_aware()
    import app
    return app.smoke(version) if '--smoke-gui' in argv else app.open_app(version)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
