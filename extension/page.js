// Puts the icon strip on the right edge of every web page, except in pop-up and
// app windows. It only adds the strip and moves page elements aside; it does not
// read or send page content.
(() => {
  const page = document.documentElement;
  if (!(page instanceof HTMLElement)) return;
  // Edge draws a title bar above its panel. Starting the icons this much lower
  // keeps each one under the mouse when a site opens, so a second click closes it.
  const PANEL_HEADER = 45;
  const SHIFT = "data-sidebar-apps-shift";

  const host = document.createElement("sidebar-apps-strip");
  const root = host.attachShadow({ mode: "closed" }); // the page can't reach inside
  // Only sw.js knows for sure whether this is a pop-up window. Until it answers,
  // the icons stay hidden, so they never flash up in one. Two early signs of a
  // pop-up also keep the page from being moved aside for nothing.
  let popup = !toolbar.visible || window.opener ? true : undefined;
  let moving;
  const strip = new SidebarStrip(root, root, { onState: show });

  function show() {
    // The open panel shows the same icons in this same spot. Until they are
    // really on screen, these stay.
    host.hidden = popup !== false || strip.shown;
    // Moving a large page aside takes a moment, so it comes after the icons.
    clearTimeout(moving);
    if (popup || strip.shown) page.removeAttribute("data-sidebar-apps");
    else moving = setTimeout(() => page.setAttribute("data-sidebar-apps", ""), 200);
  }

  host.hidden = true;
  page.toggleAttribute("data-sidebar-apps", !popup);
  page.append(host);

  async function checkWindow() {
    popup = (await chrome.runtime.sendMessage({ type: "popup" }).catch(() => false)) ?? false;
    show();
  }
  checkWindow();
  // Right after Edge starts the answer can take seconds. The icons don't wait that long.
  setTimeout(() => {
    if (popup !== undefined) return;
    popup = false;
    show();
  }, 300);

  // ---------- icons as large as in the open panel, whatever the zoom of the page ----------

  // device: screen pixels per unit at 100 % zoom. standard: Edge's default zoom,
  // which the panel uses.
  let scale = { device: devicePixelRatio, standard: 1 };
  let width = 48;

  function fit() {
    const zoom = (scale.device * scale.standard) / devicePixelRatio / (page.currentCSSZoom ?? 1);
    width = 48 * zoom;
    host.style.zoom = zoom;
    page.style.setProperty("--sidebar-apps-width", `${width}px`);
    strip.nav.style.paddingTop = `${PANEL_HEADER / scale.standard + 4}px`;
  }

  /** Tells the extension about this page; returns its window and learns its zoom. */
  async function connect() {
    const { windowId, zoom, standard } = await chrome.runtime.sendMessage({ type: "hello" });
    const now = { device: devicePixelRatio / zoom, standard };
    if (JSON.stringify(now) !== JSON.stringify(scale)) {
      scale = now;
      chrome.storage.local.set({ scale }); // lets the next page start with the right size
    }
    fit();
    return windowId;
  }

  fit();
  chrome.storage.local.get("scale").then((saved) => {
    if (saved.scale) scale = saved.scale;
    fit();
    strip.start(connect());
  });

  let ratio = devicePixelRatio;
  addEventListener("resize", () => {
    if (devicePixelRatio === ratio || !chrome.runtime?.id) return;
    ratio = devicePixelRatio;
    fit();
    connect();
  });

  // ---------- elements pinned to the window don't follow the page margin ----------

  function shift(el) {
    if (el === host || el.hasAttribute(SHIFT)) return;
    const style = getComputedStyle(el);
    if (style.position !== "fixed" && style.position !== "absolute") return;
    if (style.position === "absolute") {
      const free = el.offsetParent === document.body && getComputedStyle(document.body).position === "static";
      if (!free || getComputedStyle(page).position !== "static") return;
    }
    if (!(parseFloat(style.right) < width) || parseFloat(style.marginRight) >= width) return;
    const box = el.getBoundingClientRect();
    const free = page.clientWidth - width;
    if (box.width && box.right <= free) return;
    const full = box.width ? box.width > free : /^100(%|vw)$/.test(style.width);
    el.setAttribute(SHIFT, full ? "full" : "");
  }

  let waiting = new Set();
  function flush() {
    const batch = waiting;
    waiting = new Set();
    for (const el of batch) {
      if (!el.isConnected) continue;
      shift(el);
      if (batch.deep?.has(el)) for (const child of el.querySelectorAll("*")) shift(child);
    }
  }
  function queue(el, deep) {
    if (!waiting.size) setTimeout(flush, 150);
    waiting.add(el);
    if (deep) (waiting.deep ??= new Set()).add(el);
  }

  new MutationObserver((changes) => {
    for (const { type, target, addedNodes } of changes) {
      if (type === "attributes") queue(target, false);
      for (const node of addedNodes) if (node.nodeType === Node.ELEMENT_NODE) queue(node, true);
    }
    if (!host.isConnected && chrome.runtime?.id) page.append(host);
  }).observe(page, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });
  addEventListener("load", () => queue(page, true));

  // ---------- coming back to this tab ----------

  async function lookAgain() {
    checkWindow();
    strip.windowId = await connect(); // the tab may have moved to another window
    strip.refresh();
  }
  chrome.runtime.onMessage.addListener(({ type }) => {
    if (type === "moved") lookAgain();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    if (!chrome.runtime?.id) {
      // The extension was updated or removed; this copy no longer works.
      host.remove();
      page.removeAttribute("data-sidebar-apps");
      return;
    }
    lookAgain();
  });
})();
