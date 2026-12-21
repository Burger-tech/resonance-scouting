"""Desktop download reporting. Imported in the GPU venv, not the runner or GUI."""
from __future__ import annotations

import os


def download(repo, label):
    from huggingface_hub import snapshot_download
    from tqdm import tqdm

    print(f'RESONANCE_MODEL {label}', flush=True)
    token = os.environ.get('HF_TOKEN') or None
    # Hub 1.x discovers file sizes gradually. A dry run gives us a stable
    # denominator without counting files already present in the cache.
    try:
        plan = snapshot_download(repo, token=token, dry_run=True)
        expected = sum(item.file_size for item in plan if item.will_download)
    except Exception:
        # Offline or an older Hub: the normal call can still use a cached model.
        expected = 0

    class Progress(tqdm):
        have_bytes = False

        def __init__(self, *args, **kwargs):
            kwargs.pop('name', None)
            kwargs.update(disable=False, mininterval=0.35, miniters=1, leave=False)
            super().__init__(*args, **kwargs)

        def display(self, *args, **kwargs):
            if not self.total or self.total <= 0:
                return
            if self.unit == 'B':
                if not expected:
                    return
                Progress.have_bytes = True
                unit, total = 'bytes', expected
            elif not Progress.have_bytes:
                unit, total = 'files', self.total
            else:
                return
            print(f'RESONANCE_DOWNLOAD {label} {unit} {int(self.n)} {int(total)}', flush=True)

    snapshot = snapshot_download(repo, token=token, tqdm_class=Progress)
    print(f'RESONANCE_CACHED {label}', flush=True)
    return snapshot
