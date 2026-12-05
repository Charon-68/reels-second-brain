#!/usr/bin/env python3
"""brain.py - local capture server + worker for the Reels -> Second Brain pipeline.

  brain.py serve                  run the listener (127.0.0.1) and the worker
  brain.py add URL [URL ...]      queue Reel URLs by hand
  brain.py add-file urls.txt      queue every Instagram URL found in a text file
  brain.py import-export FILE     queue Reels from Instagram's official export JSON
  brain.py retry CODE             re-queue a failed Reel
  brain.py status                 queue counts
  brain.py local-test VIDEO       run the extraction on a local video (no Instagram)
  brain.py digest                 rebuild Digest.md (Key points of every processed Reel)
"""
from __future__ import annotations

import argparse
import hmac
import json
import os
import random
import re
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import extract  # noqa: E402
import vaultops  # noqa: E402

BASE = Path(os.environ.get("REELS_BRAIN_HOME", Path.home() / ".reels-brain"))
STATE = BASE / "state"
LOG = BASE / "brain.log"
LOCK = threading.Lock()
DEFAULTS = {
    "port": 8765,
    "vault": "",
    "token": "",
    "mlx_model": "mlx-community/whisper-small-mlx",
    "faster_model": "small",
    "scene_threshold": 0.3,
    "frame_interval_s": 3.0,
    "frame_width": 1080,
    "dedupe_hamming": 4,
    "max_frames": 40,
    "keep_video": False,  # the full video is deleted after extraction
    "keep_preview": False,  # no clip is kept in the vault: the Brain Map streams from Instagram's CDN
    "preview_width": 720,   # the temporary clip the AI pass watches (~1-4 MB, deleted once the pass is done)
    "cache_dir": str(BASE / "cache"),
    "cache_days": 14,       # clips for passes that never finished are dropped after this...
    "cache_max_mb": 2048,   # ...or when the cache grows past this, oldest first
    "video_dir": "~/Reels-Archive/videos",
    "min_gap_seconds": 30,
    "max_attempts": 3,
    "cookies_from_browser": None,
    "work_dir": str(BASE / "tmp"),
    # AI pass (processor.py). Keys, order and on/off are set in the Brain Map's Settings;
    # the provider list and how each picks a model live in llm.REGISTRY.
    "auto_process": True,
    "providers_order": None,                       # None = llm.DEFAULT_ORDER
    "providers_off": [],
    "gemini_model": "gemini-3.8-flash",            # watches the video, writes the notes
    "groq_model": "qwen/qwen3.8-27b",              # vision (3 images max)
    "groq_text_model": "openai/gpt-oss-120b",      # text, and web search for verification
    "models": {},                                  # optional overrides: {"nvidia": {"vision": "...", "text": "..."}}
    "enrich_online": True,                          # GitHub stars + Hacker News buzz for scores
}


def load_cfg() -> dict:
    cfg = dict(DEFAULTS)
    p = BASE / "config.json"
    if p.exists():
        cfg.update(json.loads(p.read_text()))
    if not cfg["vault"]:
        sys.exit(f"Set 'vault' in {p}")
    return cfg


def log(msg: str):
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}"
    print(line, flush=True)
    try:
        BASE.mkdir(parents=True, exist_ok=True)
        with LOG.open("a") as f:
            f.write(line + "\n")
    except OSError:
        pass


# ------------------------------------------------------------------- state
def _sp(code):
    return STATE / f"{code}.json"


def get_state(code):
    try:
        return json.loads(_sp(code).read_text())
    except (OSError, ValueError):
        return None


def set_state(code, **kw):
    STATE.mkdir(parents=True, exist_ok=True)
    st = get_state(code) or {}
    st.update(kw)
    tmp = _sp(code).with_suffix(".tmp")
    tmp.write_text(json.dumps(st))
    tmp.replace(_sp(code))
    return st


def all_states():
    out = []
    for p in STATE.glob("*.json") if STATE.exists() else []:
        try:
            st = json.loads(p.read_text())
            st["code"] = p.stem
            out.append(st)
        except (OSError, ValueError):
            pass
    return out


def clean_media(media):
    """Keep only what process_post needs from what the extension sent; media URLs must be on the CDN."""
    if not isinstance(media, dict):
        return None
    items = []
    for it in (media.get("items") or [])[:20]:
        if not isinstance(it, dict):
            continue
        typ = "video" if it.get("type") == "video" else "image"
        url = it.get("url") if extract.cdn_ok(it.get("url")) else None
        poster = it.get("poster") if extract.cdn_ok(it.get("poster")) else None
        if url or poster:
            items.append({"type": typ, "url": url, "poster": poster, "alt": str(it.get("alt") or "")[:600]})
    if not items:
        return None
    return {"items": items, "caption": str(media.get("caption") or "")[:5000] or None,
            "creator": str(media.get("creator") or "")[:80] or None, "taken_at": media.get("taken_at"),
            "source": str(media.get("source") or "")[:10], "complete": bool(media.get("complete"))}


NO_VIDEO = "there is no video in this post"
# yt-dlp runs logged out; these mean the signed-in page may still have the media
PAGE_READ = (NO_VIDEO, "empty media response", "login required", "requested content is not available")


def enqueue(cfg, url, source="manual", kind=None, media=None):
    code = extract.shortcode(url)
    if not code:
        return {"status": "rejected", "error": "not an Instagram Reel/post URL"}
    media = clean_media(media)
    post = kind == "post" or bool(media)
    with LOCK:
        st = get_state(code)
        if st and st.get("status") == "awaiting_media" and media and media["complete"]:
            set_state(code, status="queued", media=media, not_before=0)  # the page had it all after all
            log(f"queued {code} (post media from {source})")
            return {"status": "queued", "code": code}
        if st and st.get("status") in ("queued", "processing", "done", "awaiting_media"):
            return {"status": "duplicate", "code": code, "state": st["status"]}
        note_status = extract.read_status(Path(cfg["vault"]) / "Reels" / f"{code}.md")
        if note_status not in (None, "failed", "removed") and not st:
            return {"status": "duplicate", "code": code, "state": "in-vault"}
        base = dict(source=source, queued_at=extract.now_iso(), attempts=(st or {}).get("attempts", 0),
                    not_before=0, error=None, removed=False, step=None)
        if post:
            # a complete read of the page goes straight to the worker; otherwise the extension
            # opens the post in a background tab and reads every slide first
            ready = bool(media and media["complete"])
            set_state(code, status="queued" if ready else "awaiting_media", kind="post",
                      url=extract.canonical(code, "post"), media=media, collect_attempts=0, **base)
            log(f"{'queued' if ready else 'awaiting media for'} post {code} ({source})")
            return {"status": "queued", "code": code, "need_media": not ready}
        set_state(code, status="queued", url=extract.canonical(code), **base)
    log(f"queued {code} ({source})")
    return {"status": "queued", "code": code}


def await_media(code, why, post=True):
    """Ask the extension to read the post from the signed-in page (photo/carousel posts, and
    videos yt-dlp cannot get logged out)."""
    set_state(code, status="awaiting_media", url=extract.canonical(code, "post"),
              collect_attempts=0, error=None, step=None, not_before=0, removed=False,
              **({"kind": "post"} if post else {}))
    log(f"awaiting a page read for {code}: {why}")


def media_result(cfg, code, ok, media=None, error=None):
    """The extension reports back on a collect job."""
    with LOCK:
        st = get_state(code)
        if not st or st.get("status") != "awaiting_media":
            return {"ok": False, "error": "not waiting for media"}
        media = clean_media(media) if ok else None
        if media:
            set_state(code, status="queued", media=media, not_before=0, error=None)
            log(f"post media for {code}: {len(media['items'])} slides ({media['source']})")
            return {"ok": True, "queued": True}
        tries = st.get("collect_attempts", 0) + 1
        err = f"reading the post in the browser failed: {error or 'no media found'}"[:300]
        if tries < 3:
            set_state(code, collect_attempts=tries, error=err)
            return {"ok": True, "queued": False}
        if st.get("media"):  # what the feed showed at save time is better than nothing
            set_state(code, status="queued", collect_attempts=tries, error=None, not_before=0)
            log(f"post {code}: using the slides seen at save time")
            return {"ok": True, "queued": True}
        set_state(code, status="failed", collect_attempts=tries, error=err)
        extract.write_failed_note(Path(cfg["vault"]), code, st.get("url") or extract.canonical(code, "post"), err)
        return {"ok": True, "queued": False, "failed": True}


def retry(code) -> bool:
    """Run a failed item again. A photo post without usable media goes back to the extension."""
    st = get_state(code)
    if not st:
        return False
    err = str(st.get("error") or "").lower()
    page = st.get("kind") == "post" or any(x in err for x in PAGE_READ)
    if page and not st.get("media"):
        await_media(code, "retry", post=st.get("kind") == "post" or NO_VIDEO in err)
    else:
        set_state(code, status="queued", attempts=0, not_before=0, error=None, step=None, removed=False)
    return True


def collect_jobs():
    return [{"kind": "collect", "code": s["code"], "url": s.get("url") or extract.canonical(s["code"], "post"),
             "attempts": s.get("collect_attempts", 0)}
            for s in all_states() if s.get("status") == "awaiting_media" and s.get("collect_attempts", 0) < 3]


# ------------------------------------------------------------------ worker
def next_job():
    now = time.time()
    jobs = [s for s in all_states() if s.get("status") == "queued" and s.get("not_before", 0) <= now]
    jobs.sort(key=lambda s: s.get("queued_at", ""))
    return jobs[0] if jobs else None


def worker(cfg):
    for s in all_states():  # recover from a crash mid-job
        if s.get("status") == "processing":
            set_state(s["code"], status="queued")
    last_done = 0.0
    while True:
        job = next_job()
        if not job:
            time.sleep(2)
            continue
        gap = cfg["min_gap_seconds"] - (time.time() - last_done)
        if gap > 0 and last_done:
            time.sleep(gap + random.uniform(0, cfg["min_gap_seconds"] * 0.5))
        code = job["code"]
        set_state(code, status="processing", started_at=extract.now_iso())
        try:
            prog = lambda s: set_state(code, step=s)  # noqa: E731
            if job.get("media"):
                res = extract.process_post(code, job["url"], job["media"], cfg, log=log, progress=prog)
            else:
                res = extract.process(code, job["url"], cfg, log=log, progress=prog)
            if (get_state(code) or {}).get("removed"):  # removed from Home while it was running
                note = Path(cfg["vault"]) / "Reels" / f"{code}.md"
                if note.exists():
                    vaultops._set_reel_status(note, "removed")
                set_state(code, status="removed", step=None)
                log(f"{code} was removed while processing; result discarded")
            elif res.get("ok"):
                stream = res.pop("stream", None)
                set_state(code, status="done", result=res, finished_at=extract.now_iso(), step=None,
                          **({"stream": stream} if stream else {}))
                log(f"done {code}: {res}")
                if cfg.get("auto_process", True) and has_ai(cfg):
                    start_ai(cfg, code)
            else:
                set_state(code, status="done", result=res)
                log(f"skipped {code}: {res}")
        except Exception as e:  # noqa: BLE001
            if (get_state(code) or {}).get("removed"):
                set_state(code, status="removed", step=None)
                last_done = time.time()
                continue
            expired = job.get("media") and any(x in str(e) for x in ("HTTP Error 403", "HTTP Error 404", "HTTP Error 410"))
            if expired and not job.get("recollected"):
                set_state(code, media=None, recollected=True)
                await_media(code, "media links expired")
                last_done = time.time()
                continue
            low = str(e).lower()
            if not job.get("media") and any(x in low for x in PAGE_READ):
                # photo/carousel post, or a video yt-dlp cannot get logged out: read the signed-in page
                await_media(code, "yt-dlp: " + next(x for x in PAGE_READ if x in low), post=NO_VIDEO in low)
                last_done = time.time()
                continue
            attempts = job.get("attempts", 0) + 1
            err = f"{type(e).__name__}: {e}"
            log(f"FAILED {code} (attempt {attempts}): {err}\n{traceback.format_exc()}")
            # Errors that a retry cannot fix (photo posts, deleted/private posts):
            # fail now instead of hitting Instagram again.
            permanent = any(s in str(e).lower() for s in (
                "there is no video in this post", "unsupported url",
                "this content isn't available", "private"))
            if attempts < cfg["max_attempts"] and not permanent:
                set_state(code, status="queued", attempts=attempts, error=err, step=None,
                          not_before=time.time() + 300 * attempts)
            else:
                set_state(code, status="failed", attempts=attempts, error=err, step=None)
                extract.write_failed_note(Path(cfg["vault"]), code, job["url"], err)
        last_done = time.time()


# ------------------------------------------------------------------ server
AI_LOCK = threading.Lock()
STARTED_AT = extract.now_iso()


def save_cfg(cfg, patch):
    """Persist settings changed from the Brain Map (API keys stay in ~/.reels-brain/config.json, 0600)."""
    p = BASE / "config.json"
    with LOCK:
        cur = json.loads(p.read_text()) if p.exists() else {}
        cur.update(patch)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(cur, indent=2))
        os.chmod(tmp, 0o600)
        tmp.replace(p)
    cfg.update(patch)


def start_ai(cfg, code) -> bool:
    """Run the free-model AI pass for one extracted Reel in the background."""
    note = Path(cfg["vault"]) / "Reels" / f"{code}.md"
    if extract.read_status(note) != "extracted":
        return False
    st = get_state(code) or {}
    if st.get("ai") == "running":
        return False
    import llm
    ok, resume = llm.ready(cfg)
    if not ok and resume:  # every free tier is spent for today: wait for the first reset, do not fail
        set_state(code, ai="quota", ai_resume=resume, ai_error=None, ai_step=None)
        return False
    set_state(code, ai="running", ai_step="understand", ai_error=None)

    def run():
        with AI_LOCK:  # one Reel at a time keeps us inside free rate limits
            try:
                import processor
                res = processor.process_reel(cfg, code, log=log,
                                             progress=lambda s: set_state(code, ai_step=s))
                set_state(code, ai="done", ai_result=res, ai_step=None)
                log(f"ai {code}: {res}")
                extract.processing_copy(cfg, code).unlink(missing_ok=True)  # the clip was only for this pass
            except Exception as e:  # noqa: BLE001
                import llm
                ok, resume = llm.ready(cfg)
                if not ok and resume:  # ran out of quota part-way: pick it up again after the reset
                    set_state(code, ai="quota", ai_resume=resume, ai_error=None, ai_step=None)
                    log(f"ai {code} paused until {time.strftime('%H:%M', time.localtime(resume))}: quotas used up")
                    return
                set_state(code, ai="failed", ai_error=f"{type(e).__name__}: {e}"[:400], ai_step=None)
                log(f"ai {code} FAILED: {e}\n{traceback.format_exc()}")
    threading.Thread(target=run, daemon=True).start()
    return True


def quota_loop(cfg):
    """AI passes paused because every daily quota was used up start again once one resets
    (local clock only; nothing is fetched)."""
    while True:
        time.sleep(300)
        for s in all_states():
            if s.get("ai") == "quota" and time.time() >= (s.get("ai_resume") or 0) and has_ai(cfg):
                set_state(s["code"], ai=None)
                start_ai(cfg, s["code"])


def enrich_loop(cfg):
    import graph
    time.sleep(20)
    while True:
        if cfg.get("enrich_online", True):
            try:
                graph.enrich(Path(cfg["vault"]), log=log, github_token=cfg.get("github_token"))
            except Exception as e:  # noqa: BLE001
                log(f"enrich failed: {e}")
        time.sleep(6 * 3600)


def serve(cfg):
    import api
    if not cfg["token"]:
        sys.exit("No token in config.json - run install_mac.sh or add one.")
    Path(cfg["work_dir"]).mkdir(parents=True, exist_ok=True)
    threading.Thread(target=worker, args=(cfg,), daemon=True).start()
    threading.Thread(target=enrich_loop, args=(cfg,), daemon=True).start()
    threading.Thread(target=quota_loop, args=(cfg,), daemon=True).start()
    hooks = {
        "base": BASE, "log": log, "states": all_states, "get_state": get_state, "set_state": set_state,
        "enqueue": lambda url, source, kind=None, media=None: enqueue(cfg, url, source=source, kind=kind, media=media),
        "media_result": lambda code, ok, media=None, error=None: media_result(cfg, code, ok, media, error),
        "collect_jobs": collect_jobs, "retry": retry,
        "process": lambda code: start_ai(cfg, code),
        "save_cfg": lambda patch: save_cfg(cfg, patch),
        "stream": lambda code: stream_url(cfg, code),
        "started_at": STARTED_AT, "version": extract.VERSION,
    }
    srv = ThreadingHTTPServer(("127.0.0.1", cfg["port"]), api.make_handler(cfg, hooks))
    srv.daemon_threads = True
    log(f"listening on 127.0.0.1:{cfg['port']}, vault={cfg['vault']}")
    prune_cache(cfg)
    threading.Thread(target=lambda: __import__("yt_dlp"), daemon=True).start()  # first stream resolves faster
    # An AI pass does not survive a restart: clear the flag so it starts again below.
    for s in all_states():
        if s.get("ai") == "running":
            set_state(s["code"], ai=None, ai_step=None)
    # Reels extracted while no key was set get picked up once one exists.
    for s in all_states():
        if s.get("status") == "done" and cfg.get("auto_process", True) and has_ai(cfg):
            start_ai(cfg, s["code"])
    srv.serve_forever()


def has_ai(cfg):
    import llm
    return any(llm.enabled(cfg, p) for p in llm.REGISTRY)


def prune_cache(cfg):
    """Drop processing clips nobody needs: the AI pass finished, the save was removed, or the clip
    is older than cache_days; then oldest first while the cache is over cache_max_mb."""
    d = Path(cfg.get("cache_dir") or BASE / "cache")
    if not d.exists():
        return
    clips = sorted(d.glob("*.mp4"), key=lambda p: p.stat().st_mtime)
    keep = []
    for p in clips:
        st = get_state(p.stem) or {}
        old = time.time() - p.stat().st_mtime > cfg.get("cache_days", 14) * 86400
        if old or st.get("ai") == "done" or st.get("status") == "removed" or not st:
            p.unlink(missing_ok=True)
        else:
            keep.append(p)
    total = sum(p.stat().st_size for p in keep)
    while keep and total > cfg.get("cache_max_mb", 2048) * 1024 * 1024:
        p = keep.pop(0)
        total -= p.stat().st_size
        p.unlink(missing_ok=True)


STREAMS: dict = {}
STREAM_LOCK = threading.Lock()


def stream_url(cfg, code):
    """A playable CDN link for the Brain Map player: the one saved at download time while it is
    valid, else one fresh metadata request (only when the owner opens this Reel)."""
    st = get_state(code) or {}
    if st.get("kind") == "post" or (st.get("url") or "").find("/p/") >= 0:
        return None
    with STREAM_LOCK:
        lock = STREAMS.setdefault(code, threading.Lock())
    with lock:
        st = get_state(code) or {}
        s = st.get("stream") or {}
        if s.get("url") and s.get("expires", 0) - time.time() > 600:
            return s["url"]
        if st.get("stream_failed_at", 0) > time.time() - 900:  # do not hammer a Reel that will not resolve
            return None
        try:
            s = extract.resolve_stream(code, "reel", cfg.get("cookies_from_browser"))
        except Exception as e:  # noqa: BLE001
            log(f"stream {code}: {type(e).__name__}: {str(e)[:160]}")
            s = None
        if not s:
            set_state(code, stream_failed_at=time.time())
            return None
        set_state(code, stream=s, stream_failed_at=0)
        return s["url"]


# --------------------------------------------------------------------- CLI
def urls_in(text: str):
    seen, out = set(), []
    for m in re.finditer(r"https?://(?:www\.)?instagram\.com/[^\s\"'<>\\]+", text):
        code = extract.shortcode(m.group(0))
        if code and code not in seen:
            seen.add(code)
            out.append(m.group(0))
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("serve")
    p = sub.add_parser("add"); p.add_argument("urls", nargs="+")
    p = sub.add_parser("add-file"); p.add_argument("file")
    p = sub.add_parser("import-export"); p.add_argument("file")
    p.add_argument("--reels-only", action="store_true",
                   help="skip /p/ links (photo and carousel posts are read by the extension in a background tab)")
    p = sub.add_parser("retry"); p.add_argument("code")
    sub.add_parser("status")
    sub.add_parser("digest")
    p = sub.add_parser("local-test"); p.add_argument("video")
    p = sub.add_parser("set-key", help="store a free-tier API key (prompted, hidden), then restart the server")
    p.add_argument("provider", choices=["gemini", "groq", "nvidia", "sambanova", "deepseek", "openai"])
    p = sub.add_parser("ai", help="run the AI pass on one Reel now (writes into the vault)"); p.add_argument("code")
    a = ap.parse_args()
    cfg = load_cfg()

    if a.cmd == "serve":
        serve(cfg)
    elif a.cmd == "add":
        for u in a.urls:
            print(enqueue(cfg, u))
    elif a.cmd in ("add-file", "import-export"):
        text = Path(a.file).read_text(encoding="utf-8", errors="ignore")
        urls = urls_in(text)
        if a.cmd == "import-export" and a.reels_only:
            skipped = [u for u in urls if not re.search(r"/(reel|reels)/", u)]
            urls = [u for u in urls if re.search(r"/(reel|reels)/", u)]
            print(f"{len(skipped)} non-Reel (/p/) links skipped")
        print(f"queueing {len(urls)} URLs (worker waits {cfg['min_gap_seconds']}s+ between downloads)")
        for u in urls:
            enqueue(cfg, u, source="import")
    elif a.cmd == "retry":
        if not retry(a.code):
            sys.exit("unknown code")
        print(get_state(a.code).get("status"))
    elif a.cmd == "status":
        counts = {}
        for s in all_states():
            counts[s.get("status")] = counts.get(s.get("status"), 0) + 1
        print(counts or "empty")
    elif a.cmd == "local-test":
        Path(cfg["work_dir"]).mkdir(parents=True, exist_ok=True)
        code = "TEST" + str(int(time.time()))[-6:]
        print(extract.process(code, f"local-file:{a.video}", cfg, local_video=Path(a.video)))
        print("note:", Path(cfg["vault"]) / "Reels" / f"{code}.md")
    elif a.cmd == "digest":
        print(write_digest(Path(cfg["vault"])))
    elif a.cmd == "set-key":
        import getpass
        key = getpass.getpass(f"{a.provider} API key (input hidden): ").strip()
        if not key:
            sys.exit("nothing entered; unchanged")
        save_cfg(cfg, {f"{a.provider}_key": key[:200]})
        print(f"saved {a.provider} key to {BASE / 'config.json'} (mode 600)")
        if sys.platform == "darwin":  # the running server keeps its settings in memory
            os.system(f"launchctl kickstart -k gui/{os.getuid()}/com.reelsbrain.server")
            print("server restarted")
    elif a.cmd == "ai":
        import processor
        print(json.dumps(processor.process_reel(cfg, a.code), indent=1, default=str))



# ------------------------------------------------------------------ digest
def _fm(text: str, key: str) -> str:
    m = re.search(rf"^{key}:\s*(.*)$", text, re.M)
    return m.group(1).strip().strip('"') if m else ""


def write_digest(vault: Path) -> str:
    """Digest.md: newest first, each processed Reel's Key points transcluded (not copied),
    so editing a Reel note updates the digest. Regenerated, never hand-edited."""
    rows = []
    for p in (vault / "Reels").glob("*.md"):
        t = p.read_text(encoding="utf-8", errors="ignore")
        if _fm(t, "status") != "processed" or "## Key points" not in t:
            continue
        rows.append((_fm(t, "saved_at"), p.stem, _fm(t, "title") or p.stem,
                     _fm(t, "priority"), _fm(t, "topics").strip("[]")))
    rows.sort(reverse=True)
    L = ["---", "type: digest", "---", "",
         "# Digest", "",
         "_Generated by `brain.py digest`; do not edit by hand. Newest first. "
         "Each block is the Reel's **Key points**; click the title for the full note._", ""]
    for saved, code, title, prio, topics in rows:
        stars = "★" * int(prio) if prio.isdigit() else ""
        L += [f"## [[Reels/{code}|{title}]]",
              f"<small>{stars} · {saved[:10]} · {topics}</small>", "",
              f"![[Reels/{code}#Key points]]", ""]
    (vault / "Digest.md").write_text("\n".join(L), encoding="utf-8")
    return f"Digest.md: {len(rows)} Reels"


if __name__ == "__main__":
    main()
