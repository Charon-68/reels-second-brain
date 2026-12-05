// Reels -> Second Brain: content script (runs on instagram.com only).
// It reads the saved Reel's or post's short code from the page (and, for photo and carousel
// posts, the image links, alt text and caption already on the page) and asks the background
// script to send them to http://127.0.0.1. It makes no requests to Instagram. The only actions it
// takes on the page: un-saving a post you removed from your Brain Map (see unsave()), and stepping
// through a carousel in a background tab so every slide is read (see collect()).
(() => {
  const TAG = "[reels-brain]";
  const CODE_RE = /\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]{5,})/;
  const SAVE_LABELS = new Set(["Save"]); // English UI. "Remove" = already saved, ignored.
  const recent = new Map();

  // Instagram path segments that look like codes but are pages (e.g. /reels/audio/123/).
  const NOT_CODES = new Set(["audio", "explore", "liked_by", "comments", "tagged", "saved"]);
  const codeFrom = (href) => {
    const m = CODE_RE.exec(href || "");
    return m && !NOT_CODES.has(m[1]) ? m[1] : null;
  };

  // Glass pill that slides up from the bottom; violet dot = sent, pink dot = problem.
  function toast(msg, ok = true) {
    document.getElementById("reels-brain-toast")?.remove();
    const el = document.createElement("div");
    el.id = "reels-brain-toast";
    const dot = document.createElement("span");
    dot.style.cssText =
      "width:8px;height:8px;border-radius:50%;flex:none;" +
      (ok ? "background:#8b7cf6;box-shadow:0 0 10px #8b7cf6" : "background:#ec4899;box-shadow:0 0 10px #ec4899");
    const text = document.createElement("span");
    text.textContent = msg;
    el.append(dot, text);
    el.style.cssText =
      "position:fixed;z-index:2147483647;left:50%;bottom:28px;display:flex;align-items:center;gap:10px;" +
      "padding:11px 18px;border-radius:999px;font:600 13px -apple-system,system-ui,sans-serif;" +
      "letter-spacing:.01em;color:#eef0f6;background:rgba(16,18,24,.82);" +
      "backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);" +
      "border:1px solid " + (ok ? "rgba(139,124,246,.45)" : "rgba(236,72,153,.45)") + ";" +
      "box-shadow:0 10px 30px rgba(0,0,0,.45);opacity:0;" +
      "transform:translate(-50%,12px);transition:opacity .22s ease,transform .22s ease;";
    document.body.appendChild(el);
    requestAnimationFrame(() => { el.style.opacity = "1"; el.style.transform = "translate(-50%,0)"; });
    setTimeout(() => {
      el.style.opacity = "0"; el.style.transform = "translate(-50%,12px)";
      setTimeout(() => el.remove(), 250);
    }, 2600);
  }

  // Find the Reel the control belongs to. Climb from the clicked element; the first
  // ancestor that contains exactly ONE distinct permalink wins. If a container holds
  // several different permalinks we stop (ambiguous) and fall back to the page URL.
  function resolve(fromEl) {
    let el = fromEl, box = null;
    for (let i = 0; el && i < 15; i++, el = el.parentElement) {
      if (!el.querySelectorAll) continue;
      const codes = new Set();
      el.querySelectorAll('a[href*="/reel/"], a[href*="/reels/"], a[href*="/p/"]').forEach((a) => {
        const c = codeFrom(a.getAttribute("href"));
        if (c) codes.add(c);
      });
      if (codes.size === 1) {
        // widen to the whole post card (article / dialog) as long as it is still the same post
        box = el;
        for (let up = el.parentElement, j = 0; up && j < 8; up = up.parentElement, j++) {
          const other = [...up.querySelectorAll('a[href*="/reel/"], a[href*="/reels/"], a[href*="/p/"]')]
            .some((a) => { const c = codeFrom(a.getAttribute("href")); return c && !codes.has(c); });
          if (other) break;
          box = up;
          if (up.matches('article, [role="dialog"], main')) break;
        }
        return { code: [...codes][0], box };
      }
      if (codes.size > 1) break;
    }
    const code = codeFrom(location.pathname);
    return { code, box: code ? fromEl && fromEl.closest && (fromEl.closest('article, [role="dialog"], main')) : null };
  }
  const resolveCode = (el) => resolve(el).code;

  // ------------------------------------------------------------- post media
  // Photo and carousel posts have no video to download, so the Mac needs the image links.
  // Two sources, best first: the post's own data inside its permalink page (every slide,
  // full size, alt text, caption), then the <img> elements on screen (only loaded slides).
  const CDN = /^https:\/\/[^/]*(cdninstagram\.com|fbcdn\.net)\//;
  const biggest = (list) => (list || []).filter((c) => c && c.url)
    .sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0))[0] || null;

  function findMediaObj(o, code, depth = 0) {
    if (!o || typeof o !== "object" || depth > 60) return null;
    if (o.code === code && (o.image_versions2 || o.carousel_media || o.video_versions)) return o;
    for (const v of Array.isArray(o) ? o : Object.values(o)) {
      const r = findMediaObj(v, code, depth + 1);
      if (r) return r;
    }
    return null;
  }

  function fromApi(m) {
    const slides = (m.carousel_media && m.carousel_media.length) ? m.carousel_media : [m];
    const items = slides.map((sl) => {
      const img = biggest(sl.image_versions2 && sl.image_versions2.candidates);
      const vid = biggest(sl.video_versions);
      const alt = sl.accessibility_caption || "";
      return vid ? { type: "video", url: vid.url, poster: img && img.url, alt } : { type: "image", url: img && img.url, alt };
    }).filter((x) => x.url || x.poster);
    const hasVideo = items.some((x) => x.type === "video");
    return {
      kind: (slides.length > 1 || !hasVideo) ? "post" : "reel", source: "json", complete: items.length === slides.length,
      caption: (m.caption && m.caption.text) || "", creator: (m.user && m.user.username) || (m.owner && m.owner.username) || "",
      taken_at: m.taken_at || null, items,
    };
  }

  function jsonMedia(code) {
    for (const s of document.querySelectorAll('script[type="application/json"]')) {
      const t = s.textContent || "";
      if (!t.includes(code) || !(t.includes("image_versions2") || t.includes("carousel_media"))) continue;
      try {
        const hit = findMediaObj(JSON.parse(t), code);
        if (hit) return fromApi(hit);
      } catch (e) { /* not JSON we understand */ }
    }
    return null;
  }

  function bestSrc(img) {
    let best = { url: img.currentSrc || img.src, w: img.naturalWidth || 0 };
    (img.getAttribute("srcset") || "").split(",").forEach((part) => {
      const [u, w] = part.trim().split(/\s+/);
      const n = parseInt(w, 10) || 0;
      if (u && n > best.w) best = { url: u, w: n };
    });
    return best;
  }

  // Images in the post card. Skips avatars and tiny icons; keeps page order.
  function domImages(box, into) {
    box.querySelectorAll("img").forEach((img) => {
      const alt = img.getAttribute("alt") || "";
      if (/profile picture/i.test(alt)) return;
      const b = bestSrc(img);
      if (!b.url || !CDN.test(b.url)) return;
      const r = img.getBoundingClientRect();
      const postPhoto = /^photo (by|shared by)/i.test(alt); // Instagram's alt text on post images
      if (!postPhoto && Math.max(r.width, r.height, b.w, img.naturalWidth || 0) < 200) return;
      const key = b.url.split("?")[0];
      if (!into.has(key)) into.set(key, { type: "image", url: b.url, alt, w: b.w });
    });
  }

  const nextButton = (box) => box.querySelector('button[aria-label="Next"], [role="button"][aria-label="Next"]');
  const isCarousel = (box) => !!(nextButton(box) || box.querySelector('button[aria-label="Go back"]'));

  function domMedia(box) {
    const found = new Map();
    domImages(box, found);
    const hasVideo = !!box.querySelector("video");
    const carousel = isCarousel(box);
    const h1 = box.querySelector("h1");
    return {
      // never "complete": the feed shows no full caption or author, so the Mac still asks for a
      // background-tab read of the post; these images are the fallback if that read fails
      kind: (carousel || !hasVideo) ? "post" : "reel", source: "dom", complete: false,
      caption: h1 ? h1.textContent.trim() : "", creator: "", taken_at: null, items: [...found.values()],
    };
  }

  // What to send at save time. Reels (a single video) need nothing: the Mac downloads them.
  function mediaAtSave(code, box) {
    const own = codeFrom(location.pathname) === code ? jsonMedia(code) : null;
    if (own) return own;
    return box ? domMedia(box) : null;
  }

  // For the hotkey: the <video> whose centre is nearest the viewport centre.
  function visibleVideo() {
    let best = null, bestD = Infinity;
    const cy = innerHeight / 2;
    document.querySelectorAll("video").forEach((v) => {
      const r = v.getBoundingClientRect();
      if (r.height < 50 || r.bottom < 0 || r.top > innerHeight) return;
      const d = Math.abs((r.top + r.bottom) / 2 - cy);
      if (d < bestD) { bestD = d; best = v; }
    });
    return best;
  }

  function send(code, via, box) {
    if (!code) {
      console.debug(TAG, "no Reel code found", via);
      toast("Second Brain: couldn't find this Reel's link", false);
      return;
    }
    const last = recent.get(code);
    if (last && Date.now() - last < 10000) return;
    recent.set(code, Date.now());
    let media = null;
    try { media = mediaAtSave(code, box); } catch (e) { console.debug(TAG, "media read failed", e); }
    const kind = media ? media.kind : null;
    if (kind !== "post") media = null; // a Reel: the Mac downloads it, nothing else to send
    console.info(TAG, "sending", code, "via", via, kind || "", media ? media.items.length + " slides" : "");
    chrome.runtime.sendMessage({ type: "ingest", code, kind, media }, (res) => {
      if (chrome.runtime.lastError || !res) {
        toast("Second Brain: extension error", false);
      } else if (res.ok && res.status === "duplicate") {
        toast("Already in Second Brain");
      } else if (res.ok && res.status === "queued") {
        toast("Sent to Second Brain");
      } else if (res.ok && res.status === "retry-later") {
        toast("Pipeline offline - will retry", false);
      } else {
        toast("Second Brain: " + (res.error || "failed"), false);
      }
    });
  }

  document.addEventListener("click", (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    // 1) Bookmark icon: an <svg aria-label="Save"> (or a wrapper carrying the label).
    const labelled = t.closest("[aria-label]");
    if (labelled && SAVE_LABELS.has(labelled.getAttribute("aria-label"))) {
      // Resolve BEFORE Instagram re-renders the button.
      const r = resolve(labelled);
      return send(r.code, "save-click", r.box);
    }
    // 2) "Save" as a text item in the "..." menu (Reels feed). The menu is rendered in a
    //    dialog outside the Reel, so the code comes from the page URL.
    const item = t.closest('button, [role="button"], [role="menuitem"]');
    if (item && SAVE_LABELS.has((item.textContent || "").trim())) {
      const code = codeFrom(location.pathname);
      if (code) send(code, "save-menu", document.querySelector("main")); // other "Save" buttons: ignore
    }
  }, true);

  // 3) Any other way of saving, e.g. hovering the bookmark and picking a collection
  //    (no click on the bookmark itself). Watch each bookmark button: when its icon
  //    goes from "Save" to "Remove", that Reel was just saved. Keyed by the button
  //    element, so Reels that were already saved when they scroll in never fire.
  //    Instagram also draws a fresh icon as "Save" and flips it to "Remove" once it
  //    learns the Reel is already saved (page load, scrolling). Those flips happen
  //    without a click, so a flip only counts within a few seconds of a real click
  //    (picking a collection is a click).
  const BOOKMARK = 'svg[aria-label="Save"], svg[aria-label="Remove"]';
  const CLICK_WINDOW_MS = 5000;
  let lastClickAt = 0;
  document.addEventListener("click", (e) => { if (e.isTrusted) lastClickAt = Date.now(); }, true);
  const lastLabel = new WeakMap(); // bookmark button -> "Save" | "Remove"
  function noteBookmark(svg) {
    const key = svg.closest('[role="button"], button') || svg.parentElement;
    if (!key) return;
    const label = svg.getAttribute("aria-label");
    const prev = lastLabel.get(key);
    lastLabel.set(key, label);
    if (prev === "Save" && label === "Remove" && Date.now() - lastClickAt < CLICK_WINDOW_MS) {
      const r = resolve(svg);
      if (r.code) send(r.code, "save-state", r.box); // a direct bookmark click already sent it: deduped
    }
  }
  let seen = new Set(), scheduled = false;
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === "attributes") {
        if (m.target.matches && m.target.matches(BOOKMARK)) seen.add(m.target);
        continue;
      }
      m.addedNodes.forEach((n) => {
        if (n.nodeType !== 1) return;
        if (n.matches(BOOKMARK)) seen.add(n);
        n.querySelectorAll(BOOKMARK).forEach((s) => seen.add(s));
      });
    }
    if (seen.size && !scheduled) {
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        const batch = seen; seen = new Set();
        batch.forEach((el) => el.isConnected && noteBookmark(el));
      }, 250);
    }
  }).observe(document.documentElement, {
    subtree: true, childList: true, attributes: true, attributeFilter: ["aria-label"],
  });
  document.querySelectorAll(BOOKMARK).forEach(noteBookmark); // icons already on the page

  // Unsave job from the background worker (a node was removed from the Brain Map). Runs only
  // in the background tab the worker opened on /reel/<code>/. Taps that Reel's bookmark once,
  // then confirms the icon flipped back to "Save". Never touches any other post.
  function bookmarkFor(code) {
    const all = [...document.querySelectorAll(BOOKMARK)];
    const mine = all.filter((svg) => resolveCode(svg) === code);
    if (mine.length) return mine[0];
    // a /reel/<code>/ page with a single bookmark: that one is the Reel's
    return all.length === 1 && codeFrom(location.pathname) === code ? all[0] : null;
  }
  async function unsave(code) {
    if (/\/accounts\/login/.test(location.pathname)) return { ok: false, error: "signed out" };
    if (codeFrom(location.pathname) !== code) return { ok: false, error: "wrong page" };
    const until = Date.now() + 15000;
    let svg = null;
    while (Date.now() < until && !(svg = bookmarkFor(code))) await new Promise((r) => setTimeout(r, 400));
    if (!svg) return { ok: false, error: "bookmark not found" };
    if (svg.getAttribute("aria-label") === "Save") return { ok: true, already: true };
    const btn = svg.closest('[role="button"], button') || svg;
    btn.click();
    const flipBy = Date.now() + 6000;
    while (Date.now() < flipBy) {
      await new Promise((r) => setTimeout(r, 300));
      const now = bookmarkFor(code);
      if (now && now.getAttribute("aria-label") === "Save") return { ok: true };
    }
    return { ok: false, error: "icon did not change" };
  }

  // Collect job from the background worker: a photo/carousel post was saved but the save-time
  // read was incomplete. Runs only in the background tab opened on /p/<code>/. Reads the post's
  // in-page data; if that is missing, steps through the carousel with its Next button (as a
  // person would) and reads each slide's image. Never likes, follows, comments or saves.
  async function collect(code) {
    if (/\/accounts\/login/.test(location.pathname)) return { ok: false, error: "signed out" };
    if (codeFrom(location.pathname) !== code) return { ok: false, error: "wrong page" };
    const until = Date.now() + 15000;
    let box = null;
    while (Date.now() < until) {
      const j = jsonMedia(code);
      if (j && j.items.length) return { ok: true, media: j };
      box = document.querySelector('main article, main [role="presentation"], main');
      if (box && box.querySelector("img[srcset], img[src*='cdninstagram'], img[src*='fbcdn']")) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!box) return { ok: false, error: "post not found on page" };
    const found = new Map();
    domImages(box, found);
    for (let i = 0; i < 20; i++) {
      const next = nextButton(box);
      if (!next) break;
      next.click();
      await new Promise((r) => setTimeout(r, 700 + Math.random() * 400));
      domImages(box, found);
    }
    const j = jsonMedia(code); // stepping can load the data too
    if (j && j.items.length) return { ok: true, media: j };
    const items = [...found.values()];
    if (!items.length) return { ok: false, error: "no images found" };
    const h1 = box.querySelector("h1");
    const author = document.querySelector('header a[href^="/"][role="link"]');
    return { ok: true, media: {
      kind: "post", source: "dom", complete: true, items,
      caption: h1 ? h1.textContent.trim() : "",
      creator: author ? (author.getAttribute("href") || "").split("/").filter(Boolean)[0] || "" : "",
      taken_at: (() => { const t = box.querySelector("time[datetime]"); return t ? Math.floor(Date.parse(t.getAttribute("datetime")) / 1000) : null; })(),
    } };
  }

  // For the hotkey on a photo post (no video on screen): the post card nearest the centre.
  function visiblePost() {
    let best = null, bestD = Infinity;
    const cy = innerHeight / 2;
    document.querySelectorAll("article").forEach((a) => {
      const r = a.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight) return;
      const d = Math.abs((r.top + r.bottom) / 2 - cy);
      if (d < bestD) { bestD = d; best = a; }
    });
    return best;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "hotkey") {
      const v = visibleVideo();
      const own = codeFrom(location.pathname);
      if (own && /\/p\//.test(location.pathname)) send(own, "hotkey", document.querySelector("main"));
      else if (v) { const r = resolve(v); send(r.code || own, "hotkey", r.box); }
      else { const a = visiblePost(); const r = a ? resolve(a.querySelector("img") || a) : { code: own, box: null }; send(r.code || own, "hotkey", r.box); }
    }
    if (msg && msg.type === "collect" && msg.code) {
      collect(msg.code).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
      return true;
    }
    if (msg && msg.type === "unsave" && msg.code) {
      unsave(msg.code).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
      return true;
    }
  });

  console.info(TAG, "content script ready");
})();
