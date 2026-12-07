(function (root) {
  "use strict";

  const BILI_BV = /^\/video\/((?:BV|bv|av|AV)[\w]+)/;
  const DEDUP_ID = /^[0-9a-f]{24}$/i;

  const SITES = [
    {
      id: "youtube",
      name: "YouTube",
      hosts: ["youtube.com", "youtu.be"],
      menus: ["*://*.youtube.com/*", "*://youtu.be/*"],
      pick(loc) {
        const u = new URL(loc.href);
        if (/(^|\.)youtu\.be$/.test(u.hostname)) {
          const id = u.pathname.slice(1).split("/")[0];
          return id ? "https://www.youtube.com/watch?v=" + id : "";
        }
        if (u.pathname === "/watch") {
          const id = u.searchParams.get("v");
          return id ? "https://www.youtube.com/watch?v=" + id : "";
        }
        if (/^\/(shorts|live|embed)\//.test(u.pathname)) {
          return "https://www.youtube.com" + u.pathname;
        }
        return "";
      },
    },
    {
      id: "bilibili",
      name: "哔哩哔哩",
      hosts: ["bilibili.com", "b23.tv"],
      menus: ["*://*.bilibili.com/*", "*://b23.tv/*"],
      pick(loc) {
        const u = new URL(loc.href);
        const v = u.pathname.match(BILI_BV);
        if (v) {
          const p = u.searchParams.get("p");
          return "https://www.bilibili.com/video/" + v[1] + (p ? "?p=" + p : "");
        }
        const ep = u.pathname.match(/^\/bangumi\/play\/((?:ep|ss)\d+)/);
        if (ep) return "https://www.bilibili.com/bangumi/play/" + ep[1];
        return "";
      },
    },
    {
      id: "douyin",
      name: "抖音",
      hosts: ["douyin.com", "iesdouyin.com"],
      menus: ["*://*.douyin.com/*", "*://*.iesdouyin.com/*"],
      pick(loc, doc) {
        const u = new URL(loc.href);
        const v = u.pathname.match(/^\/video\/(\d+)/);
        if (v) return "https://www.douyin.com/video/" + v[1];
        const share = u.pathname.match(/^\/share\/video\/(\d+)/);
        if (share) return "https://www.douyin.com/video/" + share[1];
        const canon = doc && doc.querySelector('link[rel="canonical"]');
        const c = canon && canon.href && canon.href.match(/\/video\/(\d+)/);
        return c ? "https://www.douyin.com/video/" + c[1] : "";
      },
    },
    {
      id: "xiaohongshu",
      name: "小红书",
      hosts: ["xiaohongshu.com", "xhslink.com"],
      menus: ["*://*.xiaohongshu.com/*", "*://xhslink.com/*"],
      pick(loc) {
        const u = new URL(loc.href);
        const m = u.pathname.match(/^\/(?:explore|discovery\/item)\/([0-9a-f]+)/i);
        if (!m || !DEDUP_ID.test(m[1])) return "";
        return "https://www.xiaohongshu.com" + u.pathname + u.search;
      },
    },
    {
      id: "weibo",
      name: "微博",
      hosts: ["weibo.com", "weibo.cn", "video.weibo.com"],
      menus: ["*://*.weibo.com/*", "*://*.weibo.cn/*"],
      pick(loc) {
        const u = new URL(loc.href);
        if (/^\/(tv\/show|tv\/show\/|video\/)/.test(u.pathname) || /\/\d+\/[\w]{8,}$/.test(u.pathname)) {
          return u.origin + u.pathname + u.search;
        }
        if (u.pathname === "/show" && u.searchParams.get("fid")) {
          return u.origin + u.pathname + u.search;
        }
        return "";
      },
    },
    {
      id: "tiktok",
      name: "TikTok",
      hosts: ["tiktok.com", "vm.tiktok.com"],
      menus: ["*://*.tiktok.com/*"],
      pick(loc) {
        const u = new URL(loc.href);
        const m = u.pathname.match(/^\/@[^/]+\/video\/(\d+)/);
        if (m) return "https://www.tiktok.com" + u.pathname;
        return "";
      },
    },
    {
      id: "twitter",
      name: "X",
      hosts: ["x.com", "twitter.com"],
      menus: ["*://*.x.com/*", "*://*.twitter.com/*"],
      pick(loc) {
        const u = new URL(loc.href);
        const m = u.pathname.match(/^\/[^/]+\/status\/(\d+)/);
        return m ? "https://x.com/i/status/" + m[1] : "";
      },
    },
    {
      id: "instagram",
      name: "Instagram",
      hosts: ["instagram.com"],
      menus: ["*://*.instagram.com/*"],
      pick(loc) {
        const u = new URL(loc.href);
        const m = u.pathname.match(/^\/(?:p|reel|tv)\/([^/?#]+)/);
        return m ? "https://www.instagram.com" + u.pathname : "";
      },
    },
    {
      id: "facebook",
      name: "Facebook",
      hosts: ["facebook.com", "fb.watch"],
      menus: ["*://*.facebook.com/*", "*://fb.watch/*"],
      pick(loc) {
        const u = new URL(loc.href);
        if (u.pathname === "/watch" && u.searchParams.get("v")) {
          return "https://www.facebook.com/watch/?v=" + u.searchParams.get("v");
        }
        if (/^\/(?:reel|videos)\//.test(u.pathname)) return u.origin + u.pathname + u.search;
        return "";
      },
    },
    {
      id: "vimeo",
      name: "Vimeo",
      hosts: ["vimeo.com"],
      menus: ["*://*.vimeo.com/*"],
      pick(loc) {
        const u = new URL(loc.href);
        const m = u.pathname.match(/^\/(\d{6,})/);
        return m ? "https://vimeo.com/" + m[1] : "";
      },
    },
  ];

  function hostMatches(hostname, domain) {
    return hostname === domain || hostname.endsWith("." + domain);
  }

  function matchSite(url) {
    let host;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return null;
    }
    return SITES.find((site) => site.hosts.some((h) => hostMatches(host, h))) || null;
  }

  function menuPatterns() {
    const out = [];
    for (const site of SITES) {
      for (const p of site.menus) if (!out.includes(p)) out.push(p);
    }
    return out;
  }

  // ---- 通用站点：不依赖白名单，从页面里找出真正的视频地址 ----
  const SKIP_SRC = /^(blob:|data:|about:|javascript:)/i;
  const YT_EMBED = /(?:youtube(?:-nocookie)?\.com|youtu\.be)\/(?:embed|shorts|live|v)\/([\w-]{6,})/i;
  const BILI_PLAYER = /player\.bilibili\.com\/player\.html\?(?:[^#]*&)?bvid=([A-Za-z0-9]+)/i;
  const VIMEO_PLAYER = /player\.vimeo\.com\/video\/(\d+)/i;

  function absUrl(raw, base) {
    if (!raw) return "";
    try {
      return new URL(raw, base).href;
    } catch {
      return "";
    }
  }

  function genericCandidates(loc, doc) {
    const base = loc.href;
    const out = [];
    const seen = new Set();

    function add(raw, label) {
      const abs = absUrl(String(raw || "").trim(), base);
      if (!abs || SKIP_SRC.test(abs) || seen.has(abs)) return;
      seen.add(abs);
      out.push({ url: abs, label });
    }

    function meta(selector) {
      const node = doc.querySelector(selector);
      return node ? node.getAttribute("content") || "" : "";
    }

    add(meta('meta[property="og:video:secure_url"]'), "页面视频（og:video）");
    add(meta('meta[property="og:video:url"]'), "页面视频（og:video）");
    add(meta('meta[property="og:video"]'), "页面视频（og:video）");
    add(meta('meta[name="twitter:player:stream"]'), "页面视频（Twitter 卡片）");
    add(meta('meta[itemprop="contentUrl"]'), "页面视频（结构化数据）");

    doc.querySelectorAll('link[rel="alternate"]').forEach((link) => {
      const type = (link.getAttribute("type") || "").toLowerCase();
      if (type.includes("mpegurl") || type.includes("dash+xml")) add(link.href, "流媒体播放列表");
    });

    doc.querySelectorAll("video").forEach((video) => {
      add(video.currentSrc || video.getAttribute("src"), "页面播放器直链");
      video.querySelectorAll("source[src]").forEach((s) => add(s.getAttribute("src"), "页面播放器直链"));
    });

    doc.querySelectorAll("iframe[src]").forEach((frame) => {
      const src = absUrl(frame.getAttribute("src"), base);
      if (!src || SKIP_SRC.test(src)) return;
      let m = src.match(YT_EMBED);
      if (m) {
        add("https://www.youtube.com/watch?v=" + m[1], "内嵌 YouTube 播放器");
        return;
      }
      m = src.match(BILI_PLAYER);
      if (m) {
        add("https://www.bilibili.com/video/" + m[1], "内嵌 B 站播放器");
        return;
      }
      m = src.match(VIMEO_PLAYER);
      if (m) {
        add("https://vimeo.com/" + m[1], "内嵌 Vimeo 播放器");
        return;
      }
      if (/\/embed\/|player\./.test(src)) add(src, "内嵌播放器");
    });

    doc.querySelectorAll('script[type="application/ld+json"]').forEach((script) => {
      let data;
      try {
        data = JSON.parse(script.textContent || "null");
      } catch {
        return;
      }
      const queue = Array.isArray(data) ? data.slice(0, 20) : [data];
      while (queue.length) {
        const node = queue.shift();
        if (!node || typeof node !== "object") continue;
        if (Array.isArray(node)) {
          queue.push(...node.slice(0, 20));
          continue;
        }
        const type = String(node["@type"] || "");
        if (/VideoObject/i.test(type)) {
          add(node.contentUrl, "结构化数据（VideoObject）");
          add(node.embedUrl, "结构化数据（VideoObject）");
        }
        for (const key of ["@graph", "mainEntity", "video", "itemListElement"]) {
          if (node[key]) queue.push(node[key]);
        }
      }
    });

    return out.slice(0, 8);
  }

  function douyinVideoInfo(raw) {
    if (!raw || !Array.isArray(raw.bitrates) || !raw.bitrates.length) return null;
    const mapped = raw.bitrates
      .filter((item) => item && item.url)
      .map((item, index) => ({
        formatId: "dy-" + index,
        height: item.height || 0,
        width: item.width || 0,
        fps: 0,
        ext: "MP4",
        vcodec: "H.264",
        dynamicRange: "SDR",
        size: item.size || 0,
        note: item.gear || "",
        url: item.url,
      }))
      .filter((item) => item.height > 0 || item.width > 0);

    if (!mapped.length) return null;

    // 同一条视频常返回多个同分辨率档位（普通/高清/超清），只保留体积最大的那条
    const side = (item) => Math.min(item.width || item.height, item.height || item.width) || 0;
    const byShort = new Map();
    for (const item of mapped) {
      const kept = byShort.get(side(item));
      if (!kept || item.size > kept.size) byShort.set(side(item), item);
    }
    const variants = [...byShort.values()].sort((a, b) => (side(b) - side(a)) || (b.size - a.size));

    const thumb = raw.cover || "";
    return {
      ok: true,
      site: "抖音",
      extractor: "Douyin",
      id: raw.id || "",
      title: raw.title || "抖音视频",
      channel: raw.channel || "",
      duration: raw.duration || 0,
      thumbnail: thumb,
      isLive: false,
      variants,
      directUrl: variants[0].url,
      directOnly: true,
      audio: [],
      bestAudioId: null,
      subtitles: [],
      thumbs: thumb ? [{
        url: thumb,
        width: 0,
        height: 0,
        ext: "jpg",
        label: "最高画质",
      }] : [],
      heightList: [...new Set(variants.map(side))],
    };
  }

  function detect(loc, doc) {
    const site = matchSite(loc.href);
    if (site && doc) {
      let url = "";
      try {
        url = site.pick(loc, doc) || "";
      } catch {
        url = "";
      }
      if (url) {
        if (site.id === "douyin") {
          const info = douyinVideoInfo(root.__GRABSTREAM_DOUYIN__);
          if (info) return { site, url, candidates: [], generic: false, videoInfo: info };
          const fallback = genericCandidates(loc, doc);
          if (fallback.length) {
            return { site, url, candidates: fallback, generic: false, videoInfo: null };
          }
        }
        return { site, url, candidates: [], generic: false };
      }
    }
    // 没有 DOM（弹窗页面）或白名单没匹配到：交给通用解析
    if (!doc) {
      return { site: null, url: loc.href, candidates: [], generic: true, hasMedia: false };
    }
    let hasMedia = false;
    try {
      hasMedia = !!(doc.querySelector("video, audio, iframe[src*='player'], iframe[src*='embed']"));
    } catch {
      hasMedia = false;
    }
    return {
      site: null,
      url: loc.href,
      candidates: genericCandidates(loc, doc),
      generic: true,
      hasMedia,
    };
  }

  root.YTDLP = { SITES, matchSite, menuPatterns, detect, genericCandidates, douyinVideoInfo };
})(typeof self !== "undefined" ? self : window);
