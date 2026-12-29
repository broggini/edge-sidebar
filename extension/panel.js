import { loadApps, saveApps, syncRules, siteOf, originsOf, learnIcon } from "./lib.js";

const $ = (id) => document.getElementById(id);
const strip = new SidebarStrip(document, $("strip"), { cache: localStorage }); // first, so the icons never go missing

// With its animations turned off, Edge doesn't slide the panel in. The panel can't
// see that, so the helper program notices it and the answer is kept for next time.
const slides = localStorage.getItem("slides") !== "no";
/** Milliseconds since the panel became visible. */
function shownSince() {
  const shown = performance.getEntriesByType("visibility-state").findLast(({ name }) => name === "visible");
  return shown ? performance.now() - shown.startTime : 0;
}

// Edge slides the panel in from the right, so icons at its far end would stay
// outside the window until the slide is over. Moving them along keeps them at
// the window's edge. The steps are Edge 159's own motion: [ms, share of the
// panel that is visible], 30 ms late so the icons are never cut off. Edge is
// moving to a new panel, which moves differently.
const OLD_SLIDE = [[0, 0], [80, 0.18], [105, 0.37], [130, 0.7], [155, 0.84], [180, 0.88], [205, 0.94], [230, 0.96], [280, 0.99], [330, 1]];
const NEW_SLIDE = [[0, 0], [45, 0.01], [80, 0.05], [110, 0.12], [145, 0.22], [178, 0.35], [195, 0.44], [213, 0.54], [229, 0.65], [245, 0.77], [262, 0.89], [278, 0.97], [295, 1]];
/** Edge's old panel always opens at its standard width. */
const isOldPanel = () => Math.abs(innerWidth - 382) < 2;
function followSlide() {
  if (!slides || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const slide = isOldPanel() ? OLD_SLIDE : NEW_SLIDE;
  const [duration] = slide.at(-1);
  const end = innerWidth - $("strip").offsetWidth;
  const steps = slide.map(([time, share]) => ({
    offset: time / duration,
    transform: `translateX(${Math.max(0, share * innerWidth - $("strip").offsetWidth) - end}px)`,
  }));
  $("strip").animate(steps, duration).currentTime = shownSince();
}
if (document.visibilityState === "visible") followSlide();
else document.addEventListener("visibilitychange", followSlide, { once: true });

const widthRestored = restoreWidth(); // early, because every moment of waiting is visible

/** Resolves once the icons are on screen; frames are only drawn while the panel is visible. */
const painted = new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
const { id: windowId } = await chrome.windows.getCurrent();
const stateKey = `panel-${windowId}`;
strip.start(windowId);
// Until this note arrives, the pages keep their own icons visible.
painted.then(() => chrome.storage.session.set({ [`shown-${windowId}`]: true }));

// This connection breaks when the panel closes, which tells sw.js to bring the
// icons back on the pages. Reconnect when only the background part went to sleep.
(function stayConnected() {
  chrome.runtime.connect({ name: stateKey }).onDisconnect.addListener(stayConnected);
})();

// ---------- width ----------

// Edge's old panel opens at its standard width every time. The helper program can
// move Edge's resize handle, so it brings back the width the user last dragged
// the panel to. The new panel keeps its width, so there it is only needed once.
// Without the helper, everything else still works.
async function restoreWidth() {
  const [{ width }, { looked }] = await Promise.all([chrome.storage.local.get("width"), chrome.storage.session.get("looked")]);
  if (!innerWidth) await new Promise((done) => addEventListener("resize", done, { once: true })); // not laid out yet
  if (isOldPanel()) localStorage.removeItem("kept");
  const fits = !width || Math.abs(width - innerWidth) < 2 || !!localStorage.getItem("kept");
  if (fits && looked) return; // once per start of Edge, find out whether it slides
  const pixels = (size) => Math.round(size * devicePixelRatio);
  const size = { width: pixels(innerWidth), height: pixels(innerHeight), target: pixels(width || innerWidth), still: slides ? 0 : 1, look: fits ? 1 : 0 };
  const answer = await chrome.runtime.sendMessage({ type: "width", size }).catch(() => null);
  // If the helper saw the panel late, it may have missed a slide that was already over.
  const seen = answer?.seen ? answer.seen - (Date.now() - shownSince()) : Infinity;
  if (answer?.slid || seen < 180) {
    localStorage.setItem("slides", answer.slid ? "yes" : "no");
    chrome.storage.session.set({ looked: true });
  }
  if (answer?.keeps) localStorage.setItem("kept", "yes");
  if (!answer?.ok) console.info("Width not restored:", answer?.note ?? "helper not available");
}

/** Remembers only what the user dragged, not changes caused by a new window size or zoom. */
async function rememberWidth() {
  const surroundings = async () => `${(await chrome.windows.get(windowId)).width} ${devicePixelRatio}`;
  let before = await surroundings();
  let last = innerWidth;
  let waiting;
  addEventListener("resize", () => {
    clearTimeout(waiting);
    waiting = setTimeout(async () => {
      const now = await surroundings();
      const { [stateKey]: open } = await chrome.storage.session.get(stateKey); // Edge also changes the width while closing
      if (open && now === before && innerWidth !== last) chrome.storage.local.set({ width: innerWidth });
      before = now;
      last = innerWidth;
    }, 300);
  });
}
widthRestored.then(() => setTimeout(rememberWidth, 300)); // the helper's last steps may still arrive

let apps = [];
let activeId = null;
/** App id -> { frame, history, alive, blocked, loading } for every app opened so far. */
const views = new Map();

const appById = (id) => apps.find((app) => app.id === id);
const currentUrl = (app) => views.get(app.id)?.history.at(-1) ?? app.url;

// ---------- opening apps ----------

async function openApp(id) {
  const app = appById(id);
  if (!app) return;
  activeId = id;
  chrome.storage.local.set({ active: id });
  chrome.storage.session.set({ [stateKey]: id }); // marks the icon as open on every page
  if (!views.has(id)) {
    const allowed = await chrome.permissions.contains({ origins: originsOf(app) });
    if (allowed && !views.has(id)) createView(app);
  }
  render();
}

function createView(app) {
  const frame = document.createElement("iframe");
  const view = { frame, history: [], alive: false, blocked: false, loading: true };
  frame.title = app.name;
  frame.allow = "autoplay; clipboard-read; clipboard-write; encrypted-media; fullscreen; picture-in-picture";
  // No allow-top-navigation: a site must not replace the whole sidebar.
  frame.sandbox =
    "allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox";
  frame.addEventListener("load", () => {
    view.loading = false;
    render();
    // frame.js reports in from every page that really loaded. Silence means
    // the browser showed an error page or a site we have no access to.
    setTimeout(() => {
      view.blocked = !view.alive;
      render();
    }, 300);
  });
  frame.src = app.url;
  views.set(app.id, view);
  $("frames").append(frame);
}

function closeView(id) {
  views.get(id)?.frame.remove();
  views.delete(id);
}

addEventListener("message", (event) => {
  const data = event.data;
  if (data?.from !== "sidebar-apps") return;
  const found = [...views].find(([, view]) => view.frame.contentWindow === event.source);
  if (!found) return;
  const [id, view] = found;

  if (data.type === "ready") {
    view.loading = false;
    render();
  }

  if (data.type === "leave") {
    view.alive = false;
    view.loading = true;
    render();
  }

  if (data.type === "here" && URL.canParse(data.url) && new URL(data.url).origin === event.origin) {
    view.alive = true;
    view.blocked = false;
    if (data.replace) view.history.pop();
    if (view.history.at(-1) !== data.url) view.history.push(data.url);
    if (view.history.length > 50) view.history.shift();
    render();
  }

  if (data.type === "icon" && typeof data.icon === "string" && data.icon.startsWith("https://")) {
    learnIcon(id, data.icon);
  }
});

// ---------- drawing ----------

function render() {
  const app = appById(activeId);
  const view = views.get(activeId);

  for (const [id, { frame }] of views) frame.classList.toggle("active", id === activeId);

  $("bar").hidden = !app;
  $("bar").classList.toggle("loading", Boolean(view?.loading));
  if (app) {
    $("name").textContent = app.name;
    $("domain").textContent = new URL(currentUrl(app)).hostname.replace(/^www\./, "");
    $("back").disabled = !view || view.history.length < 2;
    $("home").disabled = $("reload").disabled = !view;
  }

  if (!app) {
    showNotice("Your sidebar", "Pick an icon on the right, or add a site with +.", ["Add a site", showAddDialog]);
  } else if (!view) {
    showNotice(
      `Allow ${app.name} here`,
      `Edge needs your permission before ${app.site} can be shown in the sidebar.`,
      ["Allow", () => allowAndOpen(app)],
    );
  } else if (view.blocked) {
    showNotice(
      `${app.name} isn't available here yet`,
      "If it needs you to sign in, do that in a normal tab first, then reload. If you are offline, reconnect and reload.",
      ["Open in new tab", popOut],
      ["Reload", goHome],
    );
  } else {
    $("notice").hidden = true;
  }
}

function showNotice(title, text, primary, secondary) {
  const notice = $("notice");
  notice.hidden = false;
  notice.querySelector("h1").textContent = title;
  notice.querySelector("p").textContent = text;
  for (const [selector, action] of [[".primary", primary], [".secondary", secondary]]) {
    const button = notice.querySelector(selector);
    button.hidden = !action;
    if (action) [button.textContent, button.onclick] = action;
  }
}

async function allowAndOpen(app) {
  if (await chrome.permissions.request({ origins: originsOf(app) })) openApp(app.id);
}

// ---------- header buttons ----------

function goHome() {
  const view = views.get(activeId);
  view.history = [];
  view.loading = true;
  view.frame.src = appById(activeId).url;
  render();
}

function goBack() {
  const view = views.get(activeId);
  view.history.pop();
  view.frame.src = view.history.at(-1);
  render();
}

function reload() {
  const view = views.get(activeId);
  if (view.alive) view.frame.contentWindow.postMessage({ type: "reload" }, "*");
  else goHome();
}

function popOut() {
  chrome.tabs.create({ url: currentUrl(appById(activeId)) });
}

$("home").onclick = goHome;
$("back").onclick = goBack;
$("reload").onclick = reload;
$("popout").onclick = popOut;

// ---------- the list changed, here or on a web page ----------

async function applyApps(newApps) {
  const before = new Map(apps.map((app) => [app.id, app]));
  apps = newApps;
  await syncRules(apps);
  for (const id of [...views.keys()]) {
    const app = appById(id);
    if (!app || app.mobile !== before.get(id)?.mobile) closeView(id);
  }
  if (activeId && !appById(activeId)) activeId = null;
  if (activeId && !views.has(activeId)) await openApp(activeId);
  render();
}

// ---------- adding a site ----------

function showAddDialog() {
  $("addDialog").querySelector("form").reset();
  $("addError").textContent = "";
  $("addDialog").showModal();
}

/** Accepts "example.com" as well as a full address; returns null if unusable. */
function parseAddress(text) {
  const value = text.trim();
  const full = /^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[^/]+:\d+/.test(value) ? value : `https://${value}`;
  if (!URL.canParse(full)) return null;
  const url = new URL(full);
  return url.protocol === "https:" && url.hostname.includes(".") ? url.href : null;
}

$("addCancel").onclick = () => $("addDialog").close();

$("useTab").onclick = async () => {
  if (!(await chrome.permissions.request({ permissions: ["tabs"] }))) return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url?.startsWith("https://")) {
    $("addError").textContent = "This tab has no web address that can be added.";
    return;
  }
  $("addError").textContent = "";
  $("addUrl").value = tab.url;
  $("addName").value = tab.title ?? "";
};

$("addDialog").querySelector("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const url = parseAddress($("addUrl").value);
  if (!url) {
    $("addError").textContent = "Enter a web address that starts with https://, such as https://example.com.";
    return;
  }
  const site = siteOf(url);
  const app = {
    id: crypto.randomUUID(),
    name: $("addName").value.trim() || site,
    url,
    site,
    mobile: $("addMobile").checked,
  };
  if (!(await chrome.permissions.request({ origins: originsOf(app) }))) {
    $("addError").textContent = `Without permission, ${site} can't be shown in the sidebar.`;
    return;
  }
  $("addDialog").close();
  await saveApps([...apps, app]);
  await applyApps([...apps, app]);
  openApp(app.id);
});

// ---------- start ----------

chrome.storage.local.onChanged.addListener(({ apps: change }) => {
  if (change && JSON.stringify(change.newValue) !== JSON.stringify(apps)) applyApps(change.newValue ?? []);
});

function follow(id) {
  if (id === "add") {
    if (!$("addDialog").open) showAddDialog();
    chrome.storage.session.set({ [stateKey]: activeId ?? "none" });
  } else if (id && id !== activeId) {
    openApp(id);
  }
}
chrome.storage.session.onChanged.addListener((changes) => follow(changes[stateKey]?.newValue));

apps = await loadApps();
await syncRules(apps); // must finish before the first app loads
await painted; // loading a site keeps the browser busy
const { [stateKey]: asked } = await chrome.storage.session.get(stateKey);
const { active: last } = await chrome.storage.local.get("active");
if (appById(asked)) await openApp(asked);
else if (asked === "add") follow("add");
else if (appById(last)) await openApp(last);
else chrome.storage.session.set({ [stateKey]: "none" });
render();
