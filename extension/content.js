(async function () {
  if (window.__ytdlpHelperLoaded) return;
  window.__ytdlpHelperLoaded = true;
  if (!window.YTDLP) return;

  let css = "";
  try {
    css = await (await fetch(chrome.runtime.getURL("panel.css"))).text();
  } catch {
    /* 扩展重载后旧页面的资源地址可能失效：样式缺失也要让面板打开，
       至少能把"刷新页面"的提示显示出来 */
  }

  const host = document.createElement("div");
  host.id = "ytdlp-helper-root";
  const shadow = host.attachShadow({ mode: "open" });

  const extraCss = `
    :host { all: initial; }
    .ydl-fab {
      position: fixed; top: 50%;
      z-index: 2147483000;
      display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
      width: 36px; height: 100px; padding: 0; border: 0; border-radius: 12px;
      background: var(--ytdlp-accent, #ff0033); color: #fff; cursor: pointer;
      font: 600 12px/1 -apple-system, "PingFang SC", sans-serif;
      box-shadow: 0 6px 22px rgba(0,0,0,.34);
      opacity: .82; transition: opacity .16s ease, filter .16s ease;
      touch-action: none; user-select: none; -webkit-user-select: none;
    }
    .ydl-fab[data-edge="right"] { border-radius: 12px 0 0 12px; }
    .ydl-fab[data-edge="left"] { border-radius: 0 12px 12px 0; }
    .ydl-fab:hover { opacity: 1; filter: brightness(1.08); }
    .ydl-fab.ydl-dragging { cursor: grabbing; opacity: 1; transition: none; }
    .ydl-fab svg { width: 17px; height: 17px; flex: none; }
    .ydl-fab .ydl-grip {
      width: 10px; height: 12px; flex: none; margin-bottom: 3px;
      background-image: radial-gradient(circle, rgba(255,255,255,.72) 1px, transparent 1.2px);
      background-size: 5px 4px; background-position: 0 0;
    }
    .ydl-fab .ydl-txt {
      flex: none; display: flex; flex-direction: column; align-items: center; gap: 2px;
      font-size: 13px; line-height: 1.1; letter-spacing: 0; font-weight: 600;
    }
    .ydl-fab .ydl-txt span { display: block; }
    .ydl-fab[hidden] { display: none; }
    .ydl-choose {
      position: fixed; left: 0; top: 0;
      z-index: 2147483002;
      width: min(340px, calc(100vw - 66px)); max-height: 320px; overflow: auto;
      background: #17191d; border: 1px solid #333a45; border-radius: 12px;
      box-shadow: 0 18px 50px rgba(0,0,0,.5); padding: 6px;
      font: 13px/1.4 -apple-system, "PingFang SC", sans-serif; color: #e6e8ec;
    }
    .ydl-choose[hidden] { display: none; }
    .ydl-choose-head { padding: 6px 8px 8px; color: #8b93a1; font-size: 11px; }
    .ydl-choose-item {
      display: block; width: 100%; text-align: left; cursor: pointer;
      background: none; border: 0; border-radius: 8px; padding: 7px 8px; color: #e6e8ec;
      font: inherit;
    }
    .ydl-choose-item:hover { background: #22262d; }
    .ydl-choose-label { display: block; }
    .ydl-choose-url { display: block; color: #7d8593; font-size: 11px; word-break: break-all; }
    .ydl-wrap {
      position: fixed; left: 0; top: 0;
      z-index: 2147483001;
      width: min(408px, calc(100vw - 66px)); height: min(620px, calc(100vh - 96px));
      border: 1px solid #333a45; border-radius: 14px; overflow: hidden;
      background: #17191d; box-shadow: 0 20px 60px rgba(0,0,0,.55);
    }
    .ydl-wrap[hidden] { display: none; }
    .ydl-mount { height: 100%; }

    /* YouTube 自己的弹层（"保存到…"、分享、设置等）在 2200 左右，
       把抓流整体压到它下面，避免盖住站点弹窗；其他站点保持最高层。 */
    :host([data-site="youtube"]) .ydl-fab { z-index: 2100; }
    :host([data-site="youtube"]) .ydl-wrap { z-index: 2101; }
    :host([data-site="youtube"]) .ydl-choose { z-index: 2102; }
  `;
  // 构造式样式表不受页面 CSP 限制；老浏览器回退到 <style>
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css + extraCss);
    shadow.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement("style");
    style.textContent = css + extraCss;
    shadow.appendChild(style);
  }

  const fab = document.createElement("button");
  fab.className = "ydl-fab";
  fab.hidden = true;
  fab.title = "抓流 · 点击下载，按住可沿屏幕边缘上下拖动";
  fab.setAttribute("aria-label", "抓流：下载当前视频");
  fab.innerHTML =
    '<i class="ydl-grip" aria-hidden="true"></i>' +
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 3v10.2l3.6-3.6L17 11l-5 5-5-5 1.4-1.4L12 13.2V3h0zM5 19h14v2H5z"/></svg>' +
    '<span class="ydl-txt"><span>下</span><span>载</span></span>';
  shadow.appendChild(fab);

  const wrap = document.createElement("div");
  wrap.className = "ydl-wrap";
  wrap.hidden = true;
  const mountEl = document.createElement("div");
  mountEl.className = "ydl-mount";
  wrap.appendChild(mountEl);
  shadow.appendChild(wrap);

  const chooser = document.createElement("div");
  chooser.className = "ydl-choose";
  chooser.hidden = true;
  shadow.appendChild(chooser);

  // ── 悬浮按钮：贴左/右边缘，沿边上下滑动，位置记在本地 ──
  const POS_KEY = "fabEdge"; // 旧版的 fabPos（right/bottom）不再读取
  const MARGIN = 12;
  const EDGE_GAP = 8; // 离屏幕顶/底的最小距离
  const DEFAULT_POS = { edge: "right", top: null }; // top 为 null 表示垂直居中
  let pos = { ...DEFAULT_POS };

  function fabSize() {
    return { w: fab.offsetWidth || 34, h: fab.offsetHeight || 88 };
  }

  function clampTop(top) {
    const { h } = fabSize();
    return Math.min(Math.max(top, EDGE_GAP), Math.max(EDGE_GAP, innerHeight - h - EDGE_GAP));
  }

  // pos.top 为 null 表示"还没拖过"，始终垂直居中；拖过之后才记绝对位置
  function effectiveTop() {
    if (pos.top == null) return Math.round((innerHeight - fabSize().h) / 2);
    return clampTop(pos.top);
  }

  function applyFabPos() {
    const edge = pos.edge === "left" ? "left" : "right";
    pos.edge = edge;
    fab.dataset.edge = edge;
    fab.style.left = edge === "left" ? "0px" : "auto";
    fab.style.right = edge === "right" ? "0px" : "auto";
    fab.style.top = effectiveTop() + "px";
  }

  function savePos() {
    try {
      chrome.storage.local.set({ [POS_KEY]: pos });
    } catch {
      /* 存储不可用时仅当前页面有效 */
    }
  }

  try {
    chrome.storage.local.get(POS_KEY, (data) => {
      const saved = data && data[POS_KEY];
      if (saved && (saved.edge === "left" || saved.edge === "right")) {
        pos = {
          edge: saved.edge,
          top: Number.isFinite(saved.top) ? saved.top : null,
        };
        applyFabPos();
        if (!wrap.hidden) placePopup(wrap);
        if (!chooser.hidden) placePopup(chooser);
      }
    });
  } catch {
    /* 忽略 */
  }

  applyFabPos();

  // 弹层跟着按钮走：按钮贴哪条边，面板就从哪条边往里展开，
  // 垂直方向与按钮居中对齐，再夹进视口，避免压住按钮本身
  function placePopup(el) {
    const gap = 10;
    const rect = fab.getBoundingClientRect();
    el.style.left = "0px";
    el.style.top = "0px";
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const vw = innerWidth;
    const vh = innerHeight;

    let left = pos.edge === "right" ? rect.left - w - gap : rect.right + gap;
    left = Math.min(Math.max(left, MARGIN), Math.max(MARGIN, vw - w - MARGIN));

    let top = rect.top + rect.height / 2 - h / 2;
    top = Math.min(Math.max(top, MARGIN), Math.max(MARGIN, vh - h - MARGIN));

    el.style.left = Math.round(left) + "px";
    el.style.top = Math.round(top) + "px";
  }

  let drag = null;

  // 页面（YouTube 等）会在捕获阶段拦 pointer 事件、启动原生拖拽，
  // 所以按下后把后续 move/up 挂到 window 捕获阶段，并用 draggable=false 兜底
  function onWindowMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    e.preventDefault();
    const dy = e.clientY - drag.y;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dy) < 4 && Math.abs(dx) < 4) return;
    if (!drag.moved) {
      drag.moved = true;
      fab.classList.add("ydl-dragging");
    }
    // 上下跟随指针；指针越过屏幕中线就换到另一边
    pos = {
      edge: e.clientX < innerWidth / 2 ? "left" : "right",
      top: clampTop(drag.top + dy),
    };
    applyFabPos();
    // 拖动过程中面板实时跟随，避免松手时突然跳位
    if (!wrap.hidden) placePopup(wrap);
    if (!chooser.hidden) placePopup(chooser);
  }

  function onWindowUp(e) {
    if (!drag || (e.pointerId !== undefined && e.pointerId !== drag.pointerId)) return;
    endDrag(e);
  }

  // 挂在 window 捕获阶段：页面（YouTube 播放器等）无法在我们之前把事件拦掉
  function onWindowDown(e) {
    if (e.button !== 0 || fab.hidden) return;
    const path = e.composedPath ? e.composedPath() : [];
    if (!path.includes(fab) && e.target !== fab) return;
    e.preventDefault();
    e.stopPropagation();
    drag = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      top: effectiveTop(),
      moved: false,
    };
    window.addEventListener("pointermove", onWindowMove, true);
    window.addEventListener("pointerup", onWindowUp, true);
    window.addEventListener("pointercancel", onWindowUp, true);
  }

  window.addEventListener("pointerdown", onWindowDown, true);

  function endDrag(e) {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    window.removeEventListener("pointermove", onWindowMove, true);
    window.removeEventListener("pointerup", onWindowUp, true);
    window.removeEventListener("pointercancel", onWindowUp, true);
    fab.classList.remove("ydl-dragging");
    try {
      fab.releasePointerCapture(e.pointerId);
    } catch {
      /* 忽略 */
    }
    if (!moved) {
      // 页面可能吞掉原生 click，这里直接把"没移动"当作点击处理
      if (e.type === "pointerup") togglePanel();
      return;
    }
    // 贴边：水平方向不保留中间位置
    pos = { edge: pos.edge, top: clampTop(pos.top) };
    applyFabPos();
    savePos();
    if (!wrap.hidden) placePopup(wrap);
    if (!chooser.hidden) placePopup(chooser);
  }

  fab.addEventListener("dragstart", (e) => e.preventDefault());

  window.addEventListener("resize", () => {
    applyFabPos();
    if (!wrap.hidden) placePopup(wrap);
    if (!chooser.hidden) placePopup(chooser);
  });

  const ACCENTS = {
    youtube: "#ff0033",
    bilibili: "#00aeec",
    douyin: "#161823",
    xiaohongshu: "#ff2442",
    weibo: "#e6162d",
    tiktok: "#161823",
    twitter: "#111111",
    instagram: "#c13584",
    facebook: "#1877f2",
    vimeo: "#1ab7ea",
  };

  document.documentElement.appendChild(host);

  let panel = null;
  let panelUrl = "";
  let currentSite = null;
  let currentCandidates = [];
  let currentVideoInfo = null;

  function detect() {
    const found = window.YTDLP.detect(location, document);
    currentSite = found.site;
    currentCandidates = found.candidates || [];
    currentVideoInfo = found.videoInfo || null;
    return found;
  }

  function hostLabel() {
    return location.hostname.replace(/^www\./, "");
  }

  function close() {
    wrap.hidden = true;
    chooser.hidden = true;
    if (panel) panel.destroy();
    panel = null;
    panelUrl = "";
  }

  function open(url, label, videoInfo) {
    wrap.hidden = false;
    chooser.hidden = true;
    placePopup(wrap);
    if (panel && panelUrl === url) return;
    if (panel) panel.destroy();
    panelUrl = url;
    panel = window.YTDLPPanel.mount(mountEl, url, {
      onClose: close,
      site: currentSite || { name: label || hostLabel() },
      candidates: currentCandidates,
      videoInfo: videoInfo || currentVideoInfo,
    });
  }

  function showChooser() {
    chooser.innerHTML = "";
    const head = document.createElement("div");
    head.className = "ydl-choose-head";
    head.textContent = "这个页面找到 " + currentCandidates.length + " 个视频源，选一个";
    chooser.appendChild(head);

    const pageRow = document.createElement("button");
    pageRow.className = "ydl-choose-item";
    pageRow.innerHTML =
      '<span class="ydl-choose-label">整个页面（通用解析）</span>' +
      '<span class="ydl-choose-url">' + location.href.replace(/[<>&]/g, "") + "</span>";
    pageRow.onclick = () => open(location.href, hostLabel(), null);
    chooser.appendChild(pageRow);

    currentCandidates.forEach((cand) => {
      const row = document.createElement("button");
      row.className = "ydl-choose-item";
      const label = document.createElement("span");
      label.className = "ydl-choose-label";
      label.textContent = cand.label;
      const sub = document.createElement("span");
      sub.className = "ydl-choose-url";
      sub.textContent = cand.url;
      row.appendChild(label);
      row.appendChild(sub);
      row.onclick = () => open(cand.url, cand.label, null);
      chooser.appendChild(row);
    });
    chooser.hidden = false;
    wrap.hidden = true;
    placePopup(chooser);
  }

  function togglePanel() {
    if (!wrap.hidden || !chooser.hidden) {
      close();
      return;
    }
    if (currentCandidates.length > 1) {
      showChooser();
      return;
    }
    if (currentCandidates.length === 1) {
      open(currentCandidates[0].url, currentCandidates[0].label, null);
      return;
    }
    open(location.href, hostLabel(), currentVideoInfo);
  }

  // 指针点击已由上面的 pointerdown/up 处理；这里只响应键盘（Enter/Space，detail 为 0），
  // 拖拽松手后浏览器补发的那次 click 直接忽略，不再依赖计时器
  fab.addEventListener("click", (e) => {
    if (e.detail !== 0) return;
    togglePanel();
  });

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== "grabstream:douyin-detail" || !data.detail) return;
    window.__GRABSTREAM_DOUYIN__ = data.detail;
    resolved = false;
    misses = 0;
    sync();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && (!wrap.hidden || !chooser.hidden)) close();
  }, true);

  let lastHref = "";
  let resolved = false;
  let misses = 0;
  let timer = null;

  function sync() {
    // 用当前地址做去重键：白名单站点的规范链接可能和地址栏不同（youtu.be、?t=30），
    // 若拿规范链接比较会每轮都重扫并关掉已打开的面板。
    const key = location.href;
    if (key === lastHref && resolved) return true;
    const found = detect();
    const siteId = found.site ? found.site.id : "generic";
    const count = found.candidates.length;
    lastHref = key;
    // 已知站点，或通用页面里抓到了直链 / 存在播放器元素，都算这一页有东西可下
    resolved = !!(found.site || count || found.hasMedia);
    misses = resolved ? 0 : misses + 1;
    host.dataset.site = siteId;
    fab.hidden = !resolved;
    fab.style.setProperty("--ytdlp-accent", ACCENTS[siteId] || "#ff0033");
    if (!wrap.hidden || !chooser.hidden) close();
    return resolved;
  }

  // 页面里往往是异步插入播放器：DOM 变化时再测一次，比高频轮询温和得多
  let observerTimer = null;
  const observer = new MutationObserver(() => {
    if (resolved || observerTimer) return;
    observerTimer = setTimeout(() => {
      observerTimer = null;
      sync();
    }, 500);
  });
  try {
    observer.observe(document.documentElement, { childList: true, subtree: true });
  } catch {
    /* 忽略：极少数页面不允许观察 */
  }

  function loop() {
    const ok = sync();
    // 没结果时逐步放慢，避免在纯文字页面上不停扫描 DOM
    const delay = ok || misses <= 10 ? 1200 : 5000;
    clearTimeout(timer);
    timer = setTimeout(loop, delay);
  }

  window.addEventListener("yt-navigate-finish", () => {
    resolved = false;
    misses = 0;
    sync();
  });
  loop();

  // 全屏时让视频独占屏幕：抓流的悬浮按钮和面板一起收起，退出全屏再恢复
  function syncFullscreen() {
    const fs = !!(document.fullscreenElement || document.webkitFullscreenElement);
    const want = fs ? "none" : "";
    if (host.style.display === want) return;
    host.style.display = want;
    if (!fs) {
      applyFabPos();
      if (!wrap.hidden) placePopup(wrap);
      if (!chooser.hidden) placePopup(chooser);
    }
  }
  for (const ev of ["fullscreenchange", "webkitfullscreenchange"]) {
    document.addEventListener(ev, syncFullscreen, true);
  }
  syncFullscreen();
})();
