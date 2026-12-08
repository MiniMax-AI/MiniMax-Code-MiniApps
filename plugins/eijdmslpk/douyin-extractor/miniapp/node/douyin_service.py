#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""抖音无水印原视频提取服务 —— Mini App Node 后端调用的本地 CLI。

用法:
    python douyin_service.py parse <url> --session-dir <dir>
    python douyin_service.py download <token> <qualityId> --session-dir <dir> --out <dir>

parse      输出一行 JSON: 作品元信息 + 可用清晰度列表
download   逐行输出 NDJSON: {"type":"progress"|"done"|"error", ...}

外部依赖 (本机已具备):
    - Python 3.10+ 且已安装 playwright 与 chromium
    - Windows 自带 curl.exe (用于大文件断点续传下载)
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36")
MOBILE_UA = ("Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) "
             "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1")
REFERER = "https://www.douyin.com/"

URL_RE = re.compile(r"https?://[^\s\u4e00-\u9fff]+")
AWEME_RE = re.compile(r"/(?:video|note|slides)/(\d{15,25})")
MODAL_RE = re.compile(r"[?&]modal_id=(\d{15,25})")
ALLOWED = ("douyin.com", "iesdouyin.com")


def fail(message, code=1):
    sys.stdout.write(json.dumps({"ok": False, "error": message},
                                ensure_ascii=False) + "\n")
    sys.stdout.flush()
    sys.exit(code)


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def pick_url(text):
    """从整段分享文案里取第一个受支持的抖音链接"""
    for raw in URL_RE.findall(text or ""):
        clean = raw.rstrip(".,;!?)]}'\"")
        low = clean.lower()
        if any(host in low for host in ALLOWED):
            return clean
    return None


def resolve_short(url):
    if "v.douyin.com" not in url:
        return url
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            return resp.geturl()
    except Exception:
        return url


def extract_id(url):
    m = AWEME_RE.search(url) or MODAL_RE.search(url)
    return m.group(1) if m else None


def fetch_detail(aweme_id):
    """用无头 Chromium 打开作品页，拦截网页端带签名的 aweme/detail 响应"""
    from playwright.sync_api import sync_playwright

    cap = {}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            headless=True,
            args=["--disable-blink-features=AutomationControlled",
                  "--no-sandbox", "--disable-gpu"],
        )
        ctx = browser.new_context(
            user_agent=UA, viewport={"width": 1920, "height": 1080},
            locale="zh-CN")
        ctx.add_init_script(
            "Object.defineProperty(navigator,'webdriver',{get:()=>undefined});")
        page = ctx.new_page()

        def on_response(resp):
            try:
                if ("aweme/detail" in resp.url or "aweme/post" in resp.url) \
                        and resp.status == 200:
                    data = json.loads(resp.text())
                    if data.get("aweme_detail"):
                        cap["d"] = data["aweme_detail"]
            except Exception:
                pass

        page.on("response", on_response)
        page.goto(f"https://www.douyin.com/video/{aweme_id}",
                  wait_until="domcontentloaded", timeout=60000)
        page.wait_for_timeout(6000)

        if not cap.get("d"):
            try:
                embedded = page.evaluate(
                    "() => { const d = window.__UNIVERSAL_DATA_FOR_REHYDRATION__;"
                    " return d ? JSON.stringify(d) : null; }")
                if embedded:
                    scope = (json.loads(embedded).get("__DEFAULT_SCOPE__") or {})
                    for key in ("aweme_detail", "awemeInfo"):
                        node = scope.get(key)
                        if isinstance(node, dict) and node:
                            cap["d"] = node
                            break
                        if isinstance(node, list) and node:
                            cap["d"] = node[0]
                            break
            except Exception:
                pass
        browser.close()
    return cap.get("d")


def probe_ultra(uri):
    """探测 ratio=default 超高清流，返回 (url, bytes)"""
    if not uri:
        return None
    api = (f"https://aweme.snssdk.com/aweme/v1/play/"
           f"?video_id={uri}&ratio=default&line=0")
    req = urllib.request.Request(api, headers={
        "User-Agent": MOBILE_UA, "Referer": REFERER})
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            size = int(resp.headers.get("Content-Length") or 0)
            final = resp.geturl()
        if size > 0:
            return final, size
    except Exception:
        pass
    return None


def build_qualities(info):
    """按真实分辨率排序的清晰度列表"""
    rows = []
    video = info.get("video") or {}
    for rate in (video.get("bit_rate") or []):
        addr = rate.get("play_addr") or {}
        urls = addr.get("url_list") or []
        if not urls:
            continue
        url = urls[0]
        if "playwm" in url:
            url = url.replace("playwm", "play")
        rows.append({
            "tag": rate.get("gear_name") or "?",
            "br": rate.get("bit_rate") or 0,
            "size": addr.get("data_size") or 0,
            "url": url,
            "w": addr.get("width") or 0,
            "h": addr.get("height") or 0,
            "fps": rate.get("FPS") or 0,
        })
    rows.sort(key=lambda x: ((x.get("w") or 0) * (x.get("h") or 0), x.get("br") or 0),
                 reverse=True)

    uri = (video.get("play_addr") or {}).get("uri") or ""
    probed = probe_ultra(uri)
    if probed:
        rows.insert(0, {
            "tag": "UltraHD", "br": 10 ** 9, "size": probed[1], "url": probed[0],
            "w": video.get("width") or 0, "h": video.get("height") or 0,
            "fps": video.get("FPS") or 0,
        })
    for i, row in enumerate(rows):
        row["id"] = f"q{i}"
        wh = f"{row['w']}x{row['h']}" if row.get("w") else "未知"
        row["label"] = wh
        row["sizeText"] = (f"{row['size']/1024/1024:.1f}MB"
                           if row.get("size") else "-")
    return rows


def parse_args(argv):
    """拆分位置参数与 --flag value 形式的标志"""
    flags = {}
    rest = []
    i = 0
    while i < len(argv):
        token = argv[i]
        if token.startswith("--"):
            key = token[2:]
            if i + 1 < len(argv) and not argv[i + 1].startswith("--"):
                flags[key] = argv[i + 1]
                i += 2
            else:
                flags[key] = True
                i += 1
        else:
            rest.append(token)
            i += 1
    return rest, flags


def cmd_parse(argv):
    rest, flags = parse_args(argv)
    if not rest:
        fail("缺少链接参数")
    raw = rest[0]
    session_dir = flags.get("session-dir") or os.path.join(os.getcwd(), "_sessions")
    url = pick_url(raw)
    if not url:
        fail("没有识别到抖音链接")
    url = resolve_short(url)
    aweme_id = extract_id(url)
    if not aweme_id:
        fail("无法从链接中解析作品 ID")

    info = fetch_detail(aweme_id)
    if not info:
        fail("获取作品数据失败（链接失效或被风控）")

    video = info.get("video") or {}
    qualities = build_qualities(info)
    if not qualities:
        fail("未找到可用视频地址")

    token = os.urandom(8).hex()
    os.makedirs(session_dir, exist_ok=True)
    payload = {
        "awemeId": aweme_id,
        "title": (info.get("desc") or "").strip(),
        "author": ((info.get("author") or {}).get("nickname") or "").strip(),
        "duration": round((video.get("duration") or 0) / 1000, 2),
        "width": video.get("width") or 0,
        "height": video.get("height") or 0,
        "qualities": qualities,
    }
    path = os.path.join(session_dir, f"{token}.json")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False)
    os.replace(tmp, path)

    public = dict(payload)
    public["qualities"] = [
        {k: v for k, v in q.items() if k != "url"} for q in qualities]
    public["token"] = token
    public["ok"] = True
    emit(public)


def cmd_download(argv):
    rest, flags = parse_args(argv)
    if len(rest) < 2:
        fail("参数不足")
    token, quality_id = rest[0], rest[1]
    session_dir = flags.get("session-dir") or os.path.join(os.getcwd(), "_sessions")
    out_dir = flags.get("out") or os.getcwd()
    path = os.path.join(session_dir, f"{token}.json")
    if not os.path.exists(path):
        fail("解析结果已过期，请重新解析")
    with open(path, encoding="utf-8") as fh:
        payload = json.load(fh)
    target = next((q for q in payload["qualities"] if q["id"] == quality_id), None)
    if not target:
        fail("无效的清晰度选项")

    os.makedirs(out_dir, exist_ok=True)
    safe = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", payload["title"] or payload["awemeId"])[:70]
    tag = re.sub(r"[^\w\-]", "", target["tag"]) or "v"
    out_path = os.path.join(out_dir, f"{safe}_{tag}.mp4")

    total = target.get("size") or 0
    url = target["url"]
    curl = shutil.which("curl.exe") or shutil.which("curl")

    if curl:
        cmd = [curl, "-L", "--fail", "--silent", "--show-error",
               "--retry", "20", "--retry-all-errors", "--retry-delay", "2",
               "--speed-time", "20", "--speed-limit", "1024",
               "-C", "-", "-o", out_path, "--referer", REFERER, "-A", UA, url]
        proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL,
                                stderr=subprocess.PIPE, text=True,
                                encoding="utf-8", errors="replace")
        last = -1
        while proc.poll() is None:
            size = os.path.getsize(out_path) if os.path.exists(out_path) else 0
            if size != last:
                emit({"type": "progress", "got": size, "total": total})
                last = size
            time.sleep(0.25)
        if proc.poll() not in (0, None):
            err = (proc.stderr.read() or "").strip() if proc.stderr else ""
            emit({"type": "error",
                  "message": f"下载中断（{err[:120]}），可重试续传"})
            return
    else:
        emit({"type": "progress", "got": 0, "total": total})
        got = download_urllib(url, out_path)
        if got < 0:
            emit({"type": "error", "message": "下载失败"})
            return

    got = os.path.getsize(out_path) if os.path.exists(out_path) else 0
    if total and got < total:
        emit({"type": "error",
              "message": f"文件不完整 {got}/{total} 字节，请重试"})
        return
    probe = verify(out_path)
    if not probe:
        emit({"type": "error", "message": "文件校验未通过（可能是截断文件）"})
        return
    emit({"type": "done", "path": out_path, "bytes": got,
          "width": target.get("w"), "height": target.get("h"),
          "label": target.get("label"), "duration": payload.get("duration")})


def download_urllib(url, out_path):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA, "Referer": REFERER})
    try:
        with urllib.request.urlopen(req, timeout=120) as resp, \
                open(out_path, "wb") as fh:
            shutil.copyfileobj(resp, fh, 1024 * 256)
        return os.path.getsize(out_path)
    except Exception:
        return -1


def verify(path):
    """ffprobe 校验 mp4 是否完整"""
    exe = shutil.which("ffprobe.exe") or shutil.which("ffprobe")
    if not exe:
        return True
    try:
        out = subprocess.run(
            [exe, "-v", "error", "-select_streams", "v:0",
             "-show_entries", "stream=width,height",
             "-of", "csv=p=0", path],
            capture_output=True, text=True, timeout=60)
        return out.returncode == 0 and out.stdout.strip() != ""
    except Exception:
        return False


def main(argv):
    if len(argv) < 4:
        fail("参数不足")
    cmd = argv[0]
    if cmd == "parse":
        cmd_parse(argv[1:])
        return 0
    if cmd == "download":
        cmd_download(argv[1:])
        return 0
    fail(f"未知命令 {cmd}")


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except SystemExit:
        raise
    except Exception as exc:
        fail(f"{type(exc).__name__}: {exc}")
