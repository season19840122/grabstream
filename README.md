# 抓流 GrabStream

任意视频网站都能选清晰度、音轨和字幕，交给本机 `yt-dlp` 下载。视频不经过第三方服务器，只有你本机的 Chrome 扩展和 Python 原生宿主在协作。

支持站点：YouTube、哔哩哔哩、抖音、小红书、微博、TikTok、X、Instagram、Facebook、Vimeo，以及任何 `yt-dlp` 能解析的页面（通用解析）。

## 功能

- 视频页右侧贴边悬浮按钮，可上下拖动，位置本地记忆
- 面板列出全部清晰度、编码、体积、音轨和字幕
- 音频单独下载，输出 MP3
- 代理自动发现：不用固定端口，换 VPN 工具也不用改代码
- 国内站点直连，海外站点自动走可用代理
- YouTube 页面对站点弹层让位；进入全屏时自动收起，退出后恢复

## 安装扩展

1. 打开 `chrome://extensions`，开启右上角「开发者模式」
2. 点「加载已解压的扩展程序」，选择本仓库的 `extension/` 目录
3. 装好后扩展 ID 为 `jnpapiehlgjcbfdlhigcgjfnckejecah`（由 `manifest.json` 里的 `key` 固定）

## 安装本机宿主

扩展通过 Chrome 原生消息调用 `host/ytdlp_host.py`，需要三样东西：

1. `yt-dlp` 可执行文件，默认路径 `~/.local/bin/yt-dlp`
2. Chrome 原生消息宿主清单 `com.season.ytdlp_rightclick.json`
3. 清单里的 `path` 指向本机 `host/ytdlp_host.py` 的绝对路径

清单放到：

```text
~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.season.ytdlp_rightclick.json
```

内容示例（把路径改成你自己的）：

```json
{
  "name": "com.season.ytdlp_rightclick",
  "description": "yt-dlp bridge for right-click download",
  "path": "/绝对路径/grab-stream/host/ytdlp_host.py",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://jnpapiehlgjcbfdlhigcgjfnckejecah/"
  ]
}
```

给脚本执行权限：

```bash
chmod +x host/ytdlp_host.py
```

## 代理

抓流按顺序探测可用代理，每个候选都会真实握手，只认能出网的：

1. `GRABSTREAM_PROXY` 环境变量
2. `~/.config/grab-stream/proxy` 文件
3. yt-dlp 配置里的 `--proxy`
4. macOS 系统代理（`scutil --proxy`）
5. 已知代理进程的监听端口（Clash / Mihomo / sing-box / Xray / Surge / Stash 等）
6. 其余本机监听端口
7. 直连

显式指定：在 `~/.config/grab-stream/proxy` 写一行地址；写 `direct` 强制直连。

## 目录

```text
extension/   Chrome 扩展（MV3）
host/        本机 Python 原生消息宿主
design/      图标与视觉稿
```

## 说明

- 扩展只负责取信息和发起下载，实际下载由本机 `yt-dlp` 完成
- 下载文件默认保存在 `~/Downloads`
- 仅供个人备份与学习使用，请遵守各站点服务条款
