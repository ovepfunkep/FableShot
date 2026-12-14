"""Local hand-off checks. No registration of photos or calls to remote services."""
import subprocess
from pathlib import Path

from capture import LAB, OUT, digest, read, reference, require, save

SRC = Path(__file__).resolve().parent
CORE = LAB / 'ports/cam05-core'


def file_hashes(root, files):
    return {p.relative_to(root).as_posix(): digest(p.read_bytes()) for p in sorted(files) if p.is_file()}


if __name__ == '__main__':
    source = read(OUT / 'inputs.json')
    require(reference() == source['referenceFiles'], 'Reference inventory changed')
    require(digest((OUT / 'cam05_replay.exe').read_bytes()) == source['exe'], 'Control changed')
    for f in source['frames']:
        require(digest((OUT / f"frames/{f['frame']}.png").read_bytes()) == f['png'], 'Original changed')
    commits = subprocess.check_output(['git', 'log', '--reverse', '--format=%H %s', '--', '.'], cwd=SRC)
    (OUT / 'commits.txt').write_bytes(commits)
    files = [OUT / name for name in ('report.json', 'metrics.json', 'commits.txt', 'index.html',
                                     'observations.json', 'inputs.json', 'benchmark.json', 'run-one.ps1',
                                     'benchmark-tone.json', 'stress.json', 'exposure-metrics.json',
                                     'additional-checks.json', 'register.exe', 'visibility.dll')]
    core = [CORE / 'CMakeLists.txt', CORE / 'tools/replay.cpp']
    for directory in ('include', 'src', 'kernels'):
        core.extend((CORE / directory).glob('*'))
    save(OUT / 'manifest.json', dict(source=file_hashes(SRC, SRC.glob('*')),
                                     control=file_hashes(CORE, core), inputs=source,
                                     artifacts=file_hashes(OUT, files)))
    print('Local artifacts verified')
