"""vaultops.py - changes the Brain Map makes to the vault, and the status model for Home.

remove_node / restore   archive a node (undoable), strip links to it, mark its Reels removed and
                        queue them to be unsaved on Instagram by the browser extension
queue_status            every Reel with its stage, for the Home tabs
flags                   problems worth your attention, each with a next step
"""
from __future__ import annotations

import json
import re
import shutil
import time
import uuid
from pathlib import Path

import graph

STEP_LABELS = {
    "download": "Downloading", "transcribe": "Transcribing", "frames": "Sampling frames",
    "ocr": "Reading text", "preview": "Making preview", "understand": "Watching the video",
    "verify": "Checking claims", "write": "Writing notes", "link": "Linking the map",
}


def find_note(vault: Path, node_id: str):
    for folder in graph.FOLDERS:
        p = vault / folder / f"{node_id}.md"
        if p.exists():
            return p
    return None


# ---------------------------------------------------------------- unsave queue
class UnsaveQueue:
    def __init__(self, base: Path):
        self.store = graph.JsonStore(base / "unsave.json", {"pending": [], "done": []})

    def add(self, code, node=None, url=None):
        def fn(d):
            if not any(x["code"] == code for x in d["pending"]):
                d["pending"].append({"code": code, "url": url or f"https://www.instagram.com/reel/{code}/",
                                     "node": node, "requested_at": graph.now_iso(), "attempts": 0})
        self.store.update(fn)

    def cancel(self, code):
        self.store.update(lambda d: d.__setitem__("pending", [x for x in d["pending"] if x["code"] != code]))

    def pending(self):
        return self.store.read()["pending"]

    def done(self, code, ok, error=None):
        def fn(d):
            item = next((x for x in d["pending"] if x["code"] == code), None)
            if not item:
                return
            if ok:
                d["pending"] = [x for x in d["pending"] if x["code"] != code]
                d["done"] = ([{**item, "done_at": graph.now_iso()}] + d["done"])[:200]
            else:
                item["attempts"] = item.get("attempts", 0) + 1
                item["error"] = (error or "")[:200]
        self.store.update(fn)


# ---------------------------------------------------------------- remove / restore
def _unlink_text(text: str, node_id: str) -> str:
    """Drop the node from Related chip lines; elsewhere keep the words but remove the link."""
    esc = re.escape(node_id)
    out = []
    for line in text.split("\n"):
        if line.startswith("**Related**"):
            line = re.sub(rf"\s*·?\s*\[\[{esc}(\|[^\]]*)?\]\]", "", line)
            line = re.sub(r"(\*\*Related\*\*)\s*·\s*", r"\1 ", line).rstrip()
            if line.strip() == "**Related**":
                continue
        else:
            line = re.sub(rf"\[\[{esc}\|([^\]]*)\]\]", r"\1", line)
            line = re.sub(rf"\[\[{esc}\]\]", node_id, line)
        out.append(line)
    return "\n".join(out)


def _set_reel_status(note: Path, status: str):
    t = note.read_text(encoding="utf-8")
    t2 = re.sub(r"^status:\s*\S+", f"status: {status}", t, count=1, flags=re.M)
    note.write_text(t2, encoding="utf-8")


def remove_node(vault: Path, base: Path, node_id: str, unsave: bool = True) -> dict:
    path = find_note(vault, node_id)
    if not path:
        raise FileNotFoundError(node_id)
    notes = graph.load_notes(vault)
    fm = notes[node_id]["fm"]
    codes = [c for c in (fm.get("reels") or []) if isinstance(c, str)]
    journal = {"id": uuid.uuid4().hex[:12], "node": node_id, "at": graph.now_iso(),
               "original": str(path.relative_to(vault)), "edits": [], "reels": [], "unsaved": []}
    # 1. strip links in other notes
    for other, n in notes.items():
        if other == node_id:
            continue
        p = vault / n["path"]
        before = p.read_text(encoding="utf-8")
        if f"[[{node_id}" not in before:
            continue
        after = _unlink_text(before, node_id)
        if after != before:
            journal["edits"].append({"path": n["path"], "before": before})
            p.write_text(after, encoding="utf-8")
    # 2. archive the note
    dest = vault / "_archive" / path.parent.name / path.name
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        dest = dest.with_name(f"{path.stem} ({int(time.time())}).md")
    shutil.move(str(path), dest)
    journal["archived"] = str(dest.relative_to(vault))
    # 3. Reels no other node uses: mark removed and queue the Instagram unsave
    still_used = set()
    for other, n in notes.items():
        if other != node_id:
            still_used.update(c for c in (n["fm"].get("reels") or []) if isinstance(c, str))
    q = UnsaveQueue(base)
    for code in codes:
        if code in still_used:
            continue
        note = vault / "Reels" / f"{code}.md"
        src = None
        if note.exists():
            src = re.search(r'^source_url:\s*"?(https://www\.instagram\.com/[^"\s]+)', note.read_text(encoding="utf-8"), re.M)
            prev = re.search(r"^status:\s*(\S+)", note.read_text(encoding="utf-8"), re.M)
            journal["reels"].append({"code": code, "before": prev.group(1) if prev else None})
            _set_reel_status(note, "removed")
        if unsave:
            q.add(code, node_id, src.group(1) if src else None)  # /p/ for posts
            journal["unsaved"].append(code)
    _journal(vault, lambda j: j.insert(0, journal))
    return {"undo": journal["id"], "reels_removed": [r["code"] for r in journal["reels"]],
            "unsave_queued": journal["unsaved"], "links_removed": len(journal["edits"]),
            "shared_reels_kept": [c for c in codes if c in still_used]}


def _drop_reel_from_note(text: str, code: str) -> str:
    """Take one Reel out of an idea note that other Reels still back: its code in `reels:` and its link line."""
    m = re.search(r"^reels:\s*\[(.*?)\]\s*$", text, re.M)
    if m:
        keep = [c.strip() for c in m.group(1).split(",") if c.strip() and c.strip().strip("\"'") != code]
        text = text[:m.start()] + f"reels: [{', '.join(keep)}]" + text[m.end():]
    esc = re.escape(code)
    return re.sub(rf"^\[Instagram (?:reel|post) ↗\]\(https://www\.instagram\.com/(?:reel|p)/{esc}/?\)\s*\n?", "", text,
                  flags=re.M)


def remove_reel(vault: Path, base: Path, code: str, get_state, set_state, unsave: bool = True) -> dict:
    """Remove a saved Reel/post completely: stop its job, archive the idea notes only it backs,
    take it out of notes it shares, mark its Reel note removed and queue the Instagram unsave.
    Everything is journalled, so restore() can undo it."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{5,}", code or ""):
        raise FileNotFoundError(code)
    note = vault / "Reels" / f"{code}.md"
    st = get_state(code)
    if not st and not note.exists():
        raise FileNotFoundError(code)
    journal = {"id": uuid.uuid4().hex[:12], "kind": "reel", "code": code, "at": graph.now_iso(),
               "state": dict(st) if st else None, "nodes": [], "edits": [], "reel_before": None, "unsaved": []}
    if note.exists():  # read before the nodes go: removing them marks the note too
        prev = re.search(r"^status:\s*(\S+)", note.read_text(encoding="utf-8"), re.M)
        journal["reel_before"] = prev.group(1) if prev else None
    notes = graph.load_notes(vault)
    removed_nodes = []
    for nid, n in notes.items():
        reels = [c for c in (n["fm"].get("reels") or []) if isinstance(c, str)]
        if code not in reels:
            continue
        if reels == [code]:  # only this Reel backs it: the node goes too (undoable on its own journal)
            sub = remove_node(vault, base, nid, unsave=False)
            journal["nodes"].append(sub["undo"])
            removed_nodes.append(nid)
        else:
            p = vault / n["path"]
            before = p.read_text(encoding="utf-8")
            after = _drop_reel_from_note(before, code)
            if after != before:
                journal["edits"].append({"path": n["path"], "before": before})
                p.write_text(after, encoding="utf-8")
    src = None
    if note.exists():
        text = note.read_text(encoding="utf-8")
        src = re.search(r'^source_url:\s*"?(https://www\.instagram\.com/[^"\s]+)', text, re.M)
        _set_reel_status(note, "removed")
    if st:  # the worker and the extension ignore it from now on
        set_state(code, status="removed", removed=True, step=None, ai=None, not_before=0)
    url = src.group(1) if src else (st or {}).get("url")
    if unsave:
        UnsaveQueue(base).add(code, None, url)
        journal["unsaved"].append(code)
    _journal(vault, lambda j: j.insert(0, journal))
    return {"undo": journal["id"], "code": code, "nodes_removed": removed_nodes,
            "notes_updated": [e["path"] for e in journal["edits"]], "unsave_queued": journal["unsaved"]}


def _journal(vault: Path, fn=None):
    p = vault / "_archive" / "journal.json"
    try:
        data = json.loads(p.read_text())
    except (OSError, ValueError):
        data = []
    if fn:
        fn(data)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(data[:100], indent=1, ensure_ascii=False))
    return data


def restore(vault: Path, base: Path, undo_id: str, set_state=None) -> dict:
    entries = _journal(vault)
    j = next((e for e in entries if e["id"] == undo_id), None)
    if not j:
        raise KeyError(undo_id)
    if j.get("kind") == "reel":
        for sub in reversed(j["nodes"]):  # each node journal saw the notes as the previous removal left them
            try:
                restore(vault, base, sub)
            except KeyError:
                pass
        for e in j["edits"]:
            (vault / e["path"]).write_text(e["before"], encoding="utf-8")
        note = vault / "Reels" / f"{j['code']}.md"
        if note.exists() and j.get("reel_before"):
            _set_reel_status(note, j["reel_before"])
        if j.get("state") and set_state:
            prev = dict(j["state"])
            prev.pop("code", None)
            prev["removed"] = False
            set_state(j["code"], **prev)
        q = UnsaveQueue(base)
        for code in j["unsaved"]:
            q.cancel(code)
        _journal(vault, lambda d: d.remove(next(e for e in d if e["id"] == undo_id)))
        return {"restored": j["code"]}
    src, dst = vault / j["archived"], vault / j["original"]
    if src.exists() and not dst.exists():
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), dst)
    for e in j["edits"]:
        (vault / e["path"]).write_text(e["before"], encoding="utf-8")
    for r in j["reels"]:
        note = vault / "Reels" / f"{r['code']}.md"
        if note.exists() and r["before"]:
            _set_reel_status(note, r["before"])
    q = UnsaveQueue(base)
    for code in j["unsaved"]:
        q.cancel(code)
    _journal(vault, lambda d: d.remove(next(e for e in d if e["id"] == undo_id)))
    return {"restored": j["node"], "still_unsaved": []}


# ---------------------------------------------------------------- status for Home
def queue_status(vault: Path, states: list, reels: dict) -> list:
    """One row per Reel, merging the worker's state files with the Reel notes."""
    rows = {}
    for s in states:
        code = s["code"]
        rows[code] = {"code": code, "worker": s.get("status"), "step": s.get("step"),
                      "queued_at": s.get("queued_at"), "started_at": s.get("started_at"),
                      "finished_at": s.get("finished_at"), "attempts": s.get("attempts", 0),
                      "error": s.get("error"), "source": s.get("source"), "kind": s.get("kind"),
                      "not_before": s.get("not_before") or 0,
                      "ai": s.get("ai"), "ai_error": s.get("ai_error"), "ai_step": s.get("ai_step"),
                      "ai_resume": s.get("ai_resume")}
    for code, r in reels.items():
        row = rows.setdefault(code, {"code": code, "worker": None})
        row.update({"title": r["title"], "note": r["status"], "saved_at": r["saved_at"],
                    "creator": r["creator"], "poster": r["poster"], "priority": r["priority"],
                    "review": r.get("review"), "generated_by": r.get("generated_by"),
                    "has_preview": r["has_preview"], "url": r["url"], "kind": "post" if row.get("kind") == "post" else r.get("kind")})
    out = []
    for row in rows.values():
        w, note = row.get("worker"), row.get("note")
        if w == "removed" or (row.get("note") == "removed" and w not in ("queued", "processing")):
            stage = "removed"
        elif w == "processing":
            stage = "live"
        elif w == "awaiting_media":
            stage = "live"
        elif w == "queued":
            stage = "live"
        elif row.get("ai") == "running":
            stage = "live"
        elif note == "failed" or w == "failed":
            stage = "failed"
        elif note == "extracted":
            stage = "waiting"
        elif note == "processed" and row.get("review") == "pending":
            stage = "review"
        elif note == "processed":
            stage = "done"
        elif note == "removed":
            stage = "removed"
        else:
            stage = "live" if w else "done"
        row["stage"] = stage
        step = row.get("ai_step") if row.get("ai") == "running" else row.get("step")
        wait = (row.get("not_before") or 0) - time.time()
        if w == "awaiting_media":
            row["step_label"] = "Waiting for Brave to read the post"
        elif w == "queued" and wait > 0:
            row["step_label"] = f"Retrying in {max(1, round(wait / 60))} min"
            row["step"] = None
        elif stage == "waiting" and row.get("ai") == "quota" and row.get("ai_resume"):
            row["step_label"] = f"Free quotas used up · resumes at {time.strftime('%H:%M', time.localtime(row['ai_resume']))}"
        else:
            row["step_label"] = STEP_LABELS.get(step or "", "Queued" if w == "queued" else "")
        out.append(row)
    out.sort(key=lambda r: r.get("saved_at") or r.get("queued_at") or "", reverse=True)
    return out


def _failure_advice(err: str):
    e = (err or "").lower()
    if "no video" in e:
        return ("Photo post", "This is an image post, not a Reel. Nothing to transcribe.",
                [{"label": "Open on Instagram", "action": "open_url"}, {"label": "Dismiss", "action": "dismiss"}])
    if "empty media" in e or "login" in e or "private" in e:
        return ("Login-only Reel", "Instagram only serves this to signed-in viewers, and the pipeline never "
                "signs in. Retry later (it sometimes opens up), or watch it and add a note by hand.",
                [{"label": "Retry", "action": "retry"}, {"label": "Open on Instagram", "action": "open_url"},
                 {"label": "Dismiss", "action": "dismiss"}])
    return ("Extraction failed", (err or "Unknown error")[:180],
            [{"label": "Retry", "action": "retry"}, {"label": "Dismiss", "action": "dismiss"}])


def flags(vault: Path, rows: list, g: dict, settings: dict, unsave_pending: list, dismissed: set) -> list:
    out = []

    def add(fid, level, title, detail, actions, target=None):
        if fid in dismissed:
            return
        out.append({"id": fid, "level": level, "title": title, "detail": detail,
                    "actions": actions, "target": target})

    for r in rows:
        if r["stage"] == "failed":
            title, detail, actions = _failure_advice(r.get("error") or "")
            add(f"failed:{r['code']}", "error", f"{title} · {r['code']}", detail, actions,
                {"code": r["code"], "url": r.get("url")})
        if r.get("ai_error") and r["stage"] == "waiting":
            add(f"ai:{r['code']}", "warn", f"AI pass failed · {r['code']}", r["ai_error"][:200],
                [{"label": "Try again", "action": "process"}, {"label": "Dismiss", "action": "dismiss"}],
                {"code": r["code"]})
    paused = [r for r in rows if r["stage"] == "waiting" and r.get("ai") == "quota" and r.get("ai_resume")]
    if paused:
        at = time.strftime("%H:%M", time.localtime(min(r["ai_resume"] for r in paused)))
        add("quota:" + time.strftime("%Y-%m-%d"), "info", f"Free AI quotas used up · {len(paused)} waiting",
            f"Every provider in Settings has used today's free quota. The AI pass picks these up again at {at}, "
            "when the first one resets. Add another provider's key in Settings to continue sooner.",
            [{"label": "Dismiss", "action": "dismiss"}], {})
    waiting = [r for r in rows if r["stage"] == "waiting" and r.get("ai") != "quota"]
    if waiting:
        if settings.get("providers"):
            add("waiting", "info", f"{len(waiting)} Reel{'s' * (len(waiting) != 1)} waiting for the AI pass",
                "They will be written up automatically. You can also start them now.",
                [{"label": "Process now", "action": "process_all"}])
        else:
            add("waiting", "warn", f"{len(waiting)} Reel{'s' * (len(waiting) != 1)} waiting for notes",
                "Add a free Gemini key in Settings so new saves become notes on their own, "
                "or say \"process my inbox\" in Claude Code.",
                [{"label": "Open settings", "action": "settings"}])
    review = [r for r in rows if r["stage"] == "review"]
    if review:
        add("review", "info", f"{len(review)} AI-written Reel{'s' * (len(review) != 1)} to skim",
            "Written by the free-model pipeline. Skim the new nodes, then mark them reviewed.",
            [{"label": "Show", "action": "tab:review"}])
    for n in g["nodes"]:
        if n["degree"] == 0:
            add(f"orphan:{n['id']}", "info", f"“{n['id']}” has no links",
                "An unconnected node is easy to forget. Link it to a related idea, or remove it.",
                [{"label": "Open", "action": "open_node"}, {"label": "Dismiss", "action": "dismiss"}],
                {"id": n["id"]})
    if unsave_pending:
        add("unsave", "info", f"{len(unsave_pending)} Reel{'s' * (len(unsave_pending) != 1)} to unsave on Instagram",
            "The Brave extension removes them from your Saved list the next time Brave is open.",
            [{"label": "Details", "action": "tab:removed"}])
    order = {"error": 0, "warn": 1, "info": 2}
    out.sort(key=lambda f: order[f["level"]])
    return out


def stats(g: dict) -> dict:
    by_type = {}
    for n in g["nodes"]:
        t = by_type.setdefault(n["type"], {"total": 0, "opened": 0, "watched": 0})
        t["total"] += 1
        t["opened"] += n["state"] in ("opened", "watched")
        t["watched"] += n["state"] == "watched"
    total = len(g["nodes"]) or 1
    opened = sum(v["opened"] for v in by_type.values())
    watched = sum(v["watched"] for v in by_type.values())
    top = sorted((n for n in g["nodes"] if n["state"] != "watched"), key=lambda n: -n["score"])[:5]
    recent = sorted((n for n in g["nodes"] if n.get("last_opened")), key=lambda n: n["last_opened"], reverse=True)[:6]
    return {"nodes": len(g["nodes"]), "edges": len(g["edges"]), "by_type": by_type,
            "explored": round(opened / total, 3), "mastered": round(watched / total, 3),
            "opened": opened, "watched": watched,
            "next_up": [{"id": n["id"], "score": n["score"], "type": n["type"]} for n in top],
            "recent": [{"id": n["id"], "at": n["last_opened"], "type": n["type"]} for n in recent]}
