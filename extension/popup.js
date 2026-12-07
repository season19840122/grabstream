(function () {
  const app = document.getElementById("app");
  const LOGO = window.YTDLPLogo;

  function empty(title, text) {
    const box = document.createElement("div");
    box.className = "ydl-root";
    box.innerHTML = `<div class="ydl-head"><div class="ydl-brand">
      <span class="ydl-logo">${LOGO}</span><span class="ydl-brandtext">抓流</span></div></div>
      <div class="ydl-empty"><b>${title}</b>${text}</div>`;
    app.appendChild(box);
  }

  function start(url) {
    const found = window.YTDLP.detect({ href: url }, null);
    const site = found.site;
    let target = "";
    if (site) {
      try {
        target = site.pick({ href: url }, null) || "";
      } catch {
        target = "";
      }
      if (!target) {
        empty("这个页面没有可下载的视频", "打开具体的视频页面，再点扩展图标。");
        return;
      }
    }
    if (!target) {
      // 未知站点：直接让 yt-dlp 解析整个页面
      let host = "视频";
      try {
        host = new URL(url).hostname.replace(/^www\./, "");
      } catch {
        host = "视频";
      }
      window.YTDLPPanel.mount(app, url, { site: { name: host } });
      return;
    }
    window.YTDLPPanel.mount(app, target, { site });
  }

  const preset = new URLSearchParams(location.search).get("u");
  if (preset) {
    start(preset);
  } else {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const url = tabs && tabs[0] && tabs[0].url;
      if (!url) empty("读不到当前页面", "请刷新页面后再试，或直接从右键菜单选择画质。");
      else start(url);
    });
  }
})();
