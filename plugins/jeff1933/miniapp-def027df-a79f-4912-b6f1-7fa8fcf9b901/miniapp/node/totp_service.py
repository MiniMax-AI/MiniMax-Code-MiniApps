#!/usr/bin/env python3
"""Local TOTP backend for the 2FA Mini App. Standard library only.

Listens on 127.0.0.1 with an ephemeral port and requires the shared token
supplied through the TOTP_TOKEN environment variable. Node proxies every
request; this process never logs secrets.
"""

from __future__ import annotations

import hmac
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from totp_core import (  # noqa: E402
    TotpError,
    code_for_input,
    code_for_params,
    inspect_input,
)

MAX_BODY_BYTES = 8192
TOKEN = os.environ.get("TOTP_TOKEN", "")


class Handler(BaseHTTPRequestHandler):
    server_version = "TotpService/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):  # noqa: A002 - silence default access log
        return

    def _send(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.send_header("connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        provided = self.headers.get("x-totp-token", "")
        return bool(TOKEN) and hmac.compare_digest(provided, TOKEN)

    def _read_json(self):
        try:
            length = int(self.headers.get("content-length", "0"))
        except ValueError:
            return None
        if length < 0 or length > MAX_BODY_BYTES:
            return None
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except Exception:  # noqa: BLE001
            return None
        return data if isinstance(data, dict) else None

    def do_GET(self):  # noqa: N802
        if not self._authorized():
            self._send(403, {"ok": False, "error": {"code": "FORBIDDEN", "message": "forbidden"}})
            return
        if self.path == "/health":
            self._send(200, {"ok": True})
            return
        self._send(404, {"ok": False, "error": {"code": "NOT_FOUND", "message": "not found"}})

    def do_POST(self):  # noqa: N802
        if not self._authorized():
            self._send(403, {"ok": False, "error": {"code": "FORBIDDEN", "message": "forbidden"}})
            return
        data = self._read_json()
        if data is None:
            self._send(400, {"ok": False, "error": {"code": "BAD_REQUEST", "message": "请求格式无效。"}})
            return
        try:
            if self.path == "/code":
                if "input" in data:
                    result = code_for_input(data["input"])
                else:
                    result = code_for_params(
                        data.get("secret", ""),
                        data.get("digits"),
                        data.get("period"),
                        data.get("algorithm"),
                    )
                self._send(200, {"ok": True, "result": result})
            elif self.path == "/parse":
                result = inspect_input(data.get("input", ""))
                self._send(200, {"ok": True, "result": result})
            else:
                self._send(404, {"ok": False, "error": {"code": "NOT_FOUND", "message": "not found"}})
        except TotpError as exc:
            self._send(422, {"ok": False, "error": {"code": exc.code, "message": exc.message}})
        except Exception:  # noqa: BLE001
            self._send(500, {"ok": False, "error": {"code": "INTERNAL", "message": "计算验证码时出错，请重试。"}})


def main() -> None:
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    httpd.daemon_threads = True
    print("TOTP_READY " + json.dumps({"port": httpd.server_address[1]}), flush=True)
    try:
        httpd.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
