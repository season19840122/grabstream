(function () {
  const url = new URLSearchParams(location.search).get("u");
  if (!url) {
    document.getElementById("app").innerHTML =
      '<div class="ydl-root"><div class="ydl-empty"><b>缺少视频链接</b>请从视频页面的右键菜单重新打开。</div></div>';
    return;
  }
  const found = window.YTDLP.detect({ href: url }, null);
  const site = found.site;
  const host = (() => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return "视频";
    }
  })();
  window.YTDLPPanel.mount(document.getElementById("app"), found.url || url, {
    site: site || { name: host },
  });
})();
