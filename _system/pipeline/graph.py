"""graph.py - reads the idea notes and builds the Brain Map model.

Everything here is computed from plain Markdown plus two small JSON files:
  _system/state/activity.json    what you opened / watched (written by the Brain Map)
  _system/state/enrichment.json  market signals (GitHub stars, Hacker News buzz), refreshed daily

Model:
  node   one idea note (Concepts/ Tools/ Techniques/ Ideas/)
  edge   a link between two notes, typed and possibly directed:
           explicit  from frontmatter relation lists (implements: ["[[X]]"], enables: [...])
           inferred  from the folder pair (a Tool linking a Concept "implements" it, ...)
  score  0-100 "try next" score = value, hype, your interest and how central the note is
"""
from __future__ import annotations

import json
import math
import re
import threading
import time
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path

FOLDERS = {"Concepts": "concept", "Tools": "tool", "Techniques": "technique", "Ideas": "idea"}

# Directed relation vocabulary. Each frontmatter key is a list of [[links]] FROM this note.
RELATIONS = {
    "implements": {"label": "implements", "directed": True},     # tool -> concept it makes real
    "enables": {"label": "enables", "directed": True},           # tool/technique -> a use case
    "uses": {"label": "uses", "directed": True},                 # x -> what it is built on
    "applies": {"label": "applies", "directed": True},           # technique/idea -> principle
    "part_of": {"label": "part of", "directed": True},           # x -> a bigger whole
    "alternative_to": {"label": "alternative to", "directed": False},
    "related": {"label": "related", "directed": False},
}
# Folder pair -> (relation, flip). flip=True means the edge points from the other note.
INFER = {
    ("tool", "concept"): ("implements", False),
    ("tool", "technique"): ("enables", False),
    ("tool", "idea"): ("enables", False),
    ("technique", "concept"): ("applies", False),
    ("technique", "idea"): ("enables", False),
    ("idea", "concept"): ("applies", False),
    ("idea", "technique"): ("uses", False),
}

WIKILINK = re.compile(r"\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]")
STOP = set("""a an and are as at be been but by can do does for from has have how i if in into is it its
just like more most no not of on one or our so such than that the their them then there these they this
those to too up use used uses using very was way we what when where which while who why will with would
you your also only about over out any all each other some get got make makes made much many may might
own same see two three first new now well even still back because around both before after""".split())


# ---------------------------------------------------------------- parsing
def split_frontmatter(text: str):
    if not text.startswith("---"):
        return {}, text
    end = text.find("\n---", 3)
    if end < 0:
        return {}, text
    raw, body = text[3:end].strip("\n"), text[end + 4:].lstrip("\n")
    return parse_yaml(raw), body


def parse_yaml(raw: str) -> dict:
    """Tiny YAML subset: `key: value`, inline lists `[a, "b"]` and block lists (`- x`)."""
    out, key = {}, None
    for line in raw.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        m = re.match(r"^([A-Za-z_][\w-]*):\s*(.*)$", line)
        if m:
            key, val = m.group(1), m.group(2).strip()
            if val == "":
                out[key] = []
            elif val.startswith("["):
                out[key] = [scalar(x) for x in split_list(val[1:-1])]
            else:
                out[key] = scalar(val)
            continue
        m = re.match(r"^\s+-\s*(.*)$", line)
        if m and key is not None:
            if not isinstance(out.get(key), list):
                out[key] = []
            out[key].append(scalar(m.group(1).strip()))
    return out


def split_list(s: str):
    items, cur, q = [], "", None
    for ch in s:
        if q:
            cur += ch
            if ch == q:
                q = None
        elif ch in "\"'":
            q = ch
            cur += ch
        elif ch == ",":
            items.append(cur.strip())
            cur = ""
        else:
            cur += ch
    if cur.strip():
        items.append(cur.strip())
    return items


def scalar(v: str):
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] == '"':
        try:  # written by json.dumps (set_frontmatter_key): decode \n, \" and unicode escapes
            return json.loads(v)
        except ValueError:
            return v[1:-1]
    if len(v) >= 2 and v[0] == v[-1] == "'":
        return v[1:-1]
    if v in ("true", "false"):
        return v == "true"
    if re.fullmatch(r"-?\d+", v):
        return int(v)
    if re.fullmatch(r"-?\d+\.\d+", v):
        return float(v)
    return v


def set_frontmatter_key(path: Path, key: str, value) -> None:
    """Set one scalar key in a note's frontmatter, keeping everything else byte-for-byte."""
    text = path.read_text(encoding="utf-8")
    val = json.dumps(value) if not isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    if isinstance(value, bool):
        val = "true" if value else "false"
    line = f"{key}: {val}"
    if text.startswith("---"):
        end = text.find("\n---", 3)
        fm = text[3:end]
        if re.search(rf"^{re.escape(key)}:.*$", fm, re.M):
            fm = re.sub(rf"^{re.escape(key)}:.*$", line, fm, count=1, flags=re.M)
        else:
            fm = fm.rstrip("\n") + "\n" + line  # text[end:] starts with "\n---"
        text = "---" + fm + text[end:]
    else:
        text = f"---\n{line}\n---\n\n" + text
    path.write_text(text, encoding="utf-8")


def remove_frontmatter_key(path: Path, key: str) -> None:
    """Drop one key from a note's frontmatter, keeping everything else byte-for-byte."""
    text = path.read_text(encoding="utf-8")
    if not text.startswith("---"):
        return
    end = text.find("\n---", 3)
    if end < 0:
        return
    fm = re.sub(rf"^{re.escape(key)}:.*\n?", "", text[3:end] + "\n", count=1, flags=re.M).rstrip("\n")
    path.write_text("---" + fm + text[end:], encoding="utf-8")


REMARK_MAX = 2000


def set_remark(vault: Path, node_id: str, text: str):
    """The owner's own remark on a node, kept in the note's frontmatter (`remark:`) so it lives with
    the note, shows in Obsidian's Properties and survives AI merges (they only touch the body).
    Empty text removes it. Returns the stored remark, or False if there is no such node."""
    path = next((vault / f / f"{node_id}.md" for f in FOLDERS if (vault / f / f"{node_id}.md").exists()), None)
    if not path or "/" in node_id or ".." in node_id:
        return False
    text = re.sub(r"\r\n?", "\n", str(text or "")).strip()[:REMARK_MAX]
    if text:
        set_frontmatter_key(path, "remark", text)
    else:
        remove_frontmatter_key(path, "remark")
    return text or None


def plain(md: str) -> str:
    md = WIKILINK.sub(lambda m: m.group(2) or m.group(1), md)
    md = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", md)
    md = re.sub(r"[*_`>#]", "", md)
    return re.sub(r"\s+", " ", md).strip()


def tokens(text: str):
    return [w for w in re.findall(r"[a-z][a-z0-9+.-]{1,}", text.lower()) if w not in STOP and len(w) > 2]


# ---------------------------------------------------------------- state files
class JsonStore:
    def __init__(self, path: Path, default):
        self.path, self.default, self.lock = path, default, threading.Lock()

    def read(self):
        try:
            return json.loads(self.path.read_text())
        except (OSError, ValueError):
            return json.loads(json.dumps(self.default))

    def update(self, fn):
        with self.lock:
            data = self.read()
            out = fn(data)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, indent=1, ensure_ascii=False))
            tmp.replace(self.path)
            return out


def stores(vault: Path):
    st = vault / "_system" / "state"
    return (JsonStore(st / "activity.json", {"nodes": {}}),
            JsonStore(st / "enrichment.json", {"nodes": {}}))


def now_iso():
    return time.strftime("%Y-%m-%dT%H:%M:%S%z")


# ---------------------------------------------------------------- reels
def reel_index(vault: Path) -> dict:
    out = {}
    for p in (vault / "Reels").glob("*.md"):
        fm, _ = split_frontmatter(p.read_text(encoding="utf-8", errors="ignore"))
        out[p.stem] = {
            "code": p.stem,
            "title": fm.get("title") or p.stem,
            "status": fm.get("status"),
            "saved_at": fm.get("saved_at") or "",
            "creator": fm.get("creator") or "",
            "priority": fm.get("priority") if isinstance(fm.get("priority"), int) else None,
            "url": fm.get("source_url") or f"https://www.instagram.com/reel/{p.stem}/",
            "duration_s": fm.get("duration_s") or 0,
            "has_preview": (vault / "_evidence" / p.stem / "preview.mp4").exists(),
            "stream": fm.get("media") != "post",  # Reels play from Instagram's CDN through /media/stream/<code>
            "poster": first_frame(vault, p.stem),
            "kind": "post" if fm.get("media") == "post" else "reel",
            "slides": post_slides(vault, p.stem) if fm.get("media") == "post" else [],
            "review": fm.get("review"),
            "generated_by": fm.get("generated_by"),
        }
    return out


def post_slides(vault: Path, code: str) -> list:
    """One image per slide of a photo/carousel post (the first frame of a video slide)."""
    d = vault / "_evidence" / code / "frames"
    out, seen = [], set()
    for f in sorted(d.glob("f*_s*.jpg")) if d.exists() else []:
        m = re.match(r"f\d+_s(\d+)", f.name)
        if m and m.group(1) not in seen:
            seen.add(m.group(1))
            out.append(f"_evidence/{code}/frames/{f.name}")
    return out


def first_frame(vault: Path, code: str):
    d = vault / "_evidence" / code / "frames"
    if not d.exists():
        return None
    files = sorted(d.glob("f*.jpg"))
    return f"_evidence/{code}/frames/{files[0].name}" if files else None


# ---------------------------------------------------------------- graph
def load_notes(vault: Path):
    notes = {}
    for folder, kind in FOLDERS.items():
        for p in sorted((vault / folder).glob("*.md")):
            text = p.read_text(encoding="utf-8", errors="ignore")
            fm, body = split_frontmatter(text)
            notes[p.stem] = {"id": p.stem, "type": kind, "folder": folder, "path": f"{folder}/{p.name}",
                             "fm": fm, "body": body, "mtime": p.stat().st_mtime}
    return notes


def links_in(text: str, ids) -> list:
    seen, out = set(), []
    for m in WIKILINK.finditer(text):
        t = m.group(1).strip()
        if t in ids and t not in seen:
            seen.add(t)
            out.append(t)
    return out


def tfidf_similarity(notes: dict):
    ids = list(notes)
    docs = []
    for i in ids:
        n = notes[i]
        docs.append(Counter(tokens(plain(n["body"]))) + Counter({t: 3 for t in tokens(i)}))
    df = Counter()
    for d in docs:
        df.update(d.keys())
    N = len(docs)
    vecs = []
    for d in docs:
        v = {t: (1 + math.log(c)) * math.log((N + 1) / (df[t] + 0.5)) for t, c in d.items()}
        norm = math.sqrt(sum(x * x for x in v.values())) or 1.0
        vecs.append({t: x / norm for t, x in v.items()})
    sim = {}
    for a in range(N):
        for b in range(a + 1, N):
            va, vb = vecs[a], vecs[b]
            if len(va) > len(vb):
                va, vb = vb, va
            s = sum(x * vb.get(t, 0.0) for t, x in va.items())
            if s > 0.02:
                sim[(ids[a], ids[b])] = sim[(ids[b], ids[a])] = s
    return sim


def pagerank(ids, adj, iters=60, d=0.85):
    n = len(ids) or 1
    pr = {i: 1 / n for i in ids}
    for _ in range(iters):
        nxt = {i: (1 - d) / n for i in ids}
        for i in ids:
            out = adj.get(i, {})
            tot = sum(out.values())
            if not tot:
                for j in ids:
                    nxt[j] += d * pr[i] / n
                continue
            for j, w in out.items():
                nxt[j] += d * pr[i] * w / tot
        pr = nxt
    return pr


def percentile(values: dict) -> dict:
    order = sorted(values, key=lambda k: values[k])
    n = max(len(order) - 1, 1)
    out, i = {}, 0
    while i < len(order):  # ties share a rank
        j = i
        while j + 1 < len(order) and values[order[j + 1]] == values[order[i]]:
            j += 1
        for k in order[i:j + 1]:
            out[k] = ((i + j) / 2) / n
        i = j + 1
    return out


def build(vault: Path) -> dict:
    notes = load_notes(vault)
    reels = reel_index(vault)
    activity, enrichment = stores(vault)
    act = activity.read().get("nodes", {})
    enr = enrichment.read().get("nodes", {})
    ids = set(notes)

    # ---- edges
    edges = {}

    def add(a, b, rel, explicit):
        directed = RELATIONS[rel]["directed"]
        key = (a, b) if directed else tuple(sorted((a, b)))
        und = tuple(sorted((a, b)))
        prev = edges.get(und)
        if prev and (prev["explicit"] and not explicit):
            return
        if prev and prev["explicit"] and explicit and prev["kind"] != "related" and rel == "related":
            return
        edges[und] = {"source": key[0], "target": key[1], "kind": rel, "directed": directed,
                      "explicit": explicit, "label": RELATIONS[rel]["label"]}

    out_links = {}
    for i, n in notes.items():
        out_links[i] = [t for t in links_in(n["body"], ids) if t != i]
    for i, n in notes.items():  # inferred first, explicit relations override
        for t in out_links[i]:
            ta, tb = n["type"], notes[t]["type"]
            if (ta, tb) in INFER:
                rel, _ = INFER[(ta, tb)]
                add(i, t, rel, False)
            elif (tb, ta) in INFER:
                rel, _ = INFER[(tb, ta)]
                add(t, i, rel, False)
            else:
                add(i, t, "related", False)
    for i, n in notes.items():
        for rel in RELATIONS:
            vals = n["fm"].get(rel)
            if isinstance(vals, str):
                vals = [vals]
            for v in vals or []:
                for t in links_in(str(v), ids) or ([str(v)] if str(v) in ids else []):
                    if t != i:
                        add(i, t, rel, True)

    # ---- weights: link strength from mutual links, shared Reels and text similarity
    sim = tfidf_similarity(notes)
    reel_sets = {i: set(n["fm"].get("reels") or []) for i, n in notes.items()}
    for (a, b), e in edges.items():
        mutual = (b in out_links[a]) and (a in out_links[b])
        shared = len(reel_sets[a] & reel_sets[b])
        w = 0.35 + (0.2 if mutual else 0) + min(shared, 2) * 0.15 + min(sim.get((a, b), 0) * 1.2, 0.35)
        e["weight"] = round(min(w, 1.0), 3)
        e["similarity"] = round(sim.get((a, b), 0), 3)
        e["shared_reels"] = shared

    adj = defaultdict(dict)
    for (a, b), e in edges.items():
        adj[a][b] = adj[b][a] = e["weight"]
    pr = pagerank(list(ids), adj)
    degree = {i: len(adj.get(i, {})) for i in ids}

    # ---- engagement -> interest
    def engagement(i):
        a = act.get(i, {})
        return (min(a.get("opens", 0), 1) * 1.0 + math.log1p(a.get("opens", 0)) * 0.4 +
                (1.5 if a.get("watched") else 0) + math.log1p(a.get("views", 0)) * 0.6)

    eng = {i: engagement(i) for i in ids}
    total_eng = sum(eng.values())
    type_eng = Counter()
    for i in ids:
        type_eng[notes[i]["type"]] += eng[i]
    interest_raw = {}
    for i in ids:
        if total_eng <= 0:
            interest_raw[i] = 0.0
            continue
        num = sum(sim.get((i, j), 0) * e for j, e in eng.items() if j != i and e > 0)
        den = sum(e for j, e in eng.items() if j != i and e > 0) or 1
        affinity = type_eng[notes[i]["type"]] / total_eng
        interest_raw[i] = num / den + 0.15 * affinity
    interest = percentile(interest_raw) if total_eng > 0 else {i: 0.5 for i in ids}
    connectivity = percentile({i: pr[i] for i in ids})

    # ---- market hype: measured (GitHub stars, HN points) blended with the assessed `hype:` field
    hype_measured = {}
    for i in ids:
        e = enr.get(i, {})
        s = 0.0
        if e.get("stars"):
            s = max(s, min(math.log10(e["stars"] + 1) / 5.0, 1.0))  # 100k stars -> 1.0
        if e.get("hn_points"):
            s = max(s, min(math.log10(e["hn_points"] + 1) / 3.7, 1.0))  # ~5k points -> 1.0
        if e:
            hype_measured[i] = s

    nodes = []
    for i, n in notes.items():
        fm = n["fm"]
        codes = [c for c in (fm.get("reels") or []) if isinstance(c, str)]
        rs = [reels[c] for c in codes if c in reels]
        prios = [r["priority"] for r in rs if r.get("priority")]
        value = fm.get("value") if isinstance(fm.get("value"), int) else (max(prios) if prios else 3)
        value_n = (min(max(value, 1), 5) - 1) / 4
        assessed = fm.get("hype") if isinstance(fm.get("hype"), int) else None
        parts = []
        if assessed is not None:
            parts.append((min(max(assessed, 1), 5) - 1) / 4)
        if i in hype_measured:
            parts.append(hype_measured[i])
        hype = sum(parts) / len(parts) if parts else 0.4
        a = act.get(i, {})
        watched = bool(a.get("watched", fm.get("watched") is True))
        raw = 0.35 * value_n + 0.20 * hype + 0.25 * interest[i] + 0.20 * connectivity[i]
        score = round(100 * raw * (0.55 if watched else 1.0))
        added = min((r["saved_at"] for r in rs if r.get("saved_at")), default="") or \
            time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(n["mtime"]))
        similar = sorted(((sim.get((i, j), 0), j) for j in ids if j != i), reverse=True)[:5]
        body = n["body"]
        first_para = next((p for p in body.split("\n\n") if p.strip() and not p.startswith("**")), "")
        nodes.append({
            "id": i, "type": n["type"], "path": n["path"],
            "excerpt": plain(first_para)[:260],
            "reels": codes,
            "reel": rs[0]["code"] if rs else None,
            "added": added,
            "state": "watched" if watched else ("opened" if a.get("opens") else "new"),
            "opens": a.get("opens", 0), "views": a.get("views", 0),
            "watch_seconds": round(a.get("watch_seconds", 0)),
            "first_opened": a.get("first_opened"), "last_opened": a.get("last_opened"),
            "watched_at": a.get("watched_at"),
            "degree": degree[i],
            "score": score,
            "score_parts": {"value": round(value_n, 3), "hype": round(hype, 3),
                            "interest": round(interest[i], 3), "connectivity": round(connectivity[i], 3)},
            "hype_sources": {k: v for k, v in enr.get(i, {}).items() if k in ("stars", "repo", "hn_points", "hn_top")},
            "similar": [{"id": j, "score": round(s, 3)} for s, j in similar if s > 0.03],
            "interest_match": round(interest_raw[i], 3),
            "review": fm.get("review"),
            "generated_by": fm.get("generated_by"),
            "remark": fm.get("remark") if isinstance(fm.get("remark"), str) and fm.get("remark").strip() else None,
        })
    return {"nodes": nodes, "edges": list(edges.values()), "reels": reels,
            "relations": RELATIONS, "generated_at": now_iso()}


def note_payload(vault: Path, node_id: str):
    notes = load_notes(vault)
    n = notes.get(node_id)
    if not n:
        return None
    return {"id": node_id, "type": n["type"], "path": n["path"], "frontmatter": n["fm"],
            "markdown": n["body"]}


# ---------------------------------------------------------------- activity
def record(vault: Path, node_id: str, event: str, **kw):
    activity, _ = stores(vault)
    path = None
    for folder in FOLDERS:
        p = vault / folder / f"{node_id}.md"
        if p.exists():
            path = p
    if not path:
        return None

    def fn(data):
        a = data.setdefault("nodes", {}).setdefault(node_id, {})
        t = now_iso()
        if event == "open":
            a["opens"] = a.get("opens", 0) + 1
            a.setdefault("first_opened", t)
            a["last_opened"] = t
        elif event == "view":  # the Reel played in the panel for a while
            a["views"] = a.get("views", 0) + 1
            a["watch_seconds"] = a.get("watch_seconds", 0) + float(kw.get("seconds", 0))
        elif event == "watched":
            a["watched"] = bool(kw.get("value"))
            a["watched_at"] = t if a["watched"] else None
        return a

    a = activity.update(fn)
    if event == "watched":  # mirror to frontmatter so Obsidian (graph groups, Bases) sees it
        set_frontmatter_key(path, "watched", bool(kw.get("value")))
    return a


# ---------------------------------------------------------------- enrichment
GH = re.compile(r"github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)")


def _get_json(url, headers=None, timeout=12):
    req = urllib.request.Request(url, headers={"User-Agent": "brain-map/0.1", **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


def enrich(vault: Path, max_age_h=24, log=print, github_token=None):
    """Market signals per node: stars of the first GitHub repo it links, and Hacker News
    points for its name over the last 12 months. Cached; refreshed at most daily."""
    notes = load_notes(vault)
    _, enrichment = stores(vault)
    cur = enrichment.read().get("nodes", {})
    since = int(time.time() - 365 * 86400)
    changed = 0
    for i, n in notes.items():
        old = cur.get(i, {})
        if old.get("fetched_at", 0) > time.time() - max_age_h * 3600:
            continue
        rec = {"fetched_at": time.time()}
        m = GH.search(n["body"])
        if m:
            owner, repo = m.group(1), m.group(2).removesuffix(".git").rstrip(".")
            try:
                h = {"Authorization": f"Bearer {github_token}"} if github_token else {}
                j = _get_json(f"https://api.github.com/repos/{owner}/{repo}", h)
                rec["stars"], rec["repo"] = j.get("stargazers_count", 0), f"{owner}/{repo}"
            except Exception as e:  # noqa: BLE001
                rec["repo_error"] = str(e)[:80]
        try:
            q = urllib.parse.quote(f'"{i}"')
            j = _get_json(f"https://hn.algolia.com/api/v1/search?query={q}&tags=story"
                          f"&numericFilters=created_at_i>{since}&hitsPerPage=20")
            hits = j.get("hits", [])
            rec["hn_points"] = sum(h.get("points") or 0 for h in hits)
            if hits:
                top = max(hits, key=lambda h: h.get("points") or 0)
                rec["hn_top"] = {"title": top.get("title"), "points": top.get("points"),
                                 "id": top.get("objectID")}
        except Exception as e:  # noqa: BLE001
            rec["hn_error"] = str(e)[:80]
        enrichment.update(lambda d, i=i, rec=rec: d.setdefault("nodes", {}).__setitem__(i, rec))
        changed += 1
        time.sleep(0.4)
    if changed:
        log(f"enrich: refreshed {changed} nodes")
    return changed
