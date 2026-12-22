"""Serve the BabbleRack client from a Mac, with no runtime dependencies."""
from __future__ import annotations

import argparse
import functools
import hashlib
import http.client
import socket
import webbrowser
import json
import threading
import time
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

WEB = Path(__file__).resolve().parent / "web"
LARGE_ASSETS = {"words.bin", "opencv.js", "glyphs.js", "initials.js"}
DEV_ROOT = Path(__file__).resolve().parent / "devlogs"
FRAME_TYPES = {"image/png": ".png", "image/jpeg": ".jpg"}
GAME_PORT = 8766
GAME_ROUTES = {  # relay path -> (method, upstream path, upstream timeout in seconds)
    "/__game/health": ("GET", "/health", 5),
    "/__game/state": ("GET", "/state", 25),  # long-polls up to 20 s in the mod
    "/__game/advice": ("POST", "/advice", 10),
    "/__game/commands": ("GET", "/commands", 5),
}
ADVICE_LIMIT = 1024 * 1024
UPSTREAM_LIMIT = 16 * 1024 * 1024


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


# The relay only ever talks to 127.0.0.1: no environment proxies, no redirects.
GAME_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)


@functools.lru_cache(maxsize=8)
def asset_tag(path: Path, modified_ns: int, size: int) -> str:
    """Hash once per file revision so the dictionary cache can validate via HEAD."""
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(131072), b""):
            digest.update(block)
    return f'"{digest.hexdigest()}"'


class WebHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".bin": "application/octet-stream",
        ".js": "text/javascript",
    }
    game_port = GAME_PORT

    def end_headers(self) -> None:
        if getattr(self, "asset_tag", None):
            self.send_header("ETag", self.asset_tag)
            self.send_header("Cache-Control", "private, no-cache")
        else:
            self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        super().end_headers()

    def send_json(self, status: int, payload: bytes) -> None:
        self.asset_tag = None
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    def relay_game(self, path: str, body: bytes | None = None, kind: str = "") -> None:
        """Forward one /__game/ request to the mod on 127.0.0.1:<game_port>."""
        route = GAME_ROUTES.get(path)
        if route is None:
            self.send_json(404, b'{"error":"not found"}')
            return
        method, upstream_path, timeout = route
        if method != self.command:
            self.send_json(405, b'{"error":"method not allowed"}')
            return
        url = f"http://127.0.0.1:{self.game_port}{upstream_path}"
        if method == "GET":
            query = urlsplit(self.path).query
            if query and path == "/__game/state":
                url += "?" + query
            request = urllib.request.Request(url, method="GET")
        else:
            request = urllib.request.Request(
                url, data=body, method="POST", headers={"Content-Type": kind or "application/json"})
        try:
            with GAME_OPENER.open(request, timeout=timeout) as upstream:
                status, data = upstream.status, upstream.read(UPSTREAM_LIMIT)
        except urllib.error.HTTPError as error:
            status = error.code
            try:
                data = error.read(UPSTREAM_LIMIT)
            except (OSError, http.client.HTTPException):
                data = b""
            if not 400 <= status <= 599:
                status, data = 502, b""
        except (OSError, http.client.HTTPException, ValueError):
            status, data = 502, b""
        if status == 502 and not data:
            data = b'{"error":"game not linked"}'
        self.send_json(status, data or b"{}")

    def relay_advice(self) -> None:
        """POST /__game/advice. The body is read before any error reply."""
        try:
            size = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            size = -1
        if size < 0:
            self.close_connection = True
            self.send_json(400, b'{"error":"bad content length"}')
            return
        if size > 64 * 1024 * 1024:
            self.close_connection = True
            self.send_json(413, b'{"error":"too large"}')
            return
        body = self.rfile.read(size) if size > 0 else b""
        kind = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if kind != "application/json":
            self.send_json(415, b'{"error":"application/json required"}')
        elif size > ADVICE_LIMIT:
            self.send_json(413, b'{"error":"too large"}')
        elif size == 0:
            self.send_json(400, b'{"error":"empty body"}')
        else:
            self.relay_game("/__game/advice", body, kind)

    def do_GET(self) -> None:
        path = urlsplit(self.path).path
        if path.startswith("/__game/"):
            self.relay_game(path)
        else:
            super().do_GET()

    def game_post(self, path: str) -> None:
        if path == "/__game/advice":
            self.relay_advice()
        else:
            self.close_connection = True  # the unread body is not ours to drain
            self.relay_game(path)

    def do_POST(self) -> None:
        path = urlsplit(self.path).path
        if path.startswith("/__game/"):
            self.game_post(path)
        else:
            self.send_error(501, "Unsupported method ('POST')")

    def log_message(self, format: str, *args) -> None:
        # The page polls /__game/ constantly. Keep the console readable.
        parts = str(args[0] if args else "").split(" ")
        if len(parts) > 1 and parts[1].startswith("/__game/"):
            return
        super().log_message(format, *args)

    def send_head(self):
        self.asset_tag = None
        path = urlsplit(self.path).path
        if path == "/":
            self.path = "/index.html"
        target = Path(self.translate_path(self.path)).resolve()
        if target.parent != WEB or target.name.startswith(".") or not target.is_file():
            self.send_error(404)
            return None
        if target.name in LARGE_ASSETS:
            stat = target.stat()
            self.asset_tag = asset_tag(target, stat.st_mtime_ns, stat.st_size)
            if self.headers.get("If-None-Match") == self.asset_tag:
                self.send_response(304)
                self.end_headers()
                return None
        return super().send_head()


class DevLog:
    """Local test data for --dev sessions: events as JSON lines plus scanned frames."""

    def __init__(self, root: Path) -> None:
        self.folder = root / time.strftime("%Y%m%d-%H%M%S")
        (self.folder / "frames").mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self.frames = 0

    def event(self, record: dict) -> None:
        line = json.dumps({"t": round(time.time(), 3), **record}, separators=(",", ":"))
        with self.lock, (self.folder / "events.jsonl").open("a") as stream:
            stream.write(line + "\n")

    def frame(self, body: bytes, suffix: str) -> str:
        with self.lock:
            self.frames += 1
            name = f"{self.frames:04d}{suffix}"
        (self.folder / "frames" / name).write_bytes(body)
        return name


class DevHandler(WebHandler):
    """Adds two local POST routes. Only served when --dev is passed."""

    dev: DevLog
    limits = {"/__dev/event": 512 * 1024, "/__dev/frame": 16 * 1024 * 1024, "/__dev/status": 1024}

    def do_POST(self) -> None:
        path = urlsplit(self.path).path
        if path.startswith("/__game/"):
            self.game_post(path)
            return
        size = int(self.headers.get("Content-Length") or 0)
        kind = (self.headers.get("Content-Type") or "").split(";")[0].strip()
        # Read the body before any error reply so the client sees the status
        # instead of a reset. Anything beyond the hard cap just closes.
        if size > 64 * 1024 * 1024:
            self.close_connection = True
            self.send_error(413)
            return
        body = self.rfile.read(size) if size > 0 else b""
        if path not in self.limits:
            self.send_error(404)
            return
        if not 0 < size <= self.limits[path]:
            self.send_error(413)
            return
        try:
            if path == "/__dev/status":
                reply = {"ok": True}
            elif path == "/__dev/event":
                record = json.loads(body)
                if not isinstance(record, dict):
                    raise ValueError
                self.dev.event(record)
                reply = {"ok": True}
            else:
                if kind not in FRAME_TYPES:
                    raise ValueError
                reply = {"name": self.dev.frame(body, FRAME_TYPES[kind])}
        except ValueError:
            self.send_error(400)
            return
        data = json.dumps(reply).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, format: str, *args) -> None:
        if not str(args[0] if args else "").startswith("POST /__dev/"):
            super().log_message(format, *args)


def make_server(host: str, port: int, dev: DevLog | None = None,
                game_port: int = GAME_PORT) -> ThreadingHTTPServer:
    if dev:
        handler_class = type("SessionDevHandler", (DevHandler,), {"dev": dev, "game_port": game_port})
    else:
        handler_class = type("SessionWebHandler", (WebHandler,), {"game_port": game_port})
    handler = functools.partial(handler_class, directory=str(WEB))
    return ThreadingHTTPServer((host, port), handler)


def lan_address() -> str:
    try:
        import subprocess
        for interface in ("en0", "en1", "en2"):
            result = subprocess.run(
                ["/usr/sbin/ipconfig", "getifaddr", interface],
                capture_output=True, text=True, check=False,
            )
            if result.returncode == 0 and result.stdout.strip():
                return result.stdout.strip()
    except OSError:
        pass
    try:
        return socket.gethostbyname(socket.gethostname())
    except OSError:
        return "<Mac Wi-Fi IP>"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765, help="HTTP port (0 selects a free port)")
    parser.add_argument("--game-port", type=int, default=GAME_PORT,
                        help="Port of the BabbleRack game mod on this Mac (default 8766)")
    parser.add_argument("--lan", action="store_true", help="Share on a trusted private network")
    parser.add_argument("--no-browser", action="store_true", help="Do not launch a browser")
    parser.add_argument("--dev", action="store_true",
                        help="Record scans, corrections and errors to devlogs/ (open the printed ?dev URL)")
    args = parser.parse_args()
    if args.dev and args.lan:
        parser.error("--dev records local test data and only runs on this Mac. Drop --lan.")
    if not 0 <= args.port <= 65535:
        parser.error("Port must be between 0 and 65535")
    if not 1 <= args.game_port <= 65535:
        parser.error("Game port must be between 1 and 65535")
    for name in ("index.html", "words.bin", "opencv.js", "turn.js", "initials.js"):
        if not (WEB / name).is_file():
            parser.error("Missing web/" + name + ". Extract the entire project first.")
    try:
        dev = DevLog(DEV_ROOT) if args.dev else None
        server = make_server("0.0.0.0" if args.lan else "127.0.0.1", args.port, dev, args.game_port)
    except OSError as error:
        parser.error(f"{error}. Try python3 server.py --port 0")
    with server:
        port = server.server_port
        url = f"http://127.0.0.1:{port}/" + ("?dev" if dev else "")
        print("BabbleRack on this Mac", url, flush=True)
        if dev:
            print("Dev mode: recording to", dev.folder, flush=True)
        if args.lan:
            print(f"Same Wi-Fi network: http://{lan_address()}:{port}/", flush=True)
            print("LAN sharing is on. Anyone who can reach this port can load the app.")
        print("Press Control-C to stop the server.", flush=True)
        if not args.no_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\nServer stopped.")


if __name__ == "__main__":
    main()
