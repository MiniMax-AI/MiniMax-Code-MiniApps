#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""下载落盘规则的回归测试。

覆盖四条规则:
    - 成品文件名带作品 ID, 同名作品不会互相覆盖
    - 已完成的成品保持原样: 不重下、不覆盖
    - 只续传同一作品同一档位的分片
    - urllib 回退同样只写分片, 不直接动成品

媒体源用本机 http.server 冒充, 不需要外网, 也不需要 Playwright。
FFPROBE 置空表示跳过 MP4 校验, 只按字节数判定完整性。

运行:  python -m unittest discover -s tests -v
"""
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
SERVICE = os.path.join(os.path.dirname(HERE), "miniapp", "node", "douyin_service.py")

PAYLOAD_A = bytes(range(256)) * 400
PAYLOAD_B = bytes(range(255, -1, -1)) * 400


class _Handler(BaseHTTPRequestHandler):
    """按路径返回不同内容, 支持 Range, 可选截断以模拟传输中断"""

    ranges = []
    truncate = False

    def log_message(self, *args):
        pass

    def do_GET(self):
        body = PAYLOAD_B if self.path.endswith("/other.mp4") else PAYLOAD_A
        total = len(body)
        range_header = self.headers.get("Range")
        _Handler.ranges.append(range_header)
        status = 200
        if range_header and range_header.startswith("bytes="):
            start = int(range_header.split("=", 1)[1].split("-", 1)[0])
            body = body[start:]
            status = 206
            self.send_response(206)
            self.send_header(
                "Content-Range",
                f"bytes {start}-{total - 1}/{total}")
        else:
            if _Handler.truncate:
                body = body[: total // 2]
            self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass


def _start_server():
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


class DownloadNamingTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls.server = _start_server()
        cls.port = cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def setUp(self):
        _Handler.ranges = []
        _Handler.truncate = False
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.sessions = os.path.join(self.root, "sessions")
        self.out = os.path.join(self.root, "out")
        os.makedirs(self.sessions)
        os.makedirs(self.out)

    def tearDown(self):
        self.tmp.cleanup()

    # ---- 辅助 ----

    def url_for(self, name="video.mp4"):
        return f"http://127.0.0.1:{self.port}/{name}"

    def write_session(self, token, aweme_id, title, url=None, tag="UltraHD"):
        payload = {
            "awemeId": aweme_id,
            "title": title,
            "author": "tester",
            "duration": 1.0,
            "width": 1920,
            "height": 1080,
            "qualities": [{
                "id": "q0", "tag": tag, "br": 1000,
                "size": len(PAYLOAD_A),
                "url": url or self.url_for(),
                "w": 1920, "h": 1080, "fps": 30,
                "label": "1920x1080",
            }],
        }
        path = os.path.join(self.sessions, token + ".json")
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False)
        return path

    def run_download(self, token, fallback=False):
        env = dict(os.environ)
        env["FFPROBE"] = ""              # 跳过 MP4 校验
        env["PYTHONIOENCODING"] = "utf-8"
        if fallback:
            env["CURL"] = ""             # 强制走 urllib 回退
        else:
            env.pop("CURL", None)
        proc = subprocess.run(
            [sys.executable, SERVICE, "download", token, "q0",
             "--session-dir", self.sessions, "--out", self.out],
            capture_output=True, text=True, encoding="utf-8", env=env,
            timeout=180)
        events = []
        for line in proc.stdout.splitlines():
            line = line.strip()
            if line:
                events.append(json.loads(line))
        return proc, events

    def mp4_files(self):
        return sorted(f for f in os.listdir(self.out) if f.endswith(".mp4"))

    # ---- 用例 ----

    def test_output_name_carries_post_id(self):
        token = "a" * 16
        self.write_session(token, "7711174235842006287", "同名标题")
        proc, events = self.run_download(token)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        files = self.mp4_files()
        self.assertEqual(len(files), 1, files)
        self.assertIn("7711174235842006287", files[0])
        self.assertEqual(events[-1]["type"], "done")
        with open(os.path.join(self.out, files[0]), "rb") as fh:
            self.assertEqual(fh.read(), PAYLOAD_A)

    def test_same_title_different_posts_do_not_collide(self):
        first, second = "a" * 16, "b" * 16
        self.write_session(first, "1111111111111111111", "同名标题")
        self.write_session(second, "2222222222222222222", "同名标题",
                           url=self.url_for("other.mp4"))
        self.run_download(first)
        self.run_download(second)
        files = self.mp4_files()
        self.assertEqual(len(files), 2, files)
        contents = []
        for name in files:
            with open(os.path.join(self.out, name), "rb") as fh:
                contents.append(fh.read())
        self.assertEqual(sorted(len(c) for c in contents),
                         [len(PAYLOAD_A), len(PAYLOAD_A)])
        self.assertNotEqual(contents[0], contents[1],
                            "两个作品的成品不能是同一份内容")

    def test_completed_file_is_kept_intact(self):
        token = "c" * 16
        self.write_session(token, "3333333333333333333", "成品保留")
        proc, events = self.run_download(token)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        name = self.mp4_files()[0]
        path = os.path.join(self.out, name)
        with open(path, "rb") as fh:
            before = fh.read()
        before_mtime = os.path.getmtime(path)

        _Handler.ranges = []
        proc2, events2 = self.run_download(token)
        self.assertEqual(proc2.returncode, 0, proc2.stderr)
        self.assertEqual(_Handler.ranges, [],
                         "已完成的成品不应该再发请求")
        with open(path, "rb") as fh:
            self.assertEqual(fh.read(), before)
        self.assertEqual(os.path.getmtime(path), before_mtime,
                         "已完成的成品不应该被改写")
        self.assertTrue(events2[-1].get("reused") is True)

    def test_partial_file_is_resumed_for_same_post(self):
        token = "d" * 16
        self.write_session(token, "4444444444444444444", "断点续传")

        # 第一次: 服务端只给一半, 模拟传输中断
        _Handler.truncate = True
        proc, events = self.run_download(token)
        self.assertEqual(events[-1]["type"], "error", events)
        self.assertEqual(self.mp4_files(), [], "不完整时不应留下成品")
        parts = [f for f in os.listdir(self.out) if f.endswith(".part")]
        self.assertEqual(len(parts), 1, os.listdir(self.out))
        part_path = os.path.join(self.out, parts[0])
        self.assertEqual(os.path.getsize(part_path), len(PAYLOAD_A) // 2)

        # 第二次: 续传同一个作品同一档位的分片
        _Handler.truncate = False
        _Handler.ranges = []
        proc2, events2 = self.run_download(token)
        self.assertEqual(proc2.returncode, 0, proc2.stderr)
        self.assertTrue(any(r and r.startswith("bytes=") for r in _Handler.ranges),
                        "第二次应当带 Range 续传")
        files = self.mp4_files()
        self.assertEqual(len(files), 1, files)
        with open(os.path.join(self.out, files[0]), "rb") as fh:
            self.assertEqual(fh.read(), PAYLOAD_A)
        self.assertFalse([f for f in os.listdir(self.out) if f.endswith(".part")],
                         "转正后不应留下分片")

    def test_fallback_keeps_completed_file_and_resumes(self):
        token = "e" * 16
        self.write_session(token, "5555555555555555555", "回退路径")

        _Handler.truncate = True
        proc, events = self.run_download(token, fallback=True)
        self.assertEqual(events[-1]["type"], "error", events)
        self.assertEqual(self.mp4_files(), [],
                         "回退路径也不应在不完整时留下成品")

        _Handler.truncate = False
        _Handler.ranges = []
        proc2, events2 = self.run_download(token, fallback=True)
        self.assertEqual(proc2.returncode, 0, proc2.stderr)
        self.assertTrue(any(r and r.startswith("bytes=") for r in _Handler.ranges),
                        "回退路径也应当带 Range 续传")
        files = self.mp4_files()
        self.assertEqual(len(files), 1, files)
        with open(os.path.join(self.out, files[0]), "rb") as fh:
            self.assertEqual(fh.read(), PAYLOAD_A)


if __name__ == "__main__":
    unittest.main()
