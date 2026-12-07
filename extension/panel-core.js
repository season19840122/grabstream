(function () {
  const HOST = "com.season.ytdlp_rightclick";

  const LOGO = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">' +
    '<rect width="24" height="24" rx="6" fill="#0F2B3A"/>' +
    '<path d="M12.00 2.60L13.09 2.76L14.15 3.04L15.16 3.45L16.10 3.96L16.96 4.58L17.74 5.28L18.42 6.07L18.99 6.92L19.46 7.82L19.81 8.76L20.05 9.73L20.16 10.71L20.17 11.68L20.05 12.63L19.83 13.56L19.50 14.44L19.08 15.26L18.57 16.02L17.97 16.71L17.31 17.31L16.59 17.82L15.83 18.24L15.03 18.56L14.20 18.78L13.37 18.90L12.54 18.92L11.73 18.84L10.94 18.67L10.19 18.41L9.49 18.07L8.84 17.65L8.25 17.16L7.73 16.61L7.29 16.02L6.93 15.39L6.65 14.72L6.46 14.04L6.35 13.36L6.32 12.67L6.38 12.00L6.51 11.35L6.72 10.73L6.99 10.15L7.33 9.62L7.72 9.14L8.16 8.72L8.63 8.36L9.14 8.06L9.67 7.84L10.21 7.68L10.76 7.59L11.30 7.57L11.83 7.61L12.34 7.71L12.82 7.88L13.27 8.09L13.68 8.35L14.05 8.66L14.37 8.99L14.64 9.36L14.86 9.75L15.02 10.15L15.13 10.56L15.19 10.96L15.20 11.36L15.16 11.75L15.07 12.12L14.94 12.47L14.78 12.78L14.58 13.07L14.35 13.32L14.10 13.53" fill="none" stroke="#F7FAFC" stroke-width="2.4" ' +
    'stroke-linecap="round" stroke-linejoin="round"/>' +
    '<circle cx="12" cy="12" r="1.7" fill="#2DD4BF"/></svg>';

  const STALE_HINT = "扩展刚刚更新过，这个页面还连着旧版本。刷新一下（⌘R）就能恢复。";
  const STALE_RE = /context invalidated|receiving end does not exist|could not establish connection|message port closed/i;

  // 扩展重载后，旧标签页里的 content script 会失去扩展上下文，
  // 此时 chrome.runtime.id 变成 undefined，sendMessage 会同步抛错或回调 lastError。
  function contextAlive() {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  }

  function staleResult() {
    return { ok: false, stale: true, message: STALE_HINT };
  }

  function failText(result, fallback) {
    return result.stale ? "这个页面还连着旧版扩展，按 ⌘R 刷新后重试" : (result.message || fallback);
  }

  function sendOnce(payload) {
    return new Promise((resolve) => {
      if (!contextAlive()) {
        resolve(staleResult());
        return;
      }
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          let err = null;
          try {
            err = chrome.runtime.lastError;
          } catch {
            err = { message: "Extension context invalidated." };
          }
          if (err) {
            const message = err.message || "";
            done(STALE_RE.test(message) ? staleResult() : { ok: false, message: message || "扩展通信失败" });
            return;
          }
          done(resp || { ok: false, message: "没有响应" });
        });
      } catch (e) {
        const message = (e && e.message) || "";
        done(STALE_RE.test(message) || !contextAlive() ? staleResult() : { ok: false, message: message || "扩展通信失败" });
      }
    });
  }

  // 后台 service worker 刚被唤醒或刚重启时，首次连接可能落空，重试一次就够
  async function send(payload) {
    const first = await sendOnce(payload);
    if (!first.stale) return first;
    await new Promise((r) => setTimeout(r, 400));
    const second = await sendOnce(payload);
    return second.stale ? staleResult() : second;
  }

  function fmtSize(bytes) {
    if (!bytes) return "";
    const mb = bytes / 1024 / 1024;
    return mb >= 1024 ? (mb / 1024).toFixed(1) + " GB" : mb.toFixed(0) + " MB";
  }

  function fmtDuration(sec) {
    if (!sec) return "";
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
             : `${m}:${String(s).padStart(2, "0")}`;
  }

  function heightBadge(h) {
    if (h >= 4320) return "8K";
    if (h >= 2160) return "4K";
    if (h >= 1440) return "2K";
    if (h >= 1080) return "1080";
    if (h >= 720) return "HD";
    if (h >= 480) return "SD";
    return "";
  }

  // 竖屏视频（如小红书）宽高相反，按短边标注才符合习惯：1080×1920 记为 1080p
  function shortSide(v) {
    if (!v.width || !v.height) return v.height;
    return Math.min(v.width, v.height);
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function mount(root, url, options) {
    const opts = options || {};
    const siteName = (opts.site && opts.site.name) || "视频";
    const candidates = opts.candidates || [];
    const inlineInfo = opts.videoInfo || null;
    let targetUrl = url;
    let info = null;
    let closed = false;
    let mp3Rate = "320";
    let subFmt = "srt";
    let formatFilter = "all";
    let notifyDone = true;
    let trimStart = "";
    let trimEnd = "";

    // 记住上次的选择（画质容器、音频码率、字幕格式、是否通知）
    const settings = { bitrate: "320", subFmt: "srt", filter: "all", notifyDone: true };
    const ready = (async () => {
      try {
        const data = await new Promise((resolve) => chrome.storage.local.get(null, (v) => resolve(v || {})));
        if (typeof data.bitrate === "string") settings.bitrate = data.bitrate;
        if (data.subFmt === "srt" || data.subFmt === "vtt") settings.subFmt = data.subFmt;
        if (typeof data.filter === "string" && data.filter) settings.filter = data.filter;
        if (typeof data.notifyDone === "boolean") settings.notifyDone = data.notifyDone;
      } catch {
        /* 存储不可用时全部使用默认值 */
      }
    })();

    function remember(key, value) {
      try {
        chrome.storage.local.set({ [key]: value });
      } catch {
        /* 忽略 */
      }
    }

    root.innerHTML = "";
    root.classList.add("ydl-root");

    const header = el("div", "ydl-head");
    const brand = el("div", "ydl-brand");
    brand.innerHTML =
      '<span class="ydl-logo">' + LOGO + '</span>' +
      '<span class="ydl-brandtext">从 ' + siteName + " 下载</span>";
    header.appendChild(brand);
    if (opts.onClose) {
      const close = el("button", "ydl-close", "×");
      close.title = "关闭";
      close.onclick = () => opts.onClose();
      header.appendChild(close);
    }
    root.appendChild(header);

    const meta = el("div", "ydl-meta");
    const title = el("div", "ydl-title", "正在读取视频信息…");
    const sub = el("div", "ydl-sub", "");
    meta.appendChild(title);
    meta.appendChild(sub);
    root.appendChild(meta);

    const body = el("div", "ydl-body");
    root.appendChild(body);

    const status = el("div", "ydl-status", "");
    root.appendChild(status);

    const footer = el("div", "ydl-foot",
      "抓流 · 保存到 ~/Downloads/ · 本机 yt-dlp 下载，不经过第三方服务器");
    root.appendChild(footer);

    function setStatus(text, kind) {
      status.textContent = text || "";
      status.className = "ydl-status" + (kind ? " " + kind : "");
    }

    function sectionLabel(text, extra) {
      const row = el("div", "ydl-section");
      row.appendChild(el("span", "ydl-section-title", text));
      if (extra) row.appendChild(el("span", "ydl-section-extra", extra));
      body.appendChild(row);
    }

    function buildVideoRow(v, isTop) {
      const row = el("button", "ydl-row");
      const left = el("div", "ydl-row-left");
      left.appendChild(el("span", "ydl-fmt", v.ext || "MP4"));
      const mid = el("div", "ydl-row-mid");
      const line = el("div", "ydl-line");
      const sh = shortSide(v);
      const label = sh ? sh + "p" : (v.note || "原画");
      const res = el("span", "ydl-res", label);
      line.appendChild(res);
      const badge = heightBadge(sh);
      if (badge) line.appendChild(el("span", "ydl-chip ydl-chip-main", badge));
      if (v.fps && v.fps > 30) line.appendChild(el("span", "ydl-chip", v.fps + "fps"));
      if (v.dynamicRange && v.dynamicRange !== "SDR") {
        line.appendChild(el("span", "ydl-chip ydl-chip-hdr", v.dynamicRange));
      }
      mid.appendChild(line);
      const note = [v.vcodec, v.fps > 30 ? v.fps + "fps" : "", v.width ? v.width + "×" + v.height : ""]
        .filter(Boolean).join(" · ");
      mid.appendChild(el("div", "ydl-note", note));
      left.appendChild(mid);
      row.appendChild(left);
      const right = el("div", "ydl-row-right");
      right.appendChild(el("span", "ydl-size", fmtSize(v.size)));
      right.appendChild(el("span", "ydl-dl", "↓"));
      row.appendChild(right);
      if (isTop) row.classList.add("ydl-top");
      row.onclick = () => startDownload({
        formatId: v.url ? "" : v.formatId,
        audioId: v.url ? "" : info && info.bestAudioId,
        url: v.url || "",
        kind: v.url ? "direct" : "",
        label: `${label}${v.fps && v.fps > 30 ? " " + v.fps + "fps" : ""}`,
      });
      return row;
    }

    function addSimpleRow(titleText, noteText, payload, accent, parent) {
      const row = el("button", "ydl-row ydl-row-simple" + (accent ? " ydl-accent" : ""));
      const left = el("div", "ydl-row-left");
      left.appendChild(el("span", "ydl-fmt", payload.fmt || "MP3"));
      const mid = el("div", "ydl-row-mid");
      mid.appendChild(el("div", "ydl-line", titleText));
      if (noteText) mid.appendChild(el("div", "ydl-note", noteText));
      left.appendChild(mid);
      row.appendChild(left);
      const right = el("div", "ydl-row-right");
      if (payload.size) right.appendChild(el("span", "ydl-size", fmtSize(payload.size)));
      right.appendChild(el("span", "ydl-dl", payload.glyph || "↓"));
      row.appendChild(right);
      row.onclick = () => {
        if (payload.action === "reload") return location.reload();
        if (payload.action === "subtitle") return startSubtitle(payload.lang, payload.label);
        if (payload.action === "thumbnail") return startThumbnail(payload.thumbUrl, payload.label);
        if (payload.action === "copy") return copyLink();
        if (payload.action === "playlist") return startPlaylist();
        startDownload(payload);
      };
      (parent || body).appendChild(row);
      return row;
    }

    async function startDownload(payload) {
      setStatus("正在交给 yt-dlp…");
      const downloadUrl = payload.url || targetUrl;
      const referer = payload.url ? targetUrl : "";
      const r = await send({
        type: "download",
        url: downloadUrl,
        formatId: payload.formatId || "",
        audioId: payload.audioId || "",
        kind: payload.kind || "",
        quality: payload.quality || "",
        bitrate: payload.bitrate || "",
        notify: notifyDone,
        trimStart: trimStart,
        trimEnd: trimEnd,
        referer,
        title: (info && info.title) || "",
        site: (info && info.site) || siteName,
      });
      if (r.ok) {
        setStatus(
          (r.message || "已开始下载") + "，完成后在 ~/Downloads" + (notifyDone ? "（会弹系统通知）" : ""),
          "ok"
        );
      } else {
        setStatus(failText(r, "下载失败"), r.stale ? "warn" : "err");
        if (r.stale) ensureReloadRow();
      }
    }

    // 面板已经渲染出画质列表后扩展才被重载时，把"刷新"入口补到最上面，
    // 否则用户只看到一行红字，不知道该怎么办
    function ensureReloadRow(atTop) {
      if (body.querySelector('[data-reload-row]')) return;
      const row = addSimpleRow(
        "刷新页面",
        "让页面重新连上新版扩展，然后重开面板",
        { fmt: "↻", glyph: "↻", action: "reload" },
        true
      );
      row.dataset.reloadRow = "1";
      if (atTop) body.insertBefore(row, body.firstChild);
    }

    async function startSubtitle(lang) {
      setStatus("正在下载字幕（" + subFmt.toUpperCase() + "）…");
      const r = await send({ type: "subtitle", url: targetUrl, lang, format: subFmt, notify: notifyDone });
      setStatus(r.ok ? (r.message || "已开始下载字幕") : failText(r, "字幕下载失败"), r.ok ? "ok" : (r.stale ? "warn" : "err"));
      if (!r.ok && r.stale) ensureReloadRow();
    }

    async function startThumbnail(thumbUrl, label) {
      setStatus("正在保存封面…");
      const r = await send({ type: "thumbnail", url: targetUrl, thumbUrl: thumbUrl || "", title: (info && info.title) || "" });
      setStatus(r.ok ? (r.message || "已保存封面") : failText(r, "封面下载失败"), r.ok ? "ok" : (r.stale ? "warn" : "err"));
      if (!r.ok && r.stale) ensureReloadRow();
    }

    async function startPlaylist() {
      setStatus("正在交给 yt-dlp 下载合集…");
      const r = await send({ type: "download", url: targetUrl, kind: "playlist", notify: notifyDone, trimStart, trimEnd });
      setStatus(r.ok ? (r.message || "已开始下载合集") : failText(r, "合集下载失败"), r.ok ? "ok" : (r.stale ? "warn" : "err"));
      if (!r.ok && r.stale) ensureReloadRow();
    }

    async function copyLink() {
      try {
        await navigator.clipboard.writeText(targetUrl);
        setStatus("链接已复制：" + targetUrl, "ok");
      } catch {
        const ta = el("textarea");
        ta.value = targetUrl;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
        setStatus("链接已复制：" + targetUrl, "ok");
      }
    }

    function chipRow(items, current, onPick) {
      const wrap = el("div", "ydl-chips");
      items.forEach((item) => {
        const b = el("button", "ydl-chipbtn" + (item.value === current ? " on" : ""), item.label);
        if (item.title) b.title = item.title;
        b.onclick = () => {
          wrap.querySelectorAll(".ydl-chipbtn").forEach((n) => n.classList.remove("on"));
          b.classList.add("on");
          onPick(item.value);
        };
        wrap.appendChild(b);
      });
      body.appendChild(wrap);
      return wrap;
    }

    function trimBlock() {
      const box = el("div", "ydl-trim");
      const startInput = el("input", "ydl-input");
      startInput.placeholder = "00:00:00";
      startInput.value = trimStart;
      const endInput = el("input", "ydl-input");
      endInput.placeholder = "00:00:00";
      endInput.value = trimEnd;
      const sync = () => {
        trimStart = startInput.value.trim();
        trimEnd = endInput.value.trim();
      };
      startInput.oninput = sync;
      endInput.oninput = sync;
      const line = el("div", "ydl-trim-line");
      line.appendChild(el("span", "ydl-trim-label", "从"));
      line.appendChild(startInput);
      line.appendChild(el("span", "ydl-trim-label", "到"));
      line.appendChild(endInput);
      box.appendChild(line);
      box.appendChild(el("div", "ydl-trim-hint", "留空表示整段；只裁剪这一段，例如 00:01:30 到 00:02:00"));
      return box;
    }

    function render(data) {
      info = data;
      const label = data.site || siteName;
      const brandText = brand.querySelector(".ydl-brandtext");
      if (brandText) brandText.textContent = "从 " + label + " 下载";
      title.textContent = data.title || "未知标题";
      const bits = [data.channel, fmtDuration(data.duration)].filter(Boolean);
      if (data.isLive) bits.push("直播中");
      if (data.extractor && (!opts.site || !opts.site.id)) bits.push("解析器 " + data.extractor);
      sub.textContent = bits.join(" · ");
      document.title = data.title ? data.title + " · " + label + " 下载" : document.title;

      body.innerHTML = "";
      const variants = data.variants || [];
      const exts = [...new Set(variants.map((v) => v.ext).filter(Boolean))];
      if (formatFilter !== "all" && !exts.includes(formatFilter)) formatFilter = "all";
      sectionLabel("视频", variants.length ? variants.length + " 种" : "");

      const videoBox = el("div", "ydl-videos");

      function drawVideos() {
        videoBox.innerHTML = "";
        if (!variants.length) {
          addSimpleRow("最佳画质", "由 yt-dlp 自动选择", { quality: "best", fmt: "MP4" }, true, videoBox);
          return;
        }
        const shown = variants.filter((v) => formatFilter === "all" || v.ext === formatFilter);
        if (!shown.length) {
          videoBox.appendChild(el("div", "ydl-note", "这个容器格式在本页没有可用档位，换个格式看看"));
          return;
        }
        shown.forEach((v, i) => videoBox.appendChild(buildVideoRow(v, i === 0)));
      }

      if (variants.length && exts.length > 1) {
        chipRow(
          [{ value: "all", label: "全部", title: "显示所有容器格式" }].concat(
            exts.map((x) => ({ value: x, label: x, title: "只看 " + x }))
          ),
          formatFilter,
          (v) => {
            formatFilter = v;
            remember("filter", v);
            drawVideos();
          }
        );
      }

      body.appendChild(videoBox);
      drawVideos();

      if (variants.length && !data.directOnly) {
        addSimpleRow("仅视频（无音轨）", "剪辑素材用：只下画面，音轨交给配乐", {
          kind: "video-only",
          fmt: "SILENT",
        });
      }

      const trimToggle = el("button", "ydl-chipbtn ydl-chipbtn-quiet", "裁剪时间段");
      const trimSlot = el("div", "ydl-trim-slot");
      const closeTrim = () => {
        trimSlot.innerHTML = "";
        trimStart = "";
        trimEnd = "";
        trimToggle.classList.remove("on");
        trimToggle.textContent = "裁剪时间段";
      };
      trimToggle.onclick = () => {
        if (trimSlot.querySelector(".ydl-trim")) {
          closeTrim();
          return;
        }
        trimToggle.classList.add("on");
        trimToggle.textContent = "收起时间段";
        trimSlot.appendChild(trimBlock());
        const firstInput = trimSlot.querySelector(".ydl-input");
        if (firstInput) firstInput.focus();
      };
      const trimWrap = el("div", "ydl-chips");
      trimWrap.appendChild(trimToggle);
      body.appendChild(trimWrap);
      body.appendChild(trimSlot);

      sectionLabel("音频");
      chipRow([
        { value: "320", label: "320k" },
        { value: "256", label: "256k" },
        { value: "192", label: "192k" },
        { value: "128", label: "128k" },
        { value: "64", label: "64k" },
      ], mp3Rate, (v) => {
        mp3Rate = v;
        remember("bitrate", v);
        const note = body.querySelector("#ydl-mp3-note");
        if (note) note.textContent = v + " kbps · CBR";
        const row = body.querySelector("#ydl-mp3-row");
        if (row) row.dataset.bitrate = v;
      });
      addSimpleRow("仅音频 MP3", mp3Rate + " kbps · CBR", {
        kind: "audio",
        url: data.directUrl || "",
        fmt: "MP3",
        bitrate: mp3Rate,
      }, true);
      const mp3Row = body.lastChild;
      mp3Row.id = "ydl-mp3-row";
      mp3Row.dataset.bitrate = mp3Rate;
      mp3Row.onclick = () => startDownload({
        kind: "audio",
        url: data.directUrl || "",
        fmt: "MP3",
        bitrate: mp3Row.dataset.bitrate,
      });
      const mp3Note = mp3Row.querySelector(".ydl-note");
      if (mp3Note) mp3Note.id = "ydl-mp3-note";
      (data.audio || []).slice(0, 3).forEach((a) => {
        addSimpleRow(a.ext + " 原音轨", a.abr ? a.abr + " kbps" : "", {
          formatId: a.formatId, kind: "audio-format", fmt: a.ext, size: a.size,
        });
      });

      const subs = data.subtitles || [];
      if (subs.length) {
        sectionLabel("字幕", subFmt.toUpperCase());
        chipRow([
          { value: "srt", label: "SRT", title: "带时间轴，剪辑软件通用" },
          { value: "vtt", label: "VTT", title: "网页 <track> 标准格式" },
        ], subFmt, (v) => {
          subFmt = v;
          remember("subFmt", v);
          const extra = body.querySelectorAll(".ydl-section-extra");
          const last = extra[extra.length - 1];
          if (last) last.textContent = v.toUpperCase();
        });
        const wrap = el("div", "ydl-subs");
        subs.slice(0, 16).forEach((s) => {
          const b = el("button", "ydl-sub-btn", s.name + (s.auto ? " (自动)" : ""));
          b.title = s.lang;
          b.onclick = () => startSubtitle(s.lang);
          wrap.appendChild(b);
        });
        body.appendChild(wrap);
      }

      sectionLabel("其他");
      const thumbs = (data.thumbs && data.thumbs.length) ? data.thumbs : [];
      if (thumbs.length) {
        thumbs.forEach((t) => {
          const dim = t.width && t.height ? t.width + "×" + t.height : "原始尺寸";
          addSimpleRow("封面图 " + (t.label || ""), dim + " · " + (t.ext || "jpg").toUpperCase(), {
            action: "thumbnail", thumbUrl: t.url, fmt: (t.ext || "jpg").toUpperCase(),
          });
        });
      } else {
        addSimpleRow("下载视频封面", "JPG · 最高分辨率", { action: "thumbnail", fmt: "JPG" });
      }
      if (data.site === "B站" || data.site === "YouTube") {
        addSimpleRow("下载整个合集 / 多P", "最多前 50 个，各自单独成文件", { action: "playlist", fmt: "LIST" });
      }
      const notifyRow = addSimpleRow(
        "完成后弹系统通知",
        notifyDone ? "开 · 点了才改" : "关 · 下载完成只在下载文件夹里找",
        { action: "toggle-notify", fmt: notifyDone ? "ON" : "OFF" }
      );
      notifyRow.onclick = () => {
        notifyDone = !notifyDone;
        remember("notifyDone", notifyDone);
        notifyRow.querySelector(".ydl-fmt").textContent = notifyDone ? "ON" : "OFF";
        notifyRow.querySelector(".ydl-note").textContent = notifyDone
          ? "开 · 点了才改"
          : "关 · 下载完成只在下载文件夹里找";
      };
      addSimpleRow("复制页面链接", targetUrl, { action: "copy", fmt: "URL" });
      setStatus("选择画质后立即开始下载。");
    }

    async function load(target) {
      await ready;
      mp3Rate = settings.bitrate;
      subFmt = settings.subFmt;
      formatFilter = settings.filter;
      notifyDone = settings.notifyDone;
      if (target && target !== targetUrl) {
        targetUrl = target;
        info = null;
        body.innerHTML = "";
        title.textContent = "正在读取…";
        sub.textContent = "";
      }
      if (inlineInfo) {
        render(inlineInfo);
        setStatus("已读取抖音页面中的原始清晰度，选择后立即下载。");
        return;
      }
      setStatus("正在用 yt-dlp 读取画质，通常 5–15 秒…");
      const data = await send({ type: "probe", url: targetUrl });
      if (closed) return;
      if (!data.ok) {
        const stale = !!data.stale;
        title.textContent = stale ? "这个页面还连着旧版扩展" : "读取失败";
        sub.textContent = stale ? "扩展更新后，页面里的脚本需要重新加载" : (opts.site && opts.site.id ? "" : "yt-dlp 没能解析这个页面");
        body.innerHTML = "";
        sectionLabel("可尝试");
        if (stale) {
          ensureReloadRow(true);
        } else {
          addSimpleRow("重试", "重新读取视频信息", { fmt: "↻" }).onclick = () => load(targetUrl);
        }
        if (!stale) {
          candidates.slice(0, 5).forEach((cand) => {
            const label = cand.label || "视频直链";
            const row = addSimpleRow(label, cand.url, { fmt: "LINK" });
            row.onclick = () => load(cand.url);
          });
        }
        setStatus(stale ? "刷新后即可正常下载（⌘R）" : (data.message || "无法读取视频信息"), stale ? "warn" : "err");
        return;
      }
      render(data);
    }

    load();

    return {
      destroy() {
        closed = true;
        root.innerHTML = "";
      },
    };
  }

  window.YTDLPLogo = LOGO;
  window.YTDLPPanel = { mount };
})();
