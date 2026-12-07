#!/usr/bin/env python3
"""yt-dlp --exec 回调：下载完成后发一条系统通知。"""
import os
import subprocess
import sys


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else ""
    name = os.path.basename(path) or "文件"
    safe = name.replace("\\", "\\\\").replace('"', '\\"')[:120]
    subprocess.Popen(
        ["osascript", "-e", f'display notification "{safe}" with title "抓流 下载完成"'],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


if __name__ == "__main__":
    main()
