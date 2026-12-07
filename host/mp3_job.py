#!/usr/bin/env python3
"""后台 MP3 任务：先下原始音轨，再用 ffmpeg 转成指定 CBR 码率的 MP3。

yt-dlp 自带的 --audio-format mp3 走的是 VBR（-q:a），指定的 -b:a 会被覆盖，
所以这里自己转一次，保证 320/256/192/128/64 真的生效。
"""
import glob
import json
import os
import subprocess
import sys
import tempfile
import time

import proxy_util

YTDLP = os.path.expanduser("~/.local/bin/yt-dlp")
LOG = os.path.expanduser("~/Library/Logs/ytdlp-rightclick.log")
OUTROOT = os.path.expanduser("~/Downloads")
FFMPEG = "/opt/homebrew/bin/ffmpeg"
DOMESTIC = {"B站", "抖音", "小红书", "微博"}

BASE_ARGS = [
    "--ignore-config",
    "--cookies-from-browser", "chrome",
    "--merge-output-format", "mp4",
]


def env_with_path():
    env = dict(os.environ)
    env["PATH"] = ":".join([
        os.path.expanduser("~/.deno/bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        env.get("PATH", "/usr/bin:/bin"),
    ])
    return env


def net_args(site):
    return proxy_util.net_args(direct=site in DOMESTIC)


def notify(text):
    safe = text.replace("\\", "\\\\").replace('"', '\\"')
    subprocess.Popen(
        ["osascript", "-e", f'display notification "{safe}" with title "抓流"'],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )


def run(cfg):
    url = cfg["url"]
    site = cfg["site"]
    rate = cfg.get("bitrate") or "320"
    cuts = cfg.get("cuts") or []
    direct = bool(cfg.get("direct")) or site in DOMESTIC
    want_notify = cfg.get("notify") is not False
    tmpdir = tempfile.mkdtemp(prefix="ytdlp-mp3-")
    template = os.path.join(tmpdir, "%(title).80s [audio-%(format_id)s].%(ext)s")
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    nets = proxy_util.failover_nets(direct=direct)
    for i, net in enumerate(nets):
        cmd = [YTDLP, *BASE_ARGS, "--no-playlist", "-f", "ba/b",
               "-o", template, *net, *cuts, url]
        with tempfile.TemporaryFile("w+", encoding="utf-8") as buf:
            buf.write(f"\n[{time.strftime('%Y-%m-%d %H:%M:%S')}] MP3 {rate}k "
                      f"{' '.join(cmd)}\n")
            buf.flush()
            proc = subprocess.run(
                cmd, stdout=buf, stderr=subprocess.STDOUT,
                stdin=subprocess.DEVNULL, env=env_with_path(), check=False,
            )
            buf.write(f"\n[rc={proc.returncode}]\n")
            buf.seek(0)
            output = buf.read()[-8000:]
        with open(LOG, "a", encoding="utf-8") as log:
            log.write(output)
        if proc.returncode == 0:
            break
        if proxy_util.is_proxy_error(output) and i + 1 < len(nets):
            continue
        break

    files = [f for f in glob.glob(os.path.join(tmpdir, "*"))
             if os.path.isfile(f) and not f.endswith((".part", ".ytdl"))]
    os.makedirs(OUTROOT, exist_ok=True)
    for src in files:
        stem = os.path.splitext(os.path.basename(src))[0]
        dst = os.path.join(OUTROOT, stem + ".mp3")
        proc = subprocess.run(
            [FFMPEG, "-y", "-v", "error", "-i", src,
             "-vn", "-c:a", "libmp3lame", "-b:a", f"{rate}k", "-ar", "44100", dst],
            capture_output=True, text=True,
        )
        with open(LOG, "a", encoding="utf-8") as log:
            log.write(f"[MP3] {os.path.basename(dst)} rc={proc.returncode} {proc.stderr[-300:]}\n")
        if proc.returncode == 0:
            if want_notify:
                notify(f"MP3 已保存：{os.path.basename(dst)}")
        try:
            os.remove(src)
        except OSError:
            pass
    try:
        os.rmdir(tmpdir)
    except OSError:
        pass


if __name__ == "__main__":
    run(json.loads(sys.argv[1]))
