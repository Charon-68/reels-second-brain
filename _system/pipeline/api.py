"""api.py - HTTP surface of brain.py: the extension endpoints, the Brain Map app and its JSON API.

Security model (everything binds to 127.0.0.1 only):
  * Host header must be 127.0.0.1/localhost (blocks DNS rebinding).
  * Every /api call needs the token, in X-Brain-Token. The app gets it injected into its own
    index.html, which other origins cannot read; cross-origin pages cannot set the header
    either, because the CORS preflight is only answered for the browser extension.
  * /media (frames, contact sheets) and /media/stream/<code> (a redirect to the Reel's own CDN link)
    use a derived key in the query, since <img>/<video> cannot send headers. File paths are
    confined to _evidence/.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import mimetypes
import re
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler
from pathlib import Path

import graph
import llm
import usage
import vaultops

MAX_BODY = 512 * 1024  # a carousel's media list with long signed CDN URLs


def media_key(token: str) -> str:
    return hashlib.sha256(("media:" + token).encode()).hexdigest()[:20]


def key_hint(key: str) -> str:
    key = str(key or "")
    return f"…{key[-4:]}" if len(key) >= 12 else "set"


FACTS_FILE = Path(__file__).with_name("model_facts.json")
_facts = {"at": 0.0, "data": {}}


def facts() -> dict:
    """Published free-tier limits, prices, speed and quality per model (model_facts.json, dated)."""
    try:
        m = FACTS_FILE.stat().st_mtime
        if m != _facts["at"]:
            _facts.update(at=m, data=json.loads(FACTS_FILE.read_text(encoding="utf-8")))
    except (OSError, ValueError):
        pass
    return _facts["data"]


def model_fact(pid: str, model: str | None) -> dict:
    return (((facts().get("providers") or {}).get(pid) or {}).get("models") or {}).get(model or "", {}) or {}


def tubes(pid: str, models: dict, summary: dict) -> list:
    """How much of each model's daily allowance is used today: requests against the daily cap the
    provider reports (Groq's x-ratelimit-limit-requests is per day), else the limit named in a 429,
    else the published figure. Paid models get an estimated cost instead of a cap."""
    out, today = [], summary["today"]
    for model in dict.fromkeys(m for m in (models.get("vision"), models.get("text")) if m):
        f = model_fact(pid, model)
        hdr = (summary["limits"].get(model) or {}).get("limit-requests")
        ex = summary["exhausted"].get(model) or summary["exhausted"].get("*")
        cap, src = None, None
        if hdr and str(hdr).isdigit():
            cap, src = int(hdr), "reported"
        elif ex and ex.get("limit"):
            cap, src = int(ex["limit"]), "reported"
        elif f.get("rpd"):
            cap, src = int(f["rpd"]), "published"
        ti, to = (today.get("model_tokens") or {}).get(model, [0, 0])
        cost = None
        if f.get("price_in") is not None and pid in ("openai", "deepseek"):  # paid: tokens x price
            cost = round((ti * f["price_in"] + to * f.get("price_out", 0)) / 1e6, 4)
        out.append({"model": model, "roles": [r for r in ("vision", "text") if models.get(r) == model],
                    "used": (today.get("models") or {}).get(model, 0), "cap": cap, "cap_source": src,
                    "rpm": f.get("rpm"), "tokens": ti + to, "tpd": f.get("tpd"), "cost_today": cost,
                    "exhausted_until": ex.get("until") if ex else None, "retired": bool(f.get("retired"))})
    return out


def provider_view(cfg: dict, pid: str) -> dict:
    spec = llm.REGISTRY[pid]
    set_ = bool(cfg.get(f"{pid}_key"))
    summary = usage.summary(pid)
    models = {"vision": llm.model_for(cfg, pid, "vision", fetch=False) if set_ else None,
              "text": llm.model_for(cfg, pid, "text", fetch=False) if set_ else None}
    names = [n for n in (usage.catalog(pid).get("models") or []) if not llm.NOT_CHAT.search(n)]
    return {
        "id": pid, "label": spec["label"], "role": spec["role"], "free": spec["free"],
        "key_url": spec["key_url"], "usage_url": spec.get("usage_url"),
        "set": set_, "key_hint": key_hint(cfg.get(f"{pid}_key")) if set_ else None,
        "enabled": llm.enabled(cfg, pid) if set_ else pid not in (cfg.get("providers_off") or []),
        "vision": bool(spec.get("vision")), "video": bool(spec.get("video")),
        "models": models,
        "overrides": ((cfg.get("models") or {}).get(pid) or {}),
        "choices": sorted(names, key=llm._natural)[:120],
        "tubes": tubes(pid, models, summary) if set_ else [],
        "usage": summary,
    }


def public_settings(cfg: dict) -> dict:
    order = llm.order(cfg)
    return {"providers": [p for p in order if llm.enabled(cfg, p)],
            "order": order,
            "provider_list": [provider_view(cfg, p) for p in order],
            "auto_process": bool(cfg.get("auto_process", True)),
            "enrich_online": bool(cfg.get("enrich_online", True))}


def storage_view(vault: Path, cfg: dict) -> dict:
    def tally(paths):
        paths = list(paths)
        return {"count": len(paths), "bytes": sum(p.stat().st_size for p in paths)}
    cache = Path(cfg.get("cache_dir") or Path(cfg["work_dir"]).parent / "cache").expanduser()
    ev = vault / "_evidence"
    return {"previews": tally(ev.glob("*/preview.mp4")),
            "cache": tally(cache.glob("*.mp4")) if cache.exists() else {"count": 0, "bytes": 0},
            "evidence": tally(q for q in ev.rglob("*") if q.is_file() and q.suffix != ".mp4")}


def obsidian_meta(vault: Path, root: str | None = None) -> str:
    """"<Obsidian vault name>|<folder prefix>" for obsidian:// links. The notes folder can be the
    Obsidian vault itself or a folder inside one: the vault is `obsidian_vault` from the config if set,
    else the outermost folder (below home) that has a .obsidian/ directory."""
    import html
    home = Path.home()
    found = Path(root).expanduser() if root else None
    if not found:
        for r in (vault, *vault.parents):
            if r == home or r == r.parent:
                break
            if (r / ".obsidian").is_dir():
                found = r
    found = found or vault
    try:
        rel = vault.relative_to(found).as_posix()
    except ValueError:
        rel = "."
    return html.escape(f"{found.name}|{'' if rel == '.' else rel + '/'}", quote=True)


def make_handler(cfg, hooks):
    """hooks: dict of callables from brain.py: states(), set_state(code, **kw), enqueue(url, source),
    process(code) (start the AI pass in the background), log(msg), save_cfg(dict)."""
    vault = Path(cfg["vault"])
    base = hooks["base"]
    dist = vault / "_system" / "web" / "dist"
    unsave = vaultops.UnsaveQueue(base)
    activity, _ = graph.stores(vault)
    cache = {"graph": None, "at": 0.0, "lock": threading.Lock()}

    def graph_now(force=False):
        with cache["lock"]:
            if force or not cache["graph"] or time.time() - cache["at"] > 2:
                cache["graph"] = graph.build(vault)
                cache["at"] = time.time()
            return cache["graph"]

    def invalidate():
        cache["at"] = 0.0

    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *a):
            pass

        # ---------------------------------------------------------- helpers
        def _host_ok(self):
            return self.headers.get("Host", "").split(":")[0] in ("127.0.0.1", "localhost")

        def _auth(self):
            return hmac.compare_digest(self.headers.get("X-Brain-Token", ""), cfg["token"])

        def _origin_ok(self):
            o = self.headers.get("Origin")
            if not o:
                return True
            if o.startswith(("chrome-extension://", "brave-extension://", "app://obsidian.md")):
                return True
            host = urllib.parse.urlparse(o).hostname
            return host in ("127.0.0.1", "localhost")

        def _cors(self):
            origin = self.headers.get("Origin", "")
            if origin.startswith(("chrome-extension://", "brave-extension://")):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Brain-Token")
                self.send_header("Access-Control-Allow-Private-Network", "true")
                self.send_header("Vary", "Origin")

        def _send(self, code, obj, quiet=False):
            body = json.dumps(obj, ensure_ascii=False).encode()
            self.send_response(code)
            self._cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            if not quiet and (self.headers.get("Origin", "").startswith("chrome-extension") or code >= 400):
                hooks["log"](f"http {self.command} {self.path.split('?')[0]} -> {code} "
                             f"(origin={self.headers.get('Origin', '-')})")

        def _body(self):
            n = int(self.headers.get("Content-Length", 0) or 0)
            if n <= 0 or n > MAX_BODY:
                return None
            try:
                return json.loads(self.rfile.read(n))
            except ValueError:
                return None

        def _file(self, path: Path, cache_s=0, inject_token=False):
            if not path.exists() or not path.is_file():
                return self._send(404, {"error": "not found"}, quiet=True)
            ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
            if path.suffix == ".js":
                ctype = "text/javascript"
            size = path.stat().st_size
            rng = self.headers.get("Range")
            if inject_token:
                html = path.read_text(encoding="utf-8").replace(
                    "</head>", f'<meta name="brain-token" content="{cfg["token"]}">'
                               f'<meta name="brain-media" content="{media_key(cfg["token"])}">'
                               f'<meta name="brain-obsidian" content="{obsidian_meta(vault, cfg.get("obsidian_vault"))}"></head>', 1)
                data = html.encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Referrer-Policy", "no-referrer")
                self.end_headers()
                self.wfile.write(data)
                return
            start, end = 0, size - 1
            status = 200
            m = re.match(r"bytes=(\d*)-(\d*)", rng or "")
            if m and size:
                if m.group(1):
                    start = int(m.group(1))
                    end = int(m.group(2)) if m.group(2) else size - 1
                else:  # suffix range: last N bytes
                    start = max(size - int(m.group(2)), 0)
                end = min(end, size - 1)
                if start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                status = 206
            length = end - start + 1
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(length))
            if status == 206:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Cache-Control", f"private, max-age={cache_s}" if cache_s else "no-cache")
            self.end_headers()
            if self.command == "HEAD":
                return
            with path.open("rb") as f:
                f.seek(start)
                left = length
                while left > 0:
                    chunk = f.read(min(256 * 1024, left))
                    if not chunk:
                        break
                    try:
                        self.wfile.write(chunk)
                    except (BrokenPipeError, ConnectionResetError):
                        return
                    left -= len(chunk)

        # ---------------------------------------------------------- verbs
        def do_OPTIONS(self):
            self.send_response(204)
            self._cors()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_HEAD(self):
            self.do_GET()

        def do_GET(self):
            if not self._host_ok():
                return self._send(403, {"error": "bad host"})
            url = urllib.parse.urlparse(self.path)
            path, qs = url.path, urllib.parse.parse_qs(url.query)
            if path == "/health":
                return self._send(200, {"ok": True, "app": dist.exists()}, quiet=True)
            if path == "/status":
                if not self._auth():
                    return self._send(401, {"error": "bad token"})
                counts = {}
                for s in hooks["states"]():
                    counts[s.get("status")] = counts.get(s.get("status"), 0) + 1
                return self._send(200, counts)
            if path.startswith("/media/"):
                if not hmac.compare_digest((qs.get("k") or [""])[0], media_key(cfg["token"])):
                    return self._send(401, {"error": "bad key"}, quiet=True)
                if path.startswith("/media/stream/"):  # play from Instagram's CDN, nothing stored here
                    code = path[len("/media/stream/"):]
                    if not re.fullmatch(r"[A-Za-z0-9_-]{5,}", code):
                        return self._send(400, {"error": "bad code"}, quiet=True)
                    target = hooks["stream"](code)
                    if not target:
                        return self._send(404, {"error": "no stream"}, quiet=True)
                    self.send_response(302)
                    self.send_header("Location", target)
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Referrer-Policy", "no-referrer")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                rel = urllib.parse.unquote(path[len("/media/"):])
                target = (vault / rel).resolve()
                ev = (vault / "_evidence").resolve()
                if ev not in target.parents:
                    return self._send(403, {"error": "outside evidence"})
                return self._file(target, cache_s=86400)
            if path.startswith("/api/"):
                if not (self._auth() and self._origin_ok()):
                    return self._send(401, {"error": "bad token"})
                return self.api_get(path, qs)
            # the app (single-page): static assets, everything else -> index.html
            if not dist.exists():
                return self._send(503, {"error": "Brain Map is not built. Run: cd _system/web && npm i && npm run build"})
            rel = path.lstrip("/") or "index.html"
            target = (dist / rel).resolve()
            if dist.resolve() not in target.parents and target != dist.resolve():
                return self._send(403, {"error": "bad path"})
            if target.is_file() and target.name != "index.html":
                return self._file(target, cache_s=31536000 if "/assets/" in path else 0)
            return self._file(dist / "index.html", inject_token=True)

        def do_POST(self):
            if not self._host_ok():
                return self._send(403, {"error": "bad host"})
            if not (self._auth() and self._origin_ok()):
                return self._send(401, {"error": "bad token"})
            path = urllib.parse.urlparse(self.path).path
            data = self._body()
            if data is None:
                return self._send(400, {"error": "bad body"})
            if path == "/ingest":
                kind = data.get("kind") if data.get("kind") in ("post", "reel") else None
                res = hooks["enqueue"](str(data.get("url", "")), str(data.get("source", "extension"))[:20],
                                       kind, data.get("media"))
                return self._send(200 if res["status"] != "rejected" else 400, res)
            if path.startswith("/api/"):
                return self.api_post(path, data)
            return self._send(404, {"error": "not found"})

        # ---------------------------------------------------------- API
        def api_get(self, path, qs):
            if path == "/api/graph":
                return self._send(200, graph_now(), quiet=True)
            if path == "/api/note":
                nid = (qs.get("id") or [""])[0]
                n = graph.note_payload(vault, nid)
                return self._send(200 if n else 404, n or {"error": "no such note"}, quiet=True)
            if path == "/api/reel":
                code = (qs.get("code") or [""])[0]
                p = vault / "Reels" / f"{code}.md"
                if not re.fullmatch(r"[A-Za-z0-9_-]{5,}", code) or not p.exists():
                    return self._send(404, {"error": "no such reel"})
                fm, body = graph.split_frontmatter(p.read_text(encoding="utf-8"))
                return self._send(200, {"code": code, "frontmatter": fm, "markdown": body}, quiet=True)
            if path == "/api/home":
                g = graph_now()
                rows = vaultops.queue_status(vault, hooks["states"](), g["reels"])
                dismissed = set(activity.read().get("dismissed", []))
                pend = unsave.pending()
                return self._send(200, {
                    "queue": rows,
                    "flags": vaultops.flags(vault, rows, g, public_settings(cfg), pend, dismissed),
                    "stats": vaultops.stats(g),
                    "unsave": {"pending": pend, "done": unsave.store.read().get("done", [])[:20]},
                    "settings": public_settings(cfg),
                    "server": {"started_at": hooks["started_at"], "version": hooks["version"]},
                }, quiet=True)
            if path == "/api/settings":
                return self._send(200, public_settings(cfg), quiet=True)
            if path == "/api/storage":
                return self._send(200, storage_view(vault, cfg), quiet=True)
            if path == "/api/stats":  # Advanced stats: published facts + what this Mac measured
                return self._send(200, {"facts": facts(), "settings": public_settings(cfg)}, quiet=True)
            if path == "/api/unsave/pending":
                return self._send(200, {"pending": unsave.pending()}, quiet=True)
            if path == "/api/jobs/pending":  # everything the extension should do in a background tab
                jobs = [{"kind": "collect", **j} for j in hooks["collect_jobs"]()]
                jobs += [{"kind": "unsave", "code": x["code"], "url": x["url"], "attempts": x.get("attempts", 0)}
                         for x in unsave.pending()]
                return self._send(200, {"jobs": jobs}, quiet=True)
            return self._send(404, {"error": "not found"})

        def api_post(self, path, d):
            if path == "/api/node/event":
                nid, ev = str(d.get("id", "")), str(d.get("event", ""))
                if ev not in ("open", "view", "watched"):
                    return self._send(400, {"error": "bad event"})
                a = graph.record(vault, nid, ev, value=d.get("value"), seconds=min(float(d.get("seconds") or 0), 600))
                invalidate()
                return self._send(200 if a is not None else 404, a or {"error": "no such node"}, quiet=True)
            if path == "/api/node/remark":  # the owner's own note on a node (frontmatter `remark:`)
                res = graph.set_remark(vault, str(d.get("id", "")), str(d.get("text") or ""))
                if res is False:
                    return self._send(404, {"error": "no such node"})
                invalidate()
                return self._send(200, {"ok": True, "remark": res})
            if path == "/api/node/remove":
                try:
                    res = vaultops.remove_node(vault, base, str(d.get("id", "")), bool(d.get("unsave", True)))
                except FileNotFoundError:
                    return self._send(404, {"error": "no such node"})
                hooks["log"](f"removed node {d.get('id')}: {res}")
                invalidate()
                return self._send(200, res)
            if path == "/api/node/restore":
                try:
                    res = vaultops.restore(vault, base, str(d.get("undo", "")), hooks["set_state"])
                except KeyError:
                    return self._send(404, {"error": "nothing to undo"})
                hooks["log"](f"restored {res}")
                invalidate()
                return self._send(200, res)
            if path == "/api/retry":
                code = str(d.get("code", ""))
                if not hooks["retry"](code):
                    return self._send(404, {"error": "unknown code"})
                st = hooks["get_state"](code) or {}
                return self._send(200, {"ok": True, "need_media": st.get("status") == "awaiting_media"})
            if path == "/api/reel/remove":
                if (hooks["get_state"](str(d.get("code", ""))) or {}).get("ai") == "running":
                    return self._send(409, {"error": "The AI pass is writing notes for it. Try again in a minute."})
                try:
                    res = vaultops.remove_reel(vault, base, str(d.get("code", "")), hooks["get_state"],
                                               hooks["set_state"], bool(d.get("unsave", True)))
                except FileNotFoundError:
                    return self._send(404, {"error": "no such reel"})
                hooks["log"](f"removed reel {d.get('code')}: {res}")
                invalidate()
                return self._send(200, res)
            if path == "/api/post/media":
                res = hooks["media_result"](str(d.get("code", "")), bool(d.get("ok")), d.get("media"), d.get("error"))
                return self._send(200, res)
            if path == "/api/process":
                codes = d.get("codes") or ([d["code"]] if d.get("code") else [])
                started = [c for c in codes if hooks["process"](str(c))]
                return self._send(200, {"started": started})
            if path == "/api/review":
                code = str(d.get("code", ""))
                p = vault / "Reels" / f"{code}.md"
                if not p.exists():
                    return self._send(404, {"error": "no such reel"})
                graph.set_frontmatter_key(p, "review", "done")
                invalidate()
                return self._send(200, {"ok": True})
            if path == "/api/flag/dismiss":
                fid = str(d.get("id", ""))[:200]
                activity.update(lambda a: a.setdefault("dismissed", []).append(fid)
                                if fid not in a.get("dismissed", []) else None)
                return self._send(200, {"ok": True})
            if path == "/api/settings":
                keys = {f"{p}_key" for p in llm.REGISTRY}
                patch = {k: bool(d[k]) for k in ("auto_process", "enrich_online") if k in d}
                for k in keys & set(d):
                    patch[k] = re.sub(r"\s+", "", str(d[k] or ""))[:300]
                    if patch[k] != cfg.get(k):
                        usage.forget(k[:-4])
                if isinstance(d.get("providers_order"), list):
                    order = [p for p in d["providers_order"] if p in llm.REGISTRY]
                    patch["providers_order"] = list(dict.fromkeys(order + [p for p in llm.order(cfg) if p not in order]))
                if isinstance(d.get("models"), dict):  # {"groq": {"text": "openai/gpt-oss-20b"}}; "" = automatic
                    cur = {k: dict(v) for k, v in (cfg.get("models") or {}).items() if isinstance(v, dict)}
                    for pid, roles in d["models"].items():
                        if pid not in llm.REGISTRY or not isinstance(roles, dict):
                            continue
                        for role, name in roles.items():
                            if role not in ("vision", "text"):
                                continue
                            name = str(name or "").strip()[:160]
                            if name and re.fullmatch(r"[\w./:@+-]+", name):
                                cur.setdefault(pid, {})[role] = name
                            else:
                                cur.get(pid, {}).pop(role, None)
                    patch["models"] = {k: v for k, v in cur.items() if v}
                if isinstance(d.get("providers_off"), list):
                    patch["providers_off"] = sorted({p for p in d["providers_off"] if p in llm.REGISTRY})
                hooks["save_cfg"](patch)
                return self._send(200, public_settings(cfg))
            if path == "/api/provider/test":  # lists the provider's models: proves the key, costs no quota
                pid = str(d.get("id", ""))
                if pid not in llm.REGISTRY or not cfg.get(f"{pid}_key"):
                    return self._send(400, {"error": "no key for that provider"})
                try:
                    names = llm.list_models(cfg, pid)
                except llm.LLMError as ex:
                    return self._send(200, {"ok": False, "error": str(ex)[:300], "provider": provider_view(cfg, pid)})
                return self._send(200, {"ok": True, "models": len(names), "provider": provider_view(cfg, pid)})
            if path == "/api/stream/warm":  # the owner is about to open this Reel: resolve its CDN link now
                code = str(d.get("code", ""))
                if re.fullmatch(r"[A-Za-z0-9_-]{5,}", code):
                    threading.Thread(target=hooks["stream"], args=(code,), daemon=True).start()
                return self._send(200, {"ok": True}, quiet=True)
            if path == "/api/storage/delete-previews":  # old in-vault clips; playback streams now
                freed, n = 0, 0
                for q in (vault / "_evidence").glob("*/preview.mp4"):
                    freed += q.stat().st_size
                    q.unlink(missing_ok=True)
                    n += 1
                invalidate()
                hooks["log"](f"deleted {n} preview clips ({freed // 1024 // 1024} MB)")
                return self._send(200, {"deleted": n, "bytes": freed, "storage": storage_view(vault, cfg)})
            if path == "/api/unsave/done":
                unsave.done(str(d.get("code", "")), bool(d.get("ok")), d.get("error"))
                hooks["log"](f"unsave {d.get('code')}: ok={d.get('ok')} {d.get('error') or ''}")
                return self._send(200, {"ok": True})
            return self._send(404, {"error": "not found"})

    return H
