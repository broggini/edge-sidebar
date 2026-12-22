// Runs in the sites you added, but only does something when the site sits
// directly inside this extension's panel. It reports the current address and
// icon to the panel, so Back, Reload and "Open in new tab" work. It reads no
// page content.
(() => {
  const panel = chrome.runtime.getURL("").replace(/\/$/, "");
  if (window === window.top || window.parent !== window.top) return;
  if (location.ancestorOrigins[0] !== panel) return;

  const send = (type, extra = {}) =>
    window.parent.postMessage({ from: "sidebar-apps", type, ...extra }, panel);

  send("here", { url: location.href });

  addEventListener("DOMContentLoaded", () => send("ready"));
  addEventListener("pagehide", () => send("leave"));
  window.navigation?.addEventListener("currententrychange", (event) =>
    send("here", { url: location.href, replace: event.navigationType === "replace" }),
  );
  addEventListener("load", () => {
    const icons = [...document.querySelectorAll('link[rel~="icon" i]')];
    const size = (link) => (link.type === "image/svg+xml" ? 1000 : parseInt(link.sizes?.[0]) || 0);
    const best = icons.sort((a, b) => size(b) - size(a))[0]?.href;
    if (best?.startsWith("https://")) send("icon", { icon: best });
  });
  addEventListener("message", (event) => {
    if (event.source === window.parent && event.origin === panel && event.data?.type === "reload") {
      location.reload();
    }
  });
})();
