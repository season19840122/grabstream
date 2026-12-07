(function () {
  "use strict";

  if (window.__grabstreamDouyinHooked) return;
  window.__grabstreamDouyinHooked = true;

  const DETAIL_RE = /\/aweme\/v1\/web\/aweme\/detail\/?/;

  function absolute(url) {
    try {
      const u = new URL(String(url || ""), location.href);
      return /^https?:$/.test(u.protocol) ? u.href : "";
    } catch {
      return "";
    }
  }

  function normalize(data) {
    const aweme = data && (data.aweme_detail || data.aweme || data);
    if (!aweme || typeof aweme !== "object" || !aweme.video) return null;

    const video = aweme.video;
    const bitrates = [];
    const seen = new Set();

    function add(addr, gear, quality, bitrate, size) {
      if (!addr || typeof addr !== "object") return;
      const list = Array.isArray(addr.url_list) ? addr.url_list : [];
      const url = list.map(absolute).find(Boolean);
      if (!url || seen.has(url)) return;
      seen.add(url);
      bitrates.push({
        url,
        gear: String(gear || ""),
        quality: Number(quality) || 0,
        bitrate: Number(bitrate) || 0,
        width: Number(addr.width) || Number(video.width) || 0,
        height: Number(addr.height) || Number(video.height) || 0,
        size: Number(size) || Number(addr.data_size) || 0,
      });
    }

    for (const item of Array.isArray(video.bit_rate) ? video.bit_rate : []) {
      add(item && item.play_addr, item && item.gear_name, item && item.quality_type, item && item.bit_rate);
    }
    add(video.play_addr, "default", 0, video.bit_rate, video.data_size);

    if (!bitrates.length) return null;

    const coverList = (video.cover && video.cover.url_list) ||
      (video.origin_cover && video.origin_cover.url_list) || [];
    const author = aweme.author || {};
    const duration = Number(video.duration) > 1000
      ? Number(video.duration) / 1000
      : Number(video.duration) || 0;

    return {
      id: String(aweme.aweme_id || ""),
      title: String(aweme.desc || ""),
      channel: String(author.nickname || ""),
      duration,
      width: Number(video.width) || 0,
      height: Number(video.height) || 0,
      cover: coverList.map(absolute).find(Boolean) || "",
      bitrates,
    };
  }

  function publish(raw) {
    const detail = normalize(raw);
    if (!detail) return;
    window.postMessage({ source: "grabstream:douyin-detail", detail }, "*");
  }

  function parseText(text) {
    if (!text || text.length > 8 * 1024 * 1024) return;
    try {
      publish(JSON.parse(text));
    } catch {
      /* 不是 JSON，忽略 */
    }
  }

  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__grabstreamUrl = String(url || "");
    return xhrOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    const url = this.__grabstreamUrl || "";
    if (DETAIL_RE.test(url)) {
      this.addEventListener("load", () => {
        try {
          if (this.responseType === "json") publish(this.response);
          else parseText(this.responseText);
        } catch {
          /* 页面可能限制读取响应，忽略 */
        }
      });
    }
    return xhrSend.apply(this, arguments);
  };

  const nativeFetch = window.fetch;
  if (typeof nativeFetch === "function") {
    window.fetch = function (input) {
      const req = nativeFetch.apply(this, arguments);
      let url = "";
      try {
        url = typeof input === "string" ? input : (input && input.url) || "";
      } catch {
        url = "";
      }
      if (DETAIL_RE.test(url)) {
        req.then((resp) => resp.clone().json().then(publish).catch(() => {}))
          .catch(() => {});
      }
      return req;
    };
  }
})();
