"""Exercise the local editor in Chrome with a disposable review file."""
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread

from review_server import create_server
from review_store import REVIEW_PATH


def main():
    report = REVIEW_PATH.with_name('index.html')
    if not report.is_file():
        raise FileNotFoundError('Сначала запустите Run-Score06.cmd -NoOpen')
    with TemporaryDirectory() as root:
        path = Path(root) / REVIEW_PATH.name
        path.write_text(json.dumps(dict(schema='score06-labels/2', scores={}, comments={}, removed={})))
        def verify_upload(*, batch):
            assert (batch / 'test.png').is_file()
            assert json.loads((batch / 'owner.json').read_text(encoding='utf-8')) == 'Группа А'
            return dict(added=1, ordinals=[1], duplicates=0)

        with create_server(report, path, importer=verify_upload) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                subprocess.run(['node', 'check-autosave.cjs', server.url, str(path)],
                               cwd=Path(__file__).parent, check=True, timeout=100)
                assert list(path.parent.iterdir()) == [path]
            finally:
                server.shutdown()
                thread.join()


if __name__ == '__main__':
    main()
