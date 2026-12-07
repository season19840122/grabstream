#!/usr/bin/env python3
"""后台下载任务：按可用代理依次重试，避免端口变了就整单失败。

由 ytdlp_host.py 以子进程方式启动，参数是一个 JSON 字符串：
{args, site, direct, template, notify, url}
"""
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
NOTIFY_SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "notify_done.py")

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


def run(cfg):
    args = list(cfg.get("args") or [])
    template = cfg.get("template") or "%(title).80s [%(height)sp-%(format_id)s].%(ext)s"
    outtmpl = os.path.join(OUTROOT, template)
    extra = []
    if cfg.get("notify") is not False:
        extra = ["--exec", f"/usr/bin/python3 {NOTIFY_SCRIPT} {{}}"]

    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    nets = proxy_util.failover_nets(direct=bool(cfg.get("direct")))
    rc = 1
    for i, net in enumerate(nets):
        cmd = [YTDLP, *BASE_ARGS, "-o", outtmpl, *net, *args, *extra]
        with tempfile.TemporaryFile("w+", encoding="utf-8") as buf:
            buf.write(f"\n[{time.strftime('%Y-%m-%d %H:%M:%S')}] {' '.join(cmd)}\n")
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
        rc = proc.returncode
        if rc == 0:
            return 0
        # 只有代理本身连不上才换下一个；视频下架、需要登录之类的错误重试也没用。
        if proxy_util.is_proxy_error(output) and i + 1 < len(nets):
            continue
        return rc
    return rc


if __name__ == "__main__":
    sys.exit(run(json.loads(sys.argv[1])))
