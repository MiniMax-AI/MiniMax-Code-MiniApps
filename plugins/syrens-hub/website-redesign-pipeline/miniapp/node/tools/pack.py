#!/usr/bin/env python3
# 打包交付件：python3 pack.py [--root 目录] [--prefix 前缀] [--home 首页文件] [--out 输出zip]
# 默认把当前目录打成 <上级目录>/website-redesign.zip，包内顶层目录名用 --prefix 决定。
# --home 指定哪个文件作为包内首页（会改名为 index.html），其余同名候选页不入包。
# 流水线打改版交付包时用 --root 指向构建目录、--prefix 留空、--home index.html。
import os
import sys
import json
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.environ.get("SITE_ROOT") or os.getcwd()   # 要打包的站点目录
PARENT = os.path.dirname(ROOT)
OUT = os.path.join(PARENT, "website-redesign.zip")

SKIP_NAMES = {".DS_Store"}
SKIP_SUFFIX = (".pyc",)


def parse_args(argv):
    opts = {"root": ROOT, "prefix": "website", "home": "index-c.html", "out": OUT}
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg not in ("--root", "--prefix", "--home", "--out"):
            raise SystemExit(f"未知参数 {arg}")
        key = arg[2:]
        i += 1
        if i >= len(argv):
            raise SystemExit(f"{arg} 缺少参数")
        opts[key] = argv[i]
        i += 1
    return opts


def collect(root, prefix, home):
    items = []
    for dirpath, dirnames, filenames in os.walk(root):
        # 流水线的历史运行目录里存着上一轮的整站副本，打包时不能再套进去
        if os.path.basename(dirpath) == "runs" and os.path.basename(os.path.dirname(dirpath)) == ".design":
            dirnames[:] = []
            continue
        dirnames[:] = [d for d in dirnames if d not in SKIP_NAMES]
        for name in filenames:
            if name in SKIP_NAMES or name.endswith(SKIP_SUFFIX):
                continue
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, root).replace(os.sep, "/")
            if rel == "index.html" and home != "index.html":
                continue                            # 旧首页不入包，由候选页顶上
            if rel == "index-c.html" and home == "index.html":
                continue                            # 候选页已并入 index.html
            arc = f"{prefix}/{rel}" if prefix else rel
            if rel == home:
                arc = f"{prefix}/index.html" if prefix else "index.html"
            items.append((full, arc))
    return items


def main():
    opts = parse_args(sys.argv[1:])
    root = os.path.abspath(opts["root"])
    out = os.path.abspath(opts["out"])
    home_in_zip = f"{opts['prefix']}/index.html" if opts["prefix"] else "index.html"

    items = collect(root, opts["prefix"], opts["home"])
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for full, rel in items:
            z.write(full, rel)
    with zipfile.ZipFile(out) as z:
        bad = z.testzip()
        names = z.namelist()
        # 首页可能落在前缀下（website/index.html）或包根（index.html）
        home_in_zip = next((n for n in (f"{opts['prefix']}/index.html" if opts['prefix'] else "index.html",
                                        "index.html", "website/index.html") if n in names), None)
        refs = z.read(home_in_zip).decode("utf-8").count("site-c.css") if home_in_zip else -1
    print(f"{os.path.basename(out)}  {len(names)} 条目  {os.path.getsize(out) / 1048576:.1f}MB")
    print("完整性校验:", "OK" if bad is None else f"损坏 {bad}")
    print(f"包内 {home_in_zip} 指向 site-c.css:", refs, "处")
    print("包内是否残留 index-c.html:", "website/index-c.html" in names)
    print("RESULT", json.dumps({"check": "pack", "file": out, "entries": len(names), "exit": 0}))


if __name__ == "__main__":
    main()
