#!/usr/bin/env python3
"""Chrome 原生消息宿主：读取视频可用格式，或交给本机 yt-dlp 下载。"""
import json
import os
import re
import struct
import subprocess
import sys
import time
import urllib.request
from urllib.parse import urlparse

import proxy_util

YTDLP = os.path.expanduser("~/.local/bin/yt-dlp")
LOG = os.path.expanduser("~/Library/Logs/ytdlp-rightclick.log")
OUTROOT = os.path.expanduser("~/Downloads")

OUT_VIDEO = "%(title).80s [%(height)sp-%(format_id)s].%(ext)s"
OUT_AUDIO = "%(title).80s [audio-%(format_id)s].%(ext)s"
OUT_SIDE = "%(title).80s.%(ext)s"
OUT_PLAYLIST = "%(playlist_index&{} - |)s%(title).80s [%(height)sp-%(format_id)s].%(ext)s"

NOTIFY_SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "notify_done.py")

SITE_MAP = [
    (("youtube.com", "youtu.be", "youtube-nocookie.com"), "YouTube"),
    (("bilibili.com", "b23.tv"), "B站"),
    (("douyin.com", "iesdouyin.com"), "抖音"),
    (("xiaohongshu.com", "xhslink.com"), "小红书"),
    (("weibo.com", "weibo.cn"), "微博"),
    (("tiktok.com",), "TikTok"),
    (("x.com", "twitter.com"), "X"),
    (("instagram.com",), "Instagram"),
    (("facebook.com", "fb.watch"), "Facebook"),
    (("vimeo.com",), "Vimeo"),
]

def quality_args(height):
    """优先不超过指定高度；站点没有这个档位时回落到最佳画质，而不是直接报错。"""
    cap = f"bv*[height<={height}]+ba/b[height<={height}]"
    return ["-f", f"{cap}/bv*+ba/b"]


QUALITY_ARGS = {
    "best": ["-f", "bv*+ba/b"],
    "2160": quality_args(2160),
    "1440": quality_args(1440),
    "1080": quality_args(1080),
    "720": quality_args(720),
    "480": quality_args(480),
    "audio": ["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0"],
}


def site_of(url):
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return None
    if not host:
        return None
    for domains, name in SITE_MAP:
        for d in domains:
            if host == d or host.endswith("." + d):
                return name
    return None


def outdir_for(site):
    os.makedirs(OUTROOT, exist_ok=True)
    return OUTROOT


DOMESTIC = {"B站", "抖音", "小红书", "微博"}

CN_HOSTS = (
    "bilibili.com", "douyin.com", "iesdouyin.com", "xiaohongshu.com", "xhslink.com",
    "weibo.com", "weibo.cn", "v.qq.com", "qq.com", "iqiyi.com", "youku.com",
    "mgtv.com", "sohu.com", "163.com", "ixigua.com", "kuaishou.com", "acfun.cn",
    "le.com", "pptv.com", "huya.com", "douyu.com", "yy.com", "bcy.net",
    "douyinvod.com", "douyinstatic.com", "douyinpic.com", "bytecdn.cn",
    "byteimg.com", "pstatp.com", "ixiguavideo.com",
)


def is_cn_host(url):
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return False
    if not host:
        return False
    if host.endswith(".cn"):
        return True
    return any(host == d or host.endswith("." + d) for d in CN_HOSTS)


def net_args(site):
    # 国内站点直连，避免走海外代理反而更慢或被风控；其余站点自动找可用代理。
    return proxy_util.net_args(direct=site in DOMESTIC)


def net_for(site, url):
    """已知站点沿用原有策略；未知站点按域名判断该不该走代理。"""
    if site:
        return net_args(site)
    return proxy_util.net_args(direct=is_cn_host(url))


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


def read_message():
    raw = sys.stdin.buffer.read(4)
    if len(raw) < 4:
        return None
    size = struct.unpack("=I", raw)[0]
    return json.loads(sys.stdin.buffer.read(size).decode("utf-8"))


def write_message(payload):
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("=I", len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def notify(text):
    safe = text.replace("\\", "\\\\").replace('"', '\\"')
    subprocess.Popen(
        ["osascript", "-e", f'display notification "{safe}" with title "抓流"'],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )


def fmt_size(f):
    return int(f.get("filesize") or f.get("filesize_approx") or 0)


def friendly_error(message):
    text = str(message or "")
    if proxy_util.is_proxy_error(text):
        note = proxy_util.switched_note()
        tail = f"；{note}" if note else ""
        return "本机代理连不上，请确认 VPN 客户端已启动" + tail
    if "Fresh cookies" in text and "Douyin" in text:
        return "抖音要求页面签名验证；请在抖音视频页保持播放器已加载，再从「抓流」面板下载"
    if "data center IP" in text or ("HTTP Error 403" in text and "Vimeo" in text):
        return "这个站点认为当前网络是机房 IP，请换住宅网络或关闭代理后重试"
    if "429" in text or "Too Many Requests" in text:
        return "站点限流了（HTTP 429），等几分钟再试；登录对应站点后成功率更高"
    if "IP address is blocked" in text or "blocked your IP" in text:
        return "站点封了当前网络的 IP，请换一个代理节点再试"
    if "No video formats found" in text:
        return "没找到可下载的视频：这条大概是图文笔记，或者视频需要登录后才能观看"
    if "No video could be found" in text or "Unable to find video" in text:
        return "这个页面里没有视频，可能是图文内容、视频已删除，或需要登录"
    if "Sign in to confirm" in text or "login required" in text.lower():
        return "这个视频需要登录后才能访问，请先在 Chrome 里登录对应站点"
    if "Private video" in text:
        return "这是私密视频，当前账号没有访问权限"
    if "Video unavailable" in text or "This video is unavailable" in text:
        return "视频不存在、已删除或当前地区不可用"
    return text[:220]


def safe_stem(text):
    stem = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", str(text or "")).strip(" .")
    return stem[:80]


def codec_label(vcodec):
    v = (vcodec or "").lower()
    if v.startswith("avc") or "h264" in v:
        return "H.264"
    if v.startswith("hvc") or v.startswith("hev") or "hevc" in v or "h265" in v:
        return "HEVC"
    if v.startswith("vp9") or v.startswith("vp09"):
        return "VP9"
    if v.startswith("av01"):
        return "AV1"
    if v.startswith("vp8"):
        return "VP8"
    return (vcodec or "").split(".")[0] or "未知"


CODEC_RANK = {"H.264": 0, "HEVC": 1, "VP9": 2, "AV1": 3}


def pick_audio(formats):
    audio = [
        f for f in formats
        if f.get("vcodec") in (None, "none") and f.get("acodec") not in (None, "none")
    ]
    if not audio:
        return None
    # 合并进 MP4 时 m4a 兼容性最好；同优先级再比码率。
    audio.sort(
        key=lambda f: (
            1 if f.get("ext") in ("m4a", "mp4") else 0,
            f.get("abr") or f.get("tbr") or 0,
        ),
        reverse=True,
    )
    return audio[0]


def video_score(f):
    proto = 1 if f.get("protocol") in ("http", "https") else 0
    known = 1 if (f.get("filesize") or f.get("filesize_approx")) else 0
    return (proto, known, f.get("tbr") or 0, f.get("fps") or 0)


def extractor_label(info, url):
    key = info.get("extractor_key") or info.get("extractor") or "Generic"
    if str(key).lower() in ("generic", "url"):
        host = (urlparse(info.get("webpage_url") or url).hostname or "").replace("www.", "")
        return host or "本页视频"
    return str(key)


def probe_attempts(site, url):
    if site:
        return proxy_util.failover_nets(direct=site in DOMESTIC)
    # 未知站点：先直连，失败再依次试可用的本地代理。
    if is_cn_host(url):
        return [["--proxy", ""]]
    return [["--proxy", ""], *proxy_util.failover_nets()]


def probe(url, site):
    info = None
    last_msg = "获取视频信息失败"
    attempts = probe_attempts(site, url)
    for i, net in enumerate(attempts):
        cmd = [YTDLP, *BASE_ARGS, "--no-playlist", "--no-warnings", *net, "-J", url]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180, env=env_with_path())
        except subprocess.TimeoutExpired:
            last_msg = "读取超时（180 秒），这个页面可能需要登录或网络不通"
            continue
        if proc.returncode != 0:
            lines = [l for l in (proc.stderr or "").strip().splitlines() if l.strip()]
            raw = "\n".join(lines[-3:])
            more = i + 1 < len(attempts)
            if more and proxy_util.is_proxy_error(raw):
                last_msg = "代理连不上，正在换下一个可用代理"
                continue
            last_msg = friendly_error(lines[-1] if lines else last_msg)
            # 已知站点只对代理故障重试；未知站点首次是直连，失败后值得再试代理。
            if more and not site:
                continue
            break
        try:
            info = json.loads(proc.stdout)
        except json.JSONDecodeError:
            last_msg = "yt-dlp 返回的不是 JSON，可能被站点风控拦截"
            continue
        break
    if info is None:
        return {"ok": False, "message": last_msg}
    formats = info.get("formats") or []
    audio = pick_audio(formats)
    audio_size = fmt_size(audio) if audio else 0

    grouped = {}
    for f in formats:
        h = f.get("height")
        vcodec = f.get("vcodec")
        # 有些站点（如 Facebook）不返回 vcodec，只给 video_ext，不能因此丢掉视频档位
        if vcodec == "none" or (vcodec is None and f.get("video_ext") in (None, "none")):
            continue
        fps = int(round(f.get("fps") or 0))
        note = f.get("format_note") or ""
        # Facebook 等站点只给 sd/hd 标签而没有分辨率，用标签区分档位
        key = (int(h), codec_label(vcodec), fps, "") if h else (
            0, codec_label(vcodec), 0, note or f.get("format_id") or "",
        )
        if key not in grouped or video_score(f) > video_score(grouped[key]):
            grouped[key] = f

    variants = []
    duration = info.get("duration") or 0
    for (h, codec, fps, note_key), f in sorted(
        grouped.items(),
        key=lambda kv: (-kv[0][0], -kv[0][2], CODEC_RANK.get(kv[0][1], 9), kv[0][1], kv[0][3]),
    ):
        size = fmt_size(f)
        if not size and duration:
            size = int((f.get("tbr") or 0) * 1000 / 8 * duration)
        variants.append({
            "formatId": f.get("format_id"),
            "height": h,
            "width": f.get("width") or 0,
            "fps": fps,
            "ext": (f.get("ext") or "mp4").upper(),
            "vcodec": codec,
            "dynamicRange": f.get("dynamic_range") or "SDR",
            "size": size + audio_size,
            "videoSize": size,
            "note": note_key or f.get("format_note") or "",
        })
    variants = variants[:30]

    audio_list = []
    seen_audio = set()
    for f in formats:
        if f.get("vcodec") not in (None, "none") or f.get("acodec") in (None, "none"):
            continue
        key = (f.get("ext"), f.get("abr"))
        if key in seen_audio:
            continue
        seen_audio.add(key)
        audio_list.append({
            "formatId": f.get("format_id"),
            "ext": (f.get("ext") or "").upper(),
            "abr": round(f.get("abr") or f.get("tbr") or 0),
            "size": fmt_size(f),
        })
    audio_list.sort(key=lambda a: a["abr"], reverse=True)

    subs = []
    for lang, tracks in (info.get("subtitles") or {}).items():
        if tracks:
            subs.append({"lang": lang, "name": tracks[0].get("name") or lang, "auto": False})
    for lang, tracks in (info.get("automatic_captions") or {}).items():
        if tracks and not any(s["lang"] == lang for s in subs):
            subs.append({"lang": lang, "name": tracks[0].get("name") or lang, "auto": True})
    preferred = {"zh", "zh-cn", "zh-hans", "zh-tw", "zh-hant", "en", "ja", "ko"}
    subs.sort(key=lambda s: (
        s["auto"],
        0 if s["lang"].lower() in preferred else 1,
        s["lang"],
    ))

    return {
        "ok": True,
        "site": site or extractor_label(info, url),
        "extractor": info.get("extractor_key") or info.get("extractor"),
        "id": info.get("id"),
        "title": info.get("title"),
        "channel": info.get("channel") or info.get("uploader"),
        "duration": info.get("duration"),
        "thumbnail": info.get("thumbnail"),
        "isLive": bool(info.get("is_live")),
        "variants": variants,
        "audio": audio_list[:8],
        "bestAudioId": audio.get("format_id") if audio else None,
        "subtitles": subs[:40],
        "thumbs": thumb_list(info),
        "heightList": sorted({v["height"] for v in variants}, reverse=True),
    }


def run_ytdlp(args, site, template=OUT_VIDEO, notify_file=True, url=None):
    target = url or (args[-1] if args else "")
    outdir_for(site)
    direct = bool(site in DOMESTIC) or (not site and is_cn_host(target))
    job = os.path.join(os.path.dirname(os.path.abspath(__file__)), "download_job.py")
    cfg = json.dumps({
        "args": args, "site": site, "direct": direct,
        "template": template, "notify": notify_file, "url": target,
    }, ensure_ascii=False)
    subprocess.Popen(
        ["/usr/bin/python3", job, cfg],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL, start_new_session=True, env=env_with_path(),
    )


TRIM_RE = re.compile(r"^\d{1,2}(:\d{2}){1,2}(\.\d+)?$")
MP3_RATES = {"64", "128", "192", "256", "320"}


def trim_args(start, end):
    if not start and not end:
        return []
    if not (start and end and TRIM_RE.match(start) and TRIM_RE.match(end)):
        raise ValueError("裁剪时间格式应为 00:01:30")
    return ["--download-sections", f"*{start}-{end}", "--force-keyframes-at-cuts"]


def thumb_list(info):
    seen = set()
    out = []
    for t in reversed(info.get("thumbnails") or []):
        url = t.get("url")
        w = t.get("width") or 0
        h = t.get("height") or 0
        if not url or (w, h) in seen:
            continue
        seen.add((w, h))
        ext = os.path.splitext(urlparse(url).path)[1].lstrip(".").lower() or "jpg"
        if ext == "jpeg":
            ext = "jpg"
        out.append({"url": url, "width": w, "height": h, "ext": ext})
    out.sort(key=lambda t: (t["width"] * t["height"]), reverse=True)
    labels = ["最高画质", "中等", "小图"]
    for i, t in enumerate(out[:3]):
        t["label"] = labels[i]
    return out[:3]


def save_thumb(thumb_url, title):
    os.makedirs(OUTROOT, exist_ok=True)
    req = urllib.request.Request(thumb_url, headers={
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
    })
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = resp.read()
    ext = os.path.splitext(urlparse(thumb_url).path)[1].lower()
    if ext not in (".jpg", ".jpeg", ".png", ".webp"):
        ext = ".jpg"
    safe = re.sub(r'[\\/:*?"<>|]+', "_", (title or "cover"))[:80]
    path = os.path.join(OUTROOT, f"{safe} [封面]{ext}")
    with open(path, "wb") as fh:
        fh.write(data)
    return path


msg = read_message() or {}
action = msg.get("action") or "download"
url = (msg.get("url") or "").strip()
site = site_of(url) or str(msg.get("site") or "").strip() or None
do_notify = msg.get("notify") is not False


def toast(text):
    if do_notify:
        notify(text)

if action == "probe":
    try:
        write_message(probe(url, site))
    except Exception as exc:  # noqa: BLE001
        write_message({"ok": False, "message": str(exc)[:200]})
    sys.exit(0)

if action == "subtitle":
    lang = str(msg.get("lang") or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,20}", lang):
        write_message({"ok": False, "message": "字幕语言无效"})
        sys.exit(0)
    fmt = str(msg.get("format") or "srt").lower()
    if fmt not in ("srt", "vtt"):
        fmt = "srt"
    args = [
        "--no-playlist", "--skip-download",
        "--write-subs", "--write-auto-subs", "--sub-langs", lang,
        "--convert-subs", fmt, url,
    ]
    run_ytdlp(args, site, OUT_SIDE, notify_file=False)
    write_message({"ok": True, "message": f"已开始下载字幕（{lang} · {fmt.upper()}）"})
    toast(f"已开始下载字幕（{lang} · {fmt.upper()}）")
    sys.exit(0)

if action == "thumbnail":
    thumb_url = str(msg.get("thumbUrl") or "").strip()
    if thumb_url.startswith(("http://", "https://")):
        try:
            path = save_thumb(thumb_url, msg.get("title") or "")
        except Exception as exc:  # noqa: BLE001
            write_message({"ok": False, "message": "封面下载失败：" + str(exc)[:120]})
            sys.exit(0)
        write_message({"ok": True, "message": "封面已保存到 ~/Downloads/" + os.path.basename(path)})
        toast("封面已保存到下载文件夹")
        sys.exit(0)
    args = ["--no-playlist", "--skip-download", "--write-thumbnail",
            "--convert-thumbnails", "jpg", url]
    run_ytdlp(args, site, OUT_SIDE, notify_file=False)
    write_message({"ok": True, "message": "已开始下载封面"})
    toast("已开始下载封面")
    sys.exit(0)

format_id = str(msg.get("formatId") or "").strip()
audio_id = str(msg.get("audioId") or "").strip()
kind = msg.get("kind")

if kind == "direct":
    if url.startswith(("blob:", "data:", "about:", "javascript:")):
        write_message({"ok": False, "message": "这是浏览器内部地址（blob/data），无法直接下载，请改用「整个页面（通用解析）」"})
        sys.exit(0)
    referer = str(msg.get("referer") or "").strip()
    args = ["--no-playlist"]
    if referer.startswith(("http://", "https://")):
        args += ["--referer", referer]
    args.append(url)
    title = safe_stem(msg.get("title"))
    template = f"{title}.%(ext)s" if title else OUT_SIDE
    run_ytdlp(args, site, template, notify_file=do_notify, url=url)
    write_message({"ok": True, "message": "已开始下载直链文件"})
    toast("已开始下载直链文件，完成后在 ~/Downloads")
    sys.exit(0)

if kind == "audio-format" and re.fullmatch(r"[\w.-]{1,80}", format_id):
    args = ["-f", format_id + "/ba"]
elif kind == "video-only":
    # 只要画面：需要站点提供独立视频轨（YouTube/B站等 DASH 站点可以）
    args = ["-f", "bv*"]
elif kind == "playlist":
    args = ["-f", "bv*+ba/b", "-I", "1:50"]
elif re.fullmatch(r"[\w.-]{1,80}", format_id):
    audio = audio_id if re.fullmatch(r"[\w.-]{1,80}", audio_id) else "bestaudio"
    args = ["-f", f"{format_id}+{audio}/{format_id}/best"]
elif kind == "audio":
    args = None
else:
    quality = str(msg.get("quality") or "best")
    if quality.isdigit():
        args = quality_args(quality)
    else:
        args = QUALITY_ARGS.get(quality, QUALITY_ARGS["best"])

try:
    cuts = trim_args(str(msg.get("trimStart") or "").strip(), str(msg.get("trimEnd") or "").strip())
except ValueError as exc:
    write_message({"ok": False, "message": str(exc)})
    sys.exit(0)

if kind == "playlist":
    template = OUT_PLAYLIST
    run_ytdlp([*args, *cuts, url], site, template, notify_file=do_notify, url=url)
    write_message({"ok": True, "message": "已开始下载合集（最多 50 个）"})
    toast("已开始下载合集")
    sys.exit(0)

if kind == "audio":
    rate = str(msg.get("bitrate") or "320")
    if rate not in MP3_RATES:
        rate = "320"
    job = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mp3_job.py")
    cfg = json.dumps({
        "url": url, "site": site, "bitrate": rate, "cuts": cuts,
        "direct": bool(site in DOMESTIC) or (not site and is_cn_host(url)),
        "notify": do_notify,
    }, ensure_ascii=False)
    subprocess.Popen(
        ["/usr/bin/python3", job, cfg],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL, start_new_session=True,
    )
    write_message({"ok": True, "message": f"已开始提取 MP3（{rate} kbps）"})
    toast(f"已开始提取 MP3（{rate} kbps），完成后在 ~/Downloads")
    sys.exit(0)

template = OUT_AUDIO if kind in ("audio", "audio-format") else OUT_VIDEO
run_ytdlp(["--no-playlist", *args, *cuts, url], site, template, notify_file=do_notify, url=url)

if kind == "audio-format":
    label = "原音轨"
elif kind == "video-only":
    label = "仅视频（无音轨）"
elif format_id:
    label = "所选格式"
elif kind == "audio":
    label = "仅音频 MP3"
else:
    quality = str(msg.get("quality") or "best")
    label = quality + "p" if quality.isdigit() else {
        "best": "最佳画质", "2160": "4K", "1440": "2K",
        "1080": "1080p", "720": "720p", "480": "480p",
    }.get(quality, quality)
write_message({"ok": True, "message": f"已开始下载（{label}）"})
toast(f"已开始下载（{label}），完成后在 ~/Downloads")
