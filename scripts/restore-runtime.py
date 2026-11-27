"""Restore the pinned Electron binary from this workspace's verified offline ZIP."""
import argparse, hashlib, zipfile
from pathlib import Path
root = Path(__file__).resolve().parents[1]
archive = root / '.runtime/electron-v44.5.1-win32-x64.zip'
expected = '9b382492dcfee91f8f9e92c91f7972550a1b95d2299cac72279dab33a600d7db'
with archive.open('rb') as stream:
    if hashlib.file_digest(stream, 'sha256').hexdigest() != expected:
        raise RuntimeError('Runtime archive checksum mismatch')
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=Path, help='Extract into an existing empty directory for an isolated test run')
args = parser.parse_args()
target = (args.output or root / '.runtime/electron').resolve()
if args.output and (not target.is_dir() or any(target.iterdir())):
    raise RuntimeError('Isolated runtime output must be an empty directory')
with zipfile.ZipFile(archive) as bundle:
    for item in bundle.infolist():
        if not (target / item.filename).resolve().is_relative_to(target):
            raise RuntimeError('Unsafe runtime archive path')
    bundle.extractall(target)
print('Restored standalone Electron 44.5.1 / ABI 149')
