// The icon strip. The same code draws it on web pages (page.js) and inside the
// panel (panel.js). It reads the app list from storage and redraws on changes.
globalThis.SidebarStrip = class {
  static css = `
    .strip {
      color-scheme: light dark;
      --bg: light-dark(#f7f7f7, #2b2b2b); --surface: light-dark(#fff, #1f1f1f);
      --text: light-dark(#1b1b1b, #f3f3f3); --line: light-dark(#dedede, #414141);
      --hover: light-dark(#e6e6e6, #3b3b3b); --accent: light-dark(#0b6a72, #5fc9d3);
      --on-accent: light-dark(#fff, #10292c);
      box-sizing: border-box; width: 48px; height: 100%; flex: none; padding: 4px 0;
      display: flex; flex-direction: column; align-items: center;
      overflow-y: auto; scrollbar-width: none; user-select: none;
      background: var(--bg); color: var(--text); border-left: 1px solid var(--line);
      font: 13px/1.4 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
    }
    .strip[hidden] { display: none; }
    .strip button { font: inherit; color: inherit; border: 0; background: none; border-radius: 6px; cursor: pointer; }
    .strip button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    .strip > button, .apps button { width: 40px; height: 40px; flex: none; padding: 0; display: grid; place-items: center; position: relative; }
    .strip > button:hover, .apps button:hover, .apps button[aria-expanded="true"] { background: var(--hover); }
    .apps button[aria-expanded="true"]::before { content: ""; position: absolute; right: -2px; top: 11px; width: 3px; height: 18px; border-radius: 2px; background: var(--accent); }
    .strip img { width: 20px; height: 20px; object-fit: contain; pointer-events: none; }
    .strip svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
    .letter { width: 20px; height: 20px; border-radius: 5px; display: grid; place-items: center; background: var(--accent); color: var(--on-accent); font-size: 12px; font-weight: 600; }
    .dragging { opacity: .4; }
    .before { box-shadow: 0 -2px 0 var(--accent); }
    .after { box-shadow: 0 2px 0 var(--accent); }
    .menu { position: fixed; inset: auto; margin: 0; padding: 4px; min-width: 180px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--text); box-shadow: 0 6px 20px rgb(0 0 0 / .2); }
    .menu button { display: block; width: 100%; text-align: left; padding: 7px 10px; }
    .menu button:hover:not(:disabled), .menu button:focus-visible { background: var(--hover); }
    .menu button:disabled { opacity: .4; cursor: default; }
  `;

  apps = [];
  icons = {};
  /** The app showing in this window's panel, or undefined while it is closed. */
  active = undefined;
  /** Whether the panel's own icons are on screen, so a page can hide its copy. */
  shown = false;
  #dragged = null;

  /**
   * root: document or shadow root. onState runs whenever the panel opens, closes or switches.
   * cache: localStorage, to draw the icons at once instead of waiting for the extension's storage.
   */
  constructor(root, container, { onState = () => {}, cache } = {}) {
    this.onState = onState;
    this.cache = cache;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(SidebarStrip.css);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];

    this.nav = document.createElement("nav");
    this.nav.className = "strip";
    this.nav.setAttribute("aria-label", "Sidebar apps");
    this.list = document.createElement("div");
    this.list.className = "apps";
    const add = document.createElement("button");
    add.title = "Add a site";
    add.setAttribute("aria-label", "Add a site");
    add.innerHTML = '<svg viewBox="0 0 20 20"><path d="M10 4v12M4 10h12"/></svg>';
    add.onclick = () => this.#send({ type: "open", id: "add" });
    this.menu = document.createElement("div");
    this.menu.className = "menu";
    this.menu.popover = "auto";
    this.menu.setAttribute("role", "menu");
    this.nav.append(this.list, add, this.menu);
    container.append(this.nav);
    this.#listen();
    Object.assign(this, JSON.parse(cache?.getItem("strip") ?? "{}"));
    this.#draw();
  }

  /** windowId may be a promise: the icons are drawn without waiting for it. */
  async start(windowId) {
    chrome.storage.local.onChanged.addListener((changes) => {
      if (changes.apps) this.apps = changes.apps.newValue ?? [];
      if (changes.icons) this.icons = changes.icons.newValue ?? {};
      if (changes.apps || changes.icons) this.#draw();
    });
    const { apps = [], icons = {} } = await chrome.storage.local.get(["apps", "icons"]);
    Object.assign(this, { apps, icons });
    this.#draw();
    this.windowId = await windowId;
    chrome.storage.session.onChanged.addListener((changes) => {
      if (changes[`panel-${this.windowId}`] || changes[`shown-${this.windowId}`]) this.refresh();
    });
    await this.refresh();
  }

  async refresh() {
    const panel = `panel-${this.windowId}`, shown = `shown-${this.windowId}`;
    ({ [panel]: this.active, [shown]: this.shown = false } = await chrome.storage.session.get([panel, shown]));
    this.#mark();
    this.onState(this);
  }

  #send(message) {
    chrome.runtime.sendMessage({ ...message, windowId: this.windowId });
  }

  #draw() {
    this.cache?.setItem("strip", JSON.stringify({ apps: this.apps, icons: this.icons }));
    this.list.replaceChildren(...this.apps.map((app) => {
      const button = document.createElement("button");
      button.dataset.id = app.id;
      button.title = app.name;
      button.setAttribute("aria-label", app.name);
      button.draggable = true;
      if (this.icons[app.id]) {
        const img = document.createElement("img");
        img.alt = "";
        img.src = this.icons[app.id];
        button.append(img);
      } else {
        const letter = document.createElement("span");
        letter.className = "letter";
        letter.textContent = app.name.trim()[0]?.toUpperCase() ?? "?";
        button.append(letter);
      }
      return button;
    }));
    this.#mark();
  }

  #mark() {
    for (const button of this.list.children) {
      button.setAttribute("aria-expanded", String(button.dataset.id === this.active));
    }
  }

  #save(apps) { return chrome.storage.local.set({ apps }); }

  #move(id, index) {
    const rest = this.apps.filter((app) => app.id !== id);
    rest.splice(index, 0, this.apps.find((app) => app.id === id));
    return this.#save(rest);
  }

  #listen() {
    const buttonAt = (event) => event.target.closest?.(".apps button");
    const isAfter = (button, event) => {
      const box = button.getBoundingClientRect();
      return event.clientY > box.top + box.height / 2;
    };
    const clearMarks = () => {
      for (const el of this.list.children) el.classList.remove("before", "after", "dragging");
    };

    this.list.addEventListener("click", (event) => {
      const id = buttonAt(event)?.dataset.id;
      // The second click on the same icon folds the site away again.
      if (id) this.#send(id === this.active ? { type: "close" } : { type: "open", id });
    });

    this.list.addEventListener("contextmenu", (event) => {
      const button = buttonAt(event);
      if (!button) return;
      event.preventDefault();
      this.#showMenu(this.apps.find((app) => app.id === button.dataset.id), button);
    });

    this.list.addEventListener("dragstart", (event) => {
      this.#dragged = buttonAt(event)?.dataset.id ?? null;
      buttonAt(event)?.classList.add("dragging");
      event.dataTransfer.effectAllowed = "move";
    });
    this.list.addEventListener("dragover", (event) => {
      const button = buttonAt(event);
      if (!this.#dragged || !button) return;
      event.preventDefault();
      for (const el of this.list.children) el.classList.remove("before", "after");
      button.classList.add(isAfter(button, event) ? "after" : "before");
    });
    this.list.addEventListener("drop", (event) => {
      const button = buttonAt(event);
      const id = this.#dragged;
      this.#dragged = null; // redrawing removes the button, so dragend may never arrive
      clearMarks();
      if (!id || !button || button.dataset.id === id) return;
      event.preventDefault();
      const others = this.apps.filter((app) => app.id !== id);
      const index = others.findIndex((app) => app.id === button.dataset.id);
      this.#move(id, index + (isAfter(button, event) ? 1 : 0));
    });
    this.list.addEventListener("dragend", () => {
      this.#dragged = null;
      clearMarks();
    });

    this.menu.addEventListener("keydown", (event) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const items = [...this.menu.querySelectorAll("button:not(:disabled)")];
      items.at((items.indexOf(event.target) + step) % items.length).focus();
    });
    // Clicks inside an embedded site never reach this document.
    addEventListener("blur", () => this.menu.matches(":popover-open") && this.menu.hidePopover());
  }

  #showMenu(app, anchor) {
    const index = this.apps.indexOf(app);
    const items = [
      ["Open in new tab", () => this.#send({ type: "tab", id: app.id })],
      [app.mobile ? "Switch to desktop view" : "Switch to mobile view",
        () => this.#save(this.apps.map((other) => (other === app ? { ...app, mobile: !app.mobile } : other)))],
      ["Move up", () => this.#move(app.id, index - 1), index === 0],
      ["Move down", () => this.#move(app.id, index + 1), index === this.apps.length - 1],
      ["Remove from sidebar", () => this.#save(this.apps.filter((other) => other !== app))],
    ];
    this.menu.replaceChildren(...items.map(([label, action, disabled = false]) => {
      const item = document.createElement("button");
      item.setAttribute("role", "menuitem");
      item.textContent = label;
      item.disabled = disabled;
      item.onclick = () => {
        this.menu.hidePopover();
        action();
      };
      return item;
    }));
    this.menu.showPopover();
    const box = anchor.getBoundingClientRect();
    const zoom = this.nav.currentCSSZoom ?? 1; // page.js scales the strip
    const top = Math.min(box.top / zoom, innerHeight / zoom - this.menu.offsetHeight - 4);
    this.menu.style.left = `${box.left / zoom - this.menu.offsetWidth - 4}px`;
    this.menu.style.top = `${Math.max(4, top)}px`;
    this.menu.querySelector("button").focus();
  }
};
