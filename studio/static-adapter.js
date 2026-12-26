/* Read-only static adapter for GitHub Pages deployment of Camera Studio. */
(function () {
  const origFetch = window.fetch.bind(window);
  const READONLY_ERR = "当前为在线只读展示版，渲染与保存功能请在本机运行 Camera Studio";

  const GET_MAP = {
    "/api/projects": "data/projects.json",
    "/api/config": "data/config.json",
    "/api/scene": "data/scene.json",
    "/api/scene/geometry": "data/geometry.json",
    "/api/scene/floorplan": "data/floorplan.json",
    "/api/cameras": "data/cameras.json",
    "/api/refs": "data/refs.json",
  };

  function jsonResponse(obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }

  function normalizeApiPath(rawUrl) {
    if (!rawUrl) return null;
    if (rawUrl.startsWith("/api/")) {
      return rawUrl.split("?")[0];
    }
    try {
      const u = new URL(rawUrl, window.location.href);
      if (u.origin === window.location.origin && u.pathname.startsWith("/api/")) {
        return u.pathname;
      }
    } catch (_) {
      /* ignore */
    }
    return null;
  }

  window.fetch = function (input, opts) {
    const rawUrl = typeof input === "string" ? input : (input && input.url) || "";
    const apiPath = normalizeApiPath(rawUrl);
    if (!apiPath) {
      return origFetch(input, opts);
    }
    const method = ((opts && opts.method) || "GET").toUpperCase();
    if (method === "GET") {
      if (GET_MAP[apiPath]) {
        return origFetch(GET_MAP[apiPath]);
      }
      if (apiPath === "/api/render/jobs") {
        return Promise.resolve(jsonResponse({ jobs: [], worker: { state: "stopped", device: "只读" } }, 200));
      }
      if (apiPath === "/api/export/gallery/status") {
        return Promise.resolve(jsonResponse({ exists: true, preview_url: "../", updated_at: 0 }, 200));
      }
    }
    return Promise.resolve(jsonResponse({ error: READONLY_ERR }, 400));
  };

  const OrigEventSource = window.EventSource;
  window.EventSource = function (url, config) {
    const apiPath = normalizeApiPath(String(url || ""));
    if (apiPath === "/api/render/stream") {
      return {
        addEventListener() {},
        removeEventListener() {},
        close() {},
      };
    }
    return OrigEventSource ? new OrigEventSource(url, config) : { addEventListener() {}, removeEventListener() {}, close() {} };
  };

  window.addEventListener("DOMContentLoaded", function () {
    const forceLabel = document.getElementById("chkForceRender")?.closest("label");
    if (forceLabel) forceLabel.style.display = "none";
  });
})();
