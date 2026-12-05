// Brain Map pane for Obsidian. Shows the local Brain Map web app (served by the Second Brain
// pipeline on http://127.0.0.1:8765) in a workspace pane, and opens notes it asks for.
// No network access beyond 127.0.0.1; no build step.
//
// Health checks use Obsidian's requestUrl, not fetch: the pane's page lives at app://obsidian.md,
// and a cross-origin fetch to the server is blocked by CORS even when the server is up (that was
// the old "server isn't running" false alarm on every launch). At login Obsidian can also start a
// few seconds before launchd has the server listening, so the pane waits and retries quietly, and
// only asks for help (with a Start button) if the server stays down.
const { Plugin, ItemView, Platform, requestUrl } = require("obsidian");

const VIEW = "brain-map-view";
const ORIGIN = "http://127.0.0.1:8765";
const LABEL = "com.reelsbrain.server";
// quiet retries before showing the "not running" card: about 25 s in all
const BACKOFF_MS = [400, 800, 1500, 2500, 4000, 6000, 10000];

async function healthy() {
  try {
    const r = await requestUrl({ url: `${ORIGIN}/health`, method: "GET", throw: false });
    return r.status === 200 && !!(r.json && r.json.ok);
  } catch (_) {
    return false;
  }
}

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

/** Ask launchd to (re)start the server. macOS desktop only; resolves to an error message or null. */
function startServer() {
  return new Promise((resolve) => {
    if (!Platform.isMacOS || !Platform.isDesktopApp) return resolve("Starting the server from Obsidian works on macOS only.");
    let cp;
    try { cp = require("child_process"); } catch (_) { return resolve("Obsidian can't run commands here."); }
    const uid = typeof process.getuid === "function" ? process.getuid() : null;
    if (uid === null) return resolve("Couldn't read your user id.");
    const plist = `${require("os").homedir()}/Library/LaunchAgents/${LABEL}.plist`;
    // kickstart restarts a loaded agent; if it was booted out, bootstrap loads it again
    cp.execFile("/bin/launchctl", ["kickstart", "-k", `gui/${uid}/${LABEL}`], (err) => {
      if (!err) return resolve(null);
      cp.execFile("/bin/launchctl", ["bootstrap", `gui/${uid}`, plist], (err2) =>
        resolve(err2 ? `launchd couldn't start it (${String(err2.message || err2).split("\n")[0]}). Is it installed? Run install_mac.sh.` : null));
    });
  });
}

class BrainMapView extends ItemView {
  getViewType() { return VIEW; }
  getDisplayText() { return "Brain Map"; }
  getIcon() { return "orbit"; }

  async onOpen() {
    const root = this.containerEl.children[1];
    root.empty();
    root.addClass("brain-map-root");
    this.overlay = root.createDiv({ cls: "brain-map-overlay" });
    this.frame = null;
    this.alive = true;
    this.connect();
  }

  /** Wait for the server, then show the app. Safe to call again (Retry / Start). */
  async connect() {
    const token = (this.attempt = (this.attempt || 0) + 1);
    this.showStatus("connecting");
    for (let i = 0; i <= BACKOFF_MS.length; i++) {
      if (!this.alive || token !== this.attempt) return;
      if (await healthy()) return this.showApp();
      if (i < BACKOFF_MS.length) await sleep(BACKOFF_MS[i]);
    }
    if (this.alive && token === this.attempt) this.showStatus("down");
  }

  showApp() {
    this.overlay.empty();
    this.overlay.removeClass("is-visible");
    const root = this.containerEl.children[1];
    if (!this.frame) {
      this.frame = root.createEl("iframe", {
        attr: { src: `${ORIGIN}/?embed=obsidian#map`, allow: "autoplay; fullscreen", title: "Brain Map" },
      });
      this.frame.addClass("brain-map-frame");
    } else {
      this.frame.src = this.frame.src; // the server came back: reload the app
    }
  }

  showStatus(kind, error) {
    const o = this.overlay;
    o.empty();
    o.addClass("is-visible");
    const card = o.createDiv({ cls: "brain-map-card" });
    if (kind === "connecting") {
      card.createDiv({ cls: "brain-map-spinner" });
      card.createDiv({ cls: "brain-map-title", text: "Connecting to Brain Map…" });
      return;
    }
    card.createDiv({ cls: "brain-map-title", text: "The Brain Map server isn't running" });
    card.createDiv({ cls: "brain-map-text", text: error || "It runs in the background on this Mac (launchd). Start it here, or from Terminal:" });
    card.createEl("code", { cls: "brain-map-code", text: `launchctl kickstart -k gui/$(id -u)/${LABEL}` });
    const row = card.createDiv({ cls: "brain-map-actions" });
    const start = row.createEl("button", { cls: "mod-cta", text: "Start server" });
    start.onclick = async () => {
      start.disabled = true;
      start.setText("Starting…");
      const err = await startServer();
      if (err) return this.showStatus("down", err);
      this.connect();
    };
    const retry = row.createEl("button", { text: "Retry" });
    retry.onclick = () => this.connect();
  }

  async onClose() {
    this.alive = false;
    this.frame?.remove();
  }
}

module.exports = class BrainMapPlugin extends Plugin {
  async onload() {
    this.registerView(VIEW, (leaf) => new BrainMapView(leaf));
    this.addRibbonIcon("orbit", "Open Brain Map", () => this.open());
    this.addCommand({ id: "open", name: "Open Brain Map", callback: () => this.open() });
    this.addCommand({
      id: "restart-server", name: "Restart the Brain Map server",
      callback: async () => {
        await startServer();
        this.app.workspace.getLeavesOfType(VIEW).forEach((l) => l.view.connect && l.view.connect());
      },
    });

    // The map asks to show a note: {type: "brain-map:open", path: "Second Brain/Tools/X.md"}.
    this.registerDomEvent(window, "message", (e) => {
      if (e.origin !== ORIGIN || !e.data || e.data.type !== "brain-map:open") return;
      const path = String(e.data.path || "").replace(/\.md$/, "");
      if (!path || path.includes("..")) return;
      this.app.workspace.openLinkText(path, "", "split");
    });
  }

  async open() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW)[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  onunload() {}
};
