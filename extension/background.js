importScripts("sites.js");

const HOST = "com.season.ytdlp_rightclick";
const CACHE_TTL = 10 * 60 * 1000;
const probeCache = new Map();
const inflight = new Map();

const QUALITIES = [
  ["best", "最佳画质"],
  ["2160", "4K 2160p"],
  ["1440", "2K 1440p"],
  ["1080", "1080p"],
  ["720", "720p"],
  ["480", "480p"],
  ["audio", "仅音频 MP3"],
];

function native(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendNativeMessage(HOST, payload, (resp) => {
      const err = chrome.runtime.lastError;
      if (err) resolve({ ok: false, message: "本机下载服务未响应：" + err.message });
      else resolve(resp || { ok: false, message: "本机下载服务没有返回结果" });
    });
  });
}

function probe(url) {
  const hit = probeCache.get(url);
  if (hit && Date.now() - hit.at < CACHE_TTL) return Promise.resolve(hit.data);
  if (inflight.has(url)) return inflight.get(url);
  const task = native({ action: "probe", url }).then((data) => {
    if (data.ok) probeCache.set(url, { at: Date.now(), data });
    inflight.delete(url);
    return data;
  });
  inflight.set(url, task);
  return task;
}

function download(url, quality) {
  native({ action: "download", url, quality }).then((resp) => {
    if (!resp.ok) console.error("yt-dlp:", resp.message);
  });
}

function setupMenus() {
  const patterns = ["<all_urls>"];
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "ytdlp",
      title: "用 yt-dlp 下载",
      contexts: ["page", "video", "link"],
      documentUrlPatterns: patterns,
    });
    chrome.contextMenus.create({
      id: "picker",
      parentId: "ytdlp",
      title: "选择画质和字幕…",
      contexts: ["page", "video", "link"],
      documentUrlPatterns: patterns,
    });
    chrome.contextMenus.create({
      id: "sep",
      parentId: "ytdlp",
      type: "separator",
      contexts: ["page", "video", "link"],
      documentUrlPatterns: patterns,
    });
    for (const [key, title] of QUALITIES) {
      chrome.contextMenus.create({
        id: "q-" + key,
        parentId: "ytdlp",
        title: title,
        contexts: ["page", "video", "link"],
        documentUrlPatterns: patterns,
      });
    }
    chrome.contextMenus.create({
      id: "ytdlp-link",
      title: "用 yt-dlp 下载这个视频链接",
      contexts: ["link"],
    });
    chrome.contextMenus.create({
      id: "ytdlp-src",
      title: "下载这个视频/音频文件（直链）",
      contexts: ["video", "audio"],
    });
  });
}

setupMenus();
chrome.runtime.onInstalled.addListener(setupMenus);
chrome.runtime.onStartup.addListener(setupMenus);

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === "ytdlp-src" && info.srcUrl) {
    native({
      action: "download",
      url: info.srcUrl,
      kind: "direct",
      referer: info.pageUrl || "",
    });
    return;
  }
  const url = info.linkUrl || info.pageUrl || "";
  if (!url) return;
  if (info.menuItemId === "picker") {
    chrome.tabs.create({ url: chrome.runtime.getURL("picker.html") + "?u=" + encodeURIComponent(url) });
    return;
  }
  if (String(info.menuItemId).startsWith("q-")) {
    download(url, String(info.menuItemId).slice(2));
    return;
  }
  download(url, "best");
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "probe") {
    probe(msg.url).then(sendResponse);
    return true;
  }
  if (msg.type === "download") {
    native({
      action: "download",
      url: msg.url,
      formatId: msg.formatId || "",
      audioId: msg.audioId || "",
      kind: msg.kind || "",
      quality: msg.quality || "",
      bitrate: msg.bitrate || "",
      notify: msg.notify !== false,
      trimStart: msg.trimStart || "",
      trimEnd: msg.trimEnd || "",
      referer: msg.referer || "",
      title: msg.title || "",
      site: msg.site || "",
    }).then(sendResponse);
    return true;
  }
  if (msg.type === "subtitle") {
    native({
      action: "subtitle",
      url: msg.url,
      lang: msg.lang,
      format: msg.format || "srt",
      notify: msg.notify !== false,
    }).then(sendResponse);
    return true;
  }
  if (msg.type === "thumbnail") {
    native({
      action: "thumbnail",
      url: msg.url,
      thumbUrl: msg.thumbUrl || "",
      title: msg.title || "",
    }).then(sendResponse);
    return true;
  }
});
