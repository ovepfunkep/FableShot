"""Local editor for one Score06 report and its private review document."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import secrets
from threading import Lock
import time
import webbrowser
from zipfile import BadZipFile

from review_import import import_files, InvalidUpload
from review_store import load_review, REVIEW_PATH, ReviewConflict, write_review


class ReviewHandler(BaseHTTPRequestHandler):
    timeout = 15

    def log_message(self, *args):
        # The URL is private to this editor session.
        pass

    def respond(self, status, content=None):
        html = isinstance(content, bytes)
        body = content if html else json.dumps(content, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', ('text/html' if html else 'application/json') + '; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'DENY')
        self.end_headers()
        self.wfile.write(body)

    def authorized(self, *, write=False):
        if self.headers.get('Host') != self.server.authority or (
                write and self.headers.get('Origin') != 'http://' + self.server.authority):
            self.respond(403)
            return False
        routes = ('review', 'import') if write else ('', 'review', 'ping')
        if self.path not in {self.server.prefix + suffix for suffix in routes}:
            self.respond(404)
            return False
        self.server.last_visit = time.monotonic()
        return True

    def do_GET(self):
        if not self.authorized():
            return
        try:
            if self.path == self.server.prefix:
                content = self.server.report_path.read_bytes()
            elif self.path == self.server.prefix + 'ping':
                content = True
            else:
                data, revision = load_review(self.server.review_path)
                content = dict(data=data, revision=revision)
        except (OSError, ValueError, RecursionError):
            return self.respond(500)
        self.respond(200, content)

    def do_POST(self):
        if not self.authorized(write=True):
            return
        if self.path == self.server.prefix + 'import':
            if not self.server.import_lock.acquire(blocking=False):
                return self.respond(409, dict(error='Уже идёт добавление. Дождитесь его завершения.'))
            try:
                return self.post_json(upload=True)
            finally:
                self.server.import_lock.release()
        self.post_json(upload=False)

    def post_json(self, *, upload):
        if self.headers.get_content_type() != 'application/json' or 'Transfer-Encoding' in self.headers:
            return self.respond(415, dict(error='Ожидается запрос в формате JSON.'))
        limit = 224 if upload else 4
        keys = {'owner', 'files', 'revision'} if upload else {'data', 'revision'}
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= limit * 1024 * 1024:
                return self.respond(413, dict(error=f'Запрос пуст или превышает {limit} МБ.'))
            raw = self.rfile.read(size)
            if len(raw) != size:
                return self.respond(400, dict(error='Запрос получен не полностью.'))
            update = json.loads(raw)
            del raw
            if (not isinstance(update, dict) or update.keys() != keys
                    or not isinstance(update['revision'], str)
                    or not re.fullmatch('[a-f0-9]{64}', update['revision'])):
                return self.respond(400, dict(error='Неверный формат запроса.'))
            if upload:
                result = import_files(self.server.review_path, update, self.server.importer)
                return self.respond(200, result)
            revision = write_review(update['data'], update['revision'], self.server.review_path)
        except ReviewConflict:
            return self.respond(409, dict(error='Разметка изменилась. Обновите отчёт и повторите попытку.'))
        except InvalidUpload as exc:
            return self.respond(400, dict(error=str(exc)))
        except (ValueError, KeyError, TypeError, RecursionError, BadZipFile):
            message = 'Проверьте содержимое ZIP и совместимость профиля мишени.' if upload else 'Неверный формат разметки.'
            return self.respond(400, dict(error=message))
        except Exception:
            # Local decoder and filesystem errors can contain private paths.
            message = 'Не удалось обработать файлы.' if upload else 'Не удалось записать разметку.'
            return self.respond(500, dict(error=message))
        self.respond(200, dict(revision=revision))


def create_server(report_path, review_path, *, importer=None):
    server = ThreadingHTTPServer(('127.0.0.1', 0), ReviewHandler)
    server.report_path = Path(report_path)
    server.review_path = Path(review_path)
    server.authority = '%s:%d' % server.server_address
    server.prefix = '/' + secrets.token_urlsafe(24) + '/'
    server.url = 'http://' + server.authority + server.prefix
    server.import_lock = Lock()
    server.importer = importer
    server.last_visit = time.monotonic()
    return server


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--open', action='store_true', help='Open the editor in the default browser')
    args = parser.parse_args()
    with create_server(REVIEW_PATH.with_name('index.html'), REVIEW_PATH) as server:
        print(server.url, flush=True)
        if args.open:
            webbrowser.open(server.url)
        server.timeout = 10
        while time.monotonic() - server.last_visit < 3600:
            server.handle_request()


if __name__ == '__main__':
    main()
