#!/usr/bin/env python3
"""本地代理自动发现，不依赖任何固定端口。

候选顺序（越靠前越优先）：
1. 环境变量 GRABSTREAM_PROXY（可写多个，逗号分隔；direct 表示强制直连）
2. ~/.config/grab-stream/proxy（一行，例如 http://127.0.0.1:7890 或 direct）
3. ~/.config/yt-dlp/config 里的 --proxy
4. macOS 系统代理（scutil --proxy）
5. 本机正在监听、且属于已知代理客户端的端口（Clash/Mihomo/V2Ray/Xray/sing-box…）
6. 本机其余正在监听的端口（逐个验证，能出网才算数）
7. 直连

每个候选都要真正发一次 CONNECT / SOCKS5 连接出去，只认能出网的，不认“端口开着”。
"""
import concurrent.futures
import os
import re
import socket
import subprocess
import time
from urllib.parse import urlparse

CACHE_TTL = 60
TCP_TIMEOUT = 0.3
CONNECT_TIMEOUT = 1.2
CONNECT_TARGET = ("www.youtube.com", 443)
MAX_CANDIDATES = 40
MAX_FAILOVER = 3
BATCH = 6
MAX_BATCHES = 4

# 各家代理客户端最常用的监听端口，排在前面先试，命中率高
COMMON_PORTS = (
    1080, 1081, 1086, 1087, 1088, 1089,
    7890, 7891, 7892, 7893, 7897, 7898,
    8080, 8118, 8889, 9090, 6152, 6153,
    20171, 20172, 2080, 2081, 10808, 10809, 10810,
)

CONFIG_PATH = os.path.expanduser("~/.config/grab-stream/proxy")
YTDLP_CONFIG = os.path.expanduser("~/.config/yt-dlp/config")

DIRECT_WORDS = {"", "direct", "none", "off", "no", "0", "false", "直连"}

# 进程名 -> 界面上显示的名字。命中说明这个端口很可能就是代理。
PROXY_PROCESS_HINTS = (
    ("verge-mihomo", "Clash Verge"),
    ("mihomo", "Mihomo"),
    ("clash", "Clash"),
    ("sing-box", "sing-box"),
    ("singbox", "sing-box"),
    ("xray", "Xray"),
    ("v2ray", "V2Ray"),
    ("v2rayn", "v2rayN"),
    ("qv2ray", "Qv2ray"),
    ("flclash", "FlClash"),
    ("surge", "Surge"),
    ("stash", "Stash"),
    ("shadowsocks", "Shadowsocks"),
    ("ss-local", "Shadowsocks"),
    ("trojan", "Trojan"),
    ("hysteria", "Hysteria"),
    ("naive", "Naive"),
    ("gost", "gost"),
    ("karing", "Karing"),
    ("hiddify", "Hiddify"),
    ("nekobox", "NekoBox"),
    ("nekoray", "NekoRay"),
    ("outline", "Outline"),
    ("privoxy", "Privoxy"),
    ("squid", "Squid"),
    ("tun2socks", "tun2socks"),
)

_RESOLVED = {"ts": 0.0, "url": "", "source": "", "first": ""}
_VERIFY_CACHE = {}
_PORTS_CACHE = {"ts": 0.0, "ports": []}


def _now():
    return time.time()


def normalize(value):
    """把 '10809' / '127.0.0.1:10809' / 'socks5://host:port' 统一成 URL。"""
    raw = str(value or "").strip().strip("\"'")
    if raw.lower() in DIRECT_WORDS:
        return ""
    if raw.isdigit():
        raw = "127.0.0.1:" + raw
    if "://" not in raw:
        raw = "http://" + raw
    try:
        parsed = urlparse(raw)
        host = parsed.hostname
    except ValueError:
        return ""
    if not host:
        return ""
    scheme = (parsed.scheme or "http").lower()
    if scheme not in ("http", "https", "socks5", "socks5h", "socks4"):
        scheme = "http"
    try:
        port = parsed.port or (1080 if scheme.startswith("socks") else 8080)
    except ValueError:
        return ""
    return f"{scheme}://{host}:{port}"


def _endpoint(url):
    parsed = urlparse(url)
    return parsed.hostname or "127.0.0.1", parsed.port or 80


def _label_for(proc):
    low = (proc or "").lower()
    for key, label in PROXY_PROCESS_HINTS:
        if key in low:
            return label
    return ""


def listening_ports(force=False):
    """拿到本机正在监听的 TCP 端口和所属进程名。

    用 lsof 而不是 netstat：netstat 的输出在管道里会被截断，lsof 更稳定。
    返回 [{"port": int, "proc": str, "label": str}]，代理类进程排在前面。
    """
    if not force and _PORTS_CACHE["ports"] and _now() - _PORTS_CACHE["ts"] < CACHE_TTL:
        return _PORTS_CACHE["ports"]
    try:
        out = subprocess.run(
            ["/usr/sbin/lsof", "+c", "0", "-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"],
            capture_output=True, text=True, timeout=6,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        out = ""
    rows = []
    proc = ""
    for line in out.splitlines():
        if not line:
            continue
        tag, value = line[0], line[1:]
        if tag == "c":
            proc = value
        elif tag == "n":
            host, _, port = value.rpartition(":")
            if not port.isdigit():
                continue
            host = host.strip("[]")
            if host not in ("127.0.0.1", "*", "0.0.0.0", "localhost", "::1", "::"):
                continue
            rows.append({"port": int(port), "proc": proc, "label": _label_for(proc)})
    seen = set()
    ports = []
    for row in rows:
        # 低端口只有明确认出是代理客户端时才留（例如某些工具会占 80/443/1080 附近），
        # 否则跳过系统服务，避免把 SSH、AirPlay 之类当成代理去试。
        if row["port"] in seen or (row["port"] < 1024 and not row["label"]):
            continue
        seen.add(row["port"])
        ports.append(row)
    common = {p: i for i, p in enumerate(COMMON_PORTS)}
    # 排序：认得出的代理进程 > 常见代理端口 > 其余端口
    ports.sort(key=lambda r: (
        0 if r["label"] else (1 if r["port"] in common else 2),
        common.get(r["port"], r["port"]),
    ))
    _PORTS_CACHE.update({"ts": _now(), "ports": ports})
    return ports


def _tcp_open(host, port):
    try:
        with socket.create_connection((host, port), timeout=TCP_TIMEOUT):
            return True
    except OSError:
        return False


def _http_connect(host, port):
    target = f"{CONNECT_TARGET[0]}:{CONNECT_TARGET[1]}"
    try:
        with socket.create_connection((host, port), timeout=CONNECT_TIMEOUT) as sock:
            sock.settimeout(CONNECT_TIMEOUT)
            sock.sendall(
                f"CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n"
                "Proxy-Connection: keep-alive\r\n\r\n".encode()
            )
            head = sock.recv(64).decode("latin-1", "replace")
            return " 200" in head.split("\r\n", 1)[0]
    except OSError:
        return False


def _socks_connect(host, port):
    """完整 SOCKS5 无认证 + CONNECT，确认它真的能出网。"""
    try:
        with socket.create_connection((host, port), timeout=CONNECT_TIMEOUT) as sock:
            sock.settimeout(CONNECT_TIMEOUT)
            sock.sendall(b"\x05\x01\x00")
            if sock.recv(2) != b"\x05\x00":
                return False
            name = CONNECT_TARGET[0].encode()
            req = b"\x05\x01\x00\x03" + bytes([len(name)]) + name
            req += CONNECT_TARGET[1].to_bytes(2, "big")
            sock.sendall(req)
            reply = sock.recv(10)
            return len(reply) >= 2 and reply[0] == 5 and reply[1] == 0
    except OSError:
        return False


def verify(host, port, force=False):
    """返回可用协议 URL（http:// 或 socks5h://），都不可用返回空串。"""
    key = (host, port)
    hit = _VERIFY_CACHE.get(key)
    if not force and hit and _now() - hit[0] < CACHE_TTL:
        return hit[1]
    url = ""
    if _tcp_open(host, port):
        if _http_connect(host, port):
            url = f"http://{host}:{port}"
        elif _socks_connect(host, port):
            url = f"socks5h://{host}:{port}"
    _VERIFY_CACHE[key] = (_now(), url)
    return url


def _config_file_proxy():
    try:
        with open(CONFIG_PATH, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                if line.lower() in DIRECT_WORDS:
                    return ""
                return normalize(line)
    except OSError:
        pass
    return ""


def ytdlp_config_proxy():
    try:
        with open(YTDLP_CONFIG, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                parts = line.split(None, 1)
                if len(parts) == 2 and parts[0] == "--proxy":
                    return normalize(parts[1])
    except OSError:
        pass
    return ""


def system_proxies():
    """读 macOS 系统代理。返回 [(url, 描述)]，HTTP 优先于 SOCKS。"""
    try:
        out = subprocess.run(
            ["scutil", "--proxy"], capture_output=True, text=True, timeout=5,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    fields = {}
    for line in out.splitlines():
        m = re.match(r"\s*([A-Za-z]+)\s*:\s*(.+?)\s*$", line)
        if m:
            fields[m.group(1)] = m.group(2)
    found = []
    for prefix, scheme, label in (
        ("HTTPS", "http", "系统代理"),
        ("HTTP", "http", "系统代理"),
        ("SOCKS", "socks5h", "系统 SOCKS"),
    ):
        if fields.get(prefix + "Enable") == "1":
            host = fields.get(prefix + "Proxy") or "127.0.0.1"
            port = fields.get(prefix + "Port") or ""
            if port.isdigit():
                found.append((normalize(f"{scheme}://{host}:{port}"), label))
    return found


def env_proxies():
    raw = os.environ.get("GRABSTREAM_PROXY", "")
    out = []
    for item in re.split(r"[,;\s]+", raw):
        item = item.strip()
        if not item:
            continue
        if item.lower() in ("direct", "none", "off"):
            out.append(("", "环境变量指定直连"))
            continue
        url = normalize(item)
        if url:
            out.append((url, "环境变量"))
    return out


def _dedupe(pairs):
    seen = set()
    out = []
    for url, source in pairs:
        if url in seen:
            continue
        seen.add(url)
        out.append((url, source))
    return out


def candidates(force=False):
    """按优先级返回候选，最后一项一定是直连。"""
    pairs = list(env_proxies())
    if any(not url for url, _ in pairs):
        return [("", "环境变量指定直连")]

    cfg_file = _config_file_proxy()
    if cfg_file:
        pairs.append((cfg_file, "配置文件"))
    cfg = ytdlp_config_proxy()
    if cfg:
        pairs.append((cfg, "yt-dlp 配置"))
    pairs.extend(system_proxies())

    ports = listening_ports(force)
    for row in ports:
        if row["label"]:
            pairs.append((f"http://127.0.0.1:{row['port']}", row["label"]))
    for row in ports:
        if not row["label"]:
            pairs.append((f"http://127.0.0.1:{row['port']}", f"本地端口 {row['port']}"))

    pairs = _dedupe(pairs)
    if not any(not url for url, _ in pairs):
        pairs.append(("", "直连"))
    return pairs[:MAX_CANDIDATES]


def _verify_batch(pairs, force):
    """并发验证一批候选，返回 {原始 url: 可用 url}（不可用为空串）。"""
    if not pairs:
        return {}
    results = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, len(pairs))) as pool:
        futures = {
            pool.submit(verify, _endpoint(url)[0], _endpoint(url)[1], force): url
            for url, _ in pairs
        }
        for fut in concurrent.futures.as_completed(futures):
            try:
                results[futures[fut]] = fut.result()
            except Exception:  # noqa: BLE001
                results[futures[fut]] = ""
    return results


def _live_pairs(force=False, limit=MAX_FAILOVER):
    """按优先级返回 [(可用代理 URL, 来源说明)]，最多 limit 个。

    分批验证：先试前 BATCH 个，命中够了就停，避免每次探测都等所有端口超时。
    注意 verify() 可能把 http 候选换成 socks5h://，所以来源要按候选反查，
    不能拿返回的 URL 去候选表里直接匹配。
    """
    pairs = [p for p in candidates(force) if p[0]]
    if not pairs:
        return []
    found = []
    for index, start in enumerate(range(0, len(pairs), BATCH)):
        if index >= MAX_BATCHES:
            break
        batch = pairs[start:start + BATCH]
        results = _verify_batch(batch, force)
        for url, label in batch:
            ok = results.get(url)
            if not ok or any(ok == got for got, _ in found):
                continue
            found.append((ok, label))
            if len(found) >= limit:
                return found
        # 这一批已经命中，说明后面优先级更低的端口没必要再试了
        if found:
            return found
    return found


def resolve_all(force=False, limit=MAX_FAILOVER):
    """按优先级返回能出网的代理 URL，最多 limit 个。"""
    return [url for url, _ in _live_pairs(force, limit)]


def resolve(force=False):
    """返回 (proxy_url, 描述)。proxy_url 为空字符串表示直连。"""
    if not force and _now() - _RESOLVED["ts"] < CACHE_TTL:
        return _RESOLVED["url"], _RESOLVED["source"]

    pairs = candidates(force)
    first = next((url for url, _ in pairs if url), "")
    live = _live_pairs(force, limit=1)
    chosen, source = "", "直连"
    if live:
        chosen, source = live[0]
    _RESOLVED.update({
        "ts": _now(), "url": chosen, "source": source, "first": first,
    })
    return chosen, source


def failover_nets(direct=False, force=False):
    """给 yt-dlp 用的 --proxy 参数列表：可用的在前，直连兜底。"""
    if direct:
        return [["--proxy", ""]]
    nets = [["--proxy", url] for url in resolve_all(force)[:MAX_FAILOVER]]
    nets.append(["--proxy", ""])
    return nets


def net_args(direct=False, force=False):
    if direct:
        return ["--proxy", ""]
    url, _ = resolve(force)
    return ["--proxy", url]


def summary(force=False):
    """一句给用户看的话，例如 '127.0.0.1:10809（Clash Verge）'。"""
    url, source = resolve(force)
    if not url:
        return "直连"
    return f"{urlparse(url).netloc}（{source}）"


def switched_note(force=False):
    """配置里写的代理不可用时，说明自动换到了哪里。"""
    url, _ = resolve(force)
    stale = _RESOLVED.get("first") or ""
    if not stale or not url or stale == url:
        return ""
    return f"{urlparse(stale).netloc} 连不上，已自动改用 {urlparse(url).netloc}"


PROXY_HINTS = (
    "unable to connect to proxy",
    "proxyerror",
    "proxy error",
    "tunnel connection failed",
    "cannot connect to proxy",
    "failed to establish a new connection",
    "connection refused",
    "proxy authentication",
)


def is_proxy_error(text):
    low = str(text or "").lower()
    if "proxy" not in low:
        return False
    return any(h in low for h in PROXY_HINTS)
