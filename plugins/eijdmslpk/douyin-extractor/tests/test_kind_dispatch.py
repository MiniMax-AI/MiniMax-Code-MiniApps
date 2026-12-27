# -*- coding: utf-8 -*-
"""作品类型判定与图文取件的回归测试（不联网）。

覆盖:
    - video / images / mixed / unknown 四种判定（命令行版与 Mini App 后端两处入口口径一致）
    - 图文只取 url_list 的无水印原图, 绝不碰 download_url_list 的水印地址
    - 实况照片带动态段, 静态图没有
    - 图文作品不产出 mp4, 混合作品视频与图片都要有
    - 清单文件列出每条产物的类型、尺寸、时长
    - 源码里不再出现旧版那种笼统的"找不到视频地址"提示

运行:  python -m unittest discover -s tests -v
"""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
FIXTURES = os.path.join(HERE, "fixtures")
SERVICE = os.path.join(ROOT, "miniapp", "node", "douyin_service.py")
CLI = os.path.normpath(os.path.join(
    ROOT, os.pardir, os.pardir, "tools", "DouK-Downloader", "tool",
    "douyin_extract.py"))
CLI_EXISTS = os.path.exists(CLI)


def load_module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


service = load_module(SERVICE, "douyin_service_under_test")
cli = load_module(CLI, "douyin_extract_under_test") if CLI_EXISTS else None


def cli_kind(info):
    """命令行版的判定; 插件包被单独拷走时跳过 CLI 侧断言"""
    if cli is None:
        raise unittest.SkipTest("命令行版脚本不在本机（插件包被单独拷贝）")
    return cli.classify(info)[0]

PNG_BYTES = (b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 8)


def fixture(name):
    with open(os.path.join(FIXTURES, name), encoding="utf-8") as fh:
        return json.load(fh)


class _Handler(BaseHTTPRequestHandler):
    """本地假媒体源: 任何路径都回同一段字节, 支持 Range"""

    ranges = []

    def log_message(self, *args):
        pass

    def do_GET(self):
        body = PNG_BYTES
        total = len(body)
        range_header = self.headers.get("Range")
        _Handler.ranges.append(range_header)
        status = 200
        if range_header and range_header.startswith("bytes="):
            start = int(range_header.split("=", 1)[1].split("-", 1)[0])
            body = body[start:]
            status = 206
            self.send_response(206)
            self.send_header("Content-Range",
                             f"bytes {start}-{total - 1}/{total}")
        else:
            self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass


def start_server():
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


class KindClassifyTest(unittest.TestCase):
    """四类判定"""

    def test_video_post_is_video(self):
        info = fixture("video_detail.json")
        kind, snap = service.classify(info)
        self.assertEqual(kind, "video")
        self.assertEqual(cli_kind(info), "video")
        self.assertTrue(snap["video"]["usable_streams"] >= 1)
        self.assertEqual(snap["images"]["count"], 0)

    def test_images_post_is_images(self):
        info = fixture("images_detail.json")
        kind, snap = service.classify(info)
        self.assertEqual(kind, "images")
        self.assertEqual(cli_kind(info), "images")
        self.assertEqual(snap["images"]["count"], 7)
        self.assertEqual(snap["images"]["live_count"], 2)
        self.assertFalse(snap["video"]["has_bit_rate"])

    def test_mixed_post_is_mixed(self):
        info = fixture("mixed_detail.json")
        kind, snap = service.classify(info)
        self.assertEqual(kind, "mixed")
        self.assertEqual(cli_kind(info), "mixed")
        self.assertGreaterEqual(snap["video"]["usable_streams"], 1)
        self.assertGreaterEqual(snap["images"]["usable_count"], 1)

    def test_unknown_post_reports_snapshot(self):
        info = fixture("unknown_detail.json")
        kind, snap = service.classify(info)
        self.assertEqual(kind, "unknown")
        self.assertEqual(cli_kind(info), "unknown")
        self.assertIn("reason", snap)
        self.assertTrue(snap["reason"])
        # 快照要能定位问题: 关键字段都在
        for key in ("aweme_type", "media_type", "is_slides", "video", "images"):
            self.assertIn(key, snap)

    def test_both_entry_points_agree_on_all_fixtures(self):
        for name in ("video_detail.json", "images_detail.json",
                     "mixed_detail.json", "unknown_detail.json",
                     "static_images_detail.json"):
            info = fixture(name)
            self.assertEqual(service.classify(info)[0], cli_kind(info),
                             f"两处入口对 {name} 的判定不一致")


class ImageSelectionTest(unittest.TestCase):
    """原图与水印地址的区分, 实况照片结构"""

    def test_only_url_list_is_used(self):
        info = fixture("images_detail.json")
        rows = service.collect_images(info)
        self.assertEqual(len(rows), 7)
        for row in rows:
            self.assertIn("tplv-dy-aweme-images", row["url"])
            self.assertNotIn("tplv-dy-water", row["url"])

    def test_watermark_urls_are_never_picked(self):
        dirty = {
            "url_list": [
                "https://p3.douyinpic.com/x~tplv-dy-water-v2:3840:2160.jpeg?a=1",
            ],
            "download_url_list": [
                "https://p3.douyinpic.com/x~tplv-dy-water-v2:3840:2160.jpeg?a=1",
            ],
        }
        self.assertIsNone(service.image_original_url(dirty))
        mixed = {
            "url_list": [
                "https://p3.douyinpic.com/x~tplv-dy-water-v2:1.jpeg?a=1",
                "https://p3.douyinpic.com/y~tplv-dy-aweme-images:q75.jpeg?a=2",
            ],
        }
        self.assertIn("tplv-dy-aweme-images",
                      service.image_original_url(mixed))

    def test_live_photo_has_motion_and_static_does_not(self):
        info = fixture("images_detail.json")
        rows = service.collect_images(info)
        live_rows = [r for r in rows if r["live"]]
        static_rows = [r for r in rows if not r["live"]]
        self.assertEqual(len(live_rows), 2)
        self.assertEqual(len(static_rows), 5)
        for row in live_rows:
            self.assertTrue(row["live"]["uri"] or row["live"]["url"])
            self.assertGreater(row["live"]["duration"], 0)
            self.assertEqual(row["clip_type"], 4)
        for row in static_rows:
            self.assertIsNone(row["live"])
            self.assertEqual(row["clip_type"], 2)

    def test_static_image_source_size_is_recorded(self):
        """静态图的原图尺寸记在 image_source_*, 之前被漏掉了"""
        info = fixture("images_detail.json")
        rows = service.collect_images(info)
        static_rows = [r for r in rows if not r["live"]]
        self.assertTrue(static_rows)
        for row in static_rows:
            self.assertGreater(row["src_w"], 0)
            self.assertGreater(row["src_h"], 0)
            self.assertGreaterEqual(row["w"], row["src_w"])

    def test_full_resolution_check(self):
        if cli is None:
            self.skipTest("命令行版脚本不在本机（插件包被单独拷贝）")
        info = fixture("images_detail.json")
        rows = cli.collect_images(info)
        self.assertTrue(all(service.image_is_full_res(r) for r in rows))
        down = dict(rows[0])
        down["w"] = 2560
        down["h"] = 1440
        self.assertFalse(service.image_is_full_res(down))


class LegacyMessageTest(unittest.TestCase):
    """旧版那种笼统报错不能再出现"""

    def test_sources_do_not_contain_legacy_message(self):
        legacy = "未找到可用视频地址"
        for path in [SERVICE] + ([CLI] if CLI_EXISTS else []):
            with open(path, encoding="utf-8") as fh:
                src = fh.read()
            self.assertNotIn(legacy, src,
                             f"{os.path.basename(path)} 还在用旧版笼统报错")


class DownloadDispatchTest(unittest.TestCase):
    """真正跑一遍下载分发（本地 HTTP 服务, 不联网）"""

    @classmethod
    def setUpClass(cls):
        cls.server = start_server()
        cls.port = cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def setUp(self):
        _Handler.ranges = []
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.sessions = os.path.join(self.root, "sessions")
        self.out = os.path.join(self.root, "out")
        os.makedirs(self.sessions)
        os.makedirs(self.out)

    def tearDown(self):
        self.tmp.cleanup()

    def url_for(self):
        return f"http://127.0.0.1:{self.port}/media.bin"

    def write_session(self, token, payload):
        path = os.path.join(self.sessions, token + ".json")
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False)
        return path

    def run_service(self, args):
        env = dict(os.environ)
        env["FFPROBE"] = ""          # 跳过媒体校验, 只按字节数判定
        env["PYTHONIOENCODING"] = "utf-8"
        env.pop("CURL", None)
        proc = subprocess.run(
            [sys.executable, SERVICE] + args,
            capture_output=True, text=True, encoding="utf-8", env=env,
            timeout=180)
        events = []
        for line in proc.stdout.splitlines():
            line = line.strip()
            if line:
                events.append(json.loads(line))
        return proc, events

    def static_images_payload(self):
        info = fixture("static_images_detail.json")
        images = service.collect_images(info)
        for item in images:
            item["url"] = self.url_for()
        return {
            "awemeId": info["aweme_id"],
            "title": info["desc"],
            "author": "fixture",
            "duration": 0,
            "width": 0,
            "height": 0,
            "kind": "images",
            "kindLabel": "图文作品（图片集 / 实况照片）",
            "qualities": [],
            "images": images,
        }

    def mixed_payload(self):
        info = fixture("mixed_detail.json")
        images = service.collect_images(info)
        for item in images:
            item["url"] = self.url_for()
        qualities = service.build_qualities(info, with_ultra=False)
        for q in qualities:
            q["url"] = self.url_for()
            q["size"] = len(PNG_BYTES)
        return {
            "awemeId": info["aweme_id"],
            "title": info["desc"],
            "author": "fixture",
            "duration": 12.0,
            "width": 1920,
            "height": 1080,
            "kind": "mixed",
            "kindLabel": "视频 + 图片混合作品",
            "qualities": qualities,
            "images": images,
        }

    def files(self, ext):
        return sorted(f for f in os.listdir(self.out) if f.endswith(ext))

    def test_image_post_produces_images_only(self):
        token = "a" * 16
        self.write_session(token, self.static_images_payload())
        proc, events = self.run_service(
            ["download-images", token, "--session-dir", self.sessions,
             "--out", self.out])
        self.assertEqual(proc.returncode, 0, proc.stderr)
        jpgs = self.files(".jpg")
        self.assertEqual(len(jpgs), 3, os.listdir(self.out))
        self.assertEqual(self.files(".mp4"), [],
                         "图文作品不应该产出 mp4")
        self.assertTrue(any(e["type"] == "progress" and e.get("unit") == "items"
                            for e in events), events)
        done = [e for e in events if e["type"] == "done"][-1]
        self.assertEqual(done["count"], 3)
        self.assertTrue(done.get("manifest"))

    def test_manifest_lists_every_artifact(self):
        token = "b" * 16
        self.write_session(token, self.static_images_payload())
        proc, _events = self.run_service(
            ["download-images", token, "--session-dir", self.sessions,
             "--out", self.out])
        self.assertEqual(proc.returncode, 0, proc.stderr)
        manifests = self.files(".txt")
        self.assertEqual(len(manifests), 1, os.listdir(self.out))
        with open(os.path.join(self.out, manifests[0]), encoding="utf-8") as fh:
            body = fh.read()
        self.assertIn("类型", body)
        self.assertIn("原图", body)
        self.assertIn("条目数  : 3", body)
        for name in self.files(".jpg"):
            self.assertIn(name, body)

    def test_mixed_post_produces_video_and_images(self):
        token = "c" * 16
        self.write_session(token, self.mixed_payload())
        proc, events = self.run_service(
            ["download-all", token, "--session-dir", self.sessions,
             "--out", self.out])
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertTrue(self.files(".mp4"), os.listdir(self.out))
        self.assertTrue(self.files(".jpg"), os.listdir(self.out))
        self.assertTrue(self.files(".txt"), os.listdir(self.out))
        kinds = {e["type"] for e in events}
        self.assertIn("done", kinds)

    def test_existing_artifacts_are_not_overwritten(self):
        token = "d" * 16
        payload = self.static_images_payload()
        self.write_session(token, payload)
        proc, _ = self.run_service(
            ["download-images", token, "--session-dir", self.sessions,
             "--out", self.out])
        self.assertEqual(proc.returncode, 0, proc.stderr)
        jpgs = self.files(".jpg")
        stamps = {name: os.path.getmtime(os.path.join(self.out, name))
                  for name in jpgs}
        _Handler.ranges = []
        proc2, events2 = self.run_service(
            ["download-images", token, "--session-dir", self.sessions,
             "--out", self.out])
        self.assertEqual(proc2.returncode, 0, proc2.stderr)
        self.assertEqual(_Handler.ranges, [],
                         "已完成的成品不应该再发请求")
        for name, stamp in stamps.items():
            self.assertEqual(os.path.getmtime(os.path.join(self.out, name)),
                             stamp, f"{name} 不应该被改写")
        self.assertTrue(any(e.get("reused") for e in events2), events2)


if __name__ == "__main__":
    unittest.main()
