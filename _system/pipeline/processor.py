"""processor.py - the automatic AI pass: one extracted Reel -> Reel analysis + idea nodes.

Three stages. Each tries the owner's enabled providers in the order set in Settings (llm.chain_for),
skipping any whose daily quota is used up, so one exhausted free tier never stalls the pass:
  1 understand  vision providers. Gemini watches the clip itself (video + audio, from the temporary
                processing cache) with the contact sheet, transcript, OCR and caption; the others get
                the contact sheet and a few frames. Returns the analysis, the claims worth checking
                and candidate nodes.
  2 verify      research.gather (Groq web search, GitHub READMEs, Wikipedia), then any text
                provider judges each claim against those documents only.
  3 write       text providers write the Reel sections and each idea note in the house style,
                given the guide, a reference note and the full text of notes they may merge into.
Then deterministic code writes the files, links both ways, rebuilds the digest and runs QA:
links not backed by evidence or verification are unlinked, banned phrasings are flagged, and every
auto-written Reel is marked `review: pending` so Home asks you to skim it.
"""
from __future__ import annotations

import json
import re
import time
import urllib.request
from datetime import date
from pathlib import Path

import graph
import llm
import research

ROOT = Path(__file__).resolve().parent
MAX_INLINE = 14 * 1024 * 1024

HOUSE_RULES = """You maintain an AI engineer's technical second brain built from Instagram Reels they saved.
The owner works on an Apple Silicon Mac (no NVIDIA GPU) and is not a content creator: ignore hooks,
virality and engagement. Value = technical novelty, learning value, implementation potential.

Evidence rules:
- Never invent commands, code, URLs, versions, numbers or API names. If something is not clearly in
  the transcript, caption, OCR or frames (or in the verification report), write "not stated" or "unreadable".
- On-screen names, handles, package names and URLs must be read from the frames; OCR garbles them.
- Tag every claim in the Reel analysis: [said] (spoken, with m:ss), [shown] (on screen, m:ss),
  [claimed] (asserted, unverified), [verified: URL] (only URLs from the verification report),
  [inferred] (your reasoning), [unclear].
- Speech may be song lyrics or music; say so when it is.
- Some sources are image posts (one image or a carousel of slides) instead of videos. For those, cite
  (slide N) where a video would use m:ss, and read every slide: the text on the slides is the content.
- Sensitive topics (cheating tools, jammers, surveillance): neutral, flag the legal/ethical issue, no how-to.
  Health claims: separate anecdote from evidence."""

NODE_STYLE = """Idea notes are the product: one idea, tool, technique, concept or experiment per note.
Write for one smart friend, in flowing plain sentences: what it is, how it works, why it is built that
way, how to get and use it. Short paragraphs first; numbered steps only for a real sequence; bullets only
for lists of links or follow-ups. Define jargon briefly. Connect ideas with "so", "because", "which is why".
150-350 words (shorter is fine for a small idea). No hype words, no filler, no restating the caption.
Plain words: write "cheap boards" not "commodity microcontrollers", "signals bouncing around the room" not
"multipath reflections". When a technical term matters, use it once and say what it means in a few words.
Specifics are the value: keep every concrete number, model name, size, speed, price, hardware requirement and
licence that the evidence or the sources give (e.g. "a 397-billion-parameter model on a 48 GB MacBook at about
4.4 tokens a second"). Say what the catch is or what failed when the sources say so: README sections on limitations, benchmarks and
experiments that did not work are the most valuable part. Claims found only in press or blog posts, not in the
repo or docs, say so ("press reports, unverified"). A vague note is a bad note.
Related links are by meaning (a shared concept, an alternative, something it is built on or makes possible),
never just because two things appeared in the same Reel.
Names: use the official name and casing from the repo or product page ("LingBot-Map", not "Lingbot-Map").
NEVER write "the Reel", "the video", "the creator", "the speaker", timestamps or evidence tags in an idea note.
Mark anything not verified "(unverified)" and call hype hype. Say whether it runs on an Apple Silicon Mac.
Do not copy long install commands; link the README instead.

Exact format of an idea note body (no frontmatter, no H1, bold labels, omit sections with nothing real):
<1-2 opening paragraphs, no heading>

**How it works**
<explanation>

**What you need**        (Ideas notes use **Try it** instead, with a small concrete experiment)
<hardware, cost, Mac compatibility, licence catches>

**Get it**
- [Name](https://real-url): one line on what is there.

**Follow up**
- <question worth chasing>

**Related** [[Note A]] · [[Note B]]

Folders: Concepts (ideas/principles), Tools (software, models, products, resources), Techniques
(reusable methods/patterns), Ideas (experiments for the owner to try). Note names are the plain name
of the idea, Title Case or the product's own casing, no punctuation beyond what the name needs."""

RELATION_HELP = """Typed, directed relations from a new note to existing or new notes (use only exact note names):
implements (tool -> concept it makes real), enables (tool/technique -> a use case it makes possible),
uses (x -> something it is built on), applies (technique/idea -> principle it applies),
part_of (x -> a bigger whole), alternative_to (x <-> a competing option)."""

S_UNDERSTAND = {
    "type": "object",
    "properties": {
        "title": {"type": "string"},
        "topics": {"type": "array", "items": {"type": "string"}},
        "priority": {"type": "integer"},
        "music_only": {"type": "boolean"},
        "summary": {"type": "string"},
        "extracted": {"type": "array", "items": {"type": "string"}},
        "on_screen_names": {"type": "array", "items": {"type": "string"}},
        "claims": {"type": "array", "items": {"type": "string"}},
        "candidate_nodes": {"type": "array", "items": {"type": "object", "properties": {
            "name": {"type": "string"}, "folder": {"type": "string"},
            "action": {"type": "string"}, "merge_into": {"type": "string"}, "why": {"type": "string"},
            "search_hint": {"type": "string"}},
            "required": ["name", "folder", "action"]}},
    },
    "required": ["title", "topics", "priority", "summary", "extracted", "claims", "candidate_nodes"],
}

S_WRITE = {
    "type": "object",
    "properties": {
        "key_points": {"type": "array", "items": {"type": "string"}},
        "extracted": {"type": "array", "items": {"type": "string"}},
        "interpretation": {"type": "string"},
        "verification": {"type": "array", "items": {"type": "string"}},
        "related": {"type": "array", "items": {"type": "string"}},
        "new_nodes": {"type": "array", "items": {"type": "object", "properties": {
            "name": {"type": "string"}, "folder": {"type": "string"}, "body": {"type": "string"},
            "value": {"type": "integer"}, "hype": {"type": "integer"},
            "relations": {"type": "object", "properties": {k: {"type": "array", "items": {"type": "string"}}
                                                            for k in ("implements", "enables", "uses", "applies",
                                                                      "part_of", "alternative_to")}}},
            "required": ["name", "folder", "body"]}},
        "merges": {"type": "array", "items": {"type": "object", "properties": {
            "target": {"type": "string"}, "paragraph": {"type": "string"},
            "add_related": {"type": "array", "items": {"type": "string"}}},
            "required": ["target", "paragraph"]}},
    },
    "required": ["key_points", "extracted", "interpretation", "verification", "related", "new_nodes"],
}


# ---------------------------------------------------------------- evidence
def load_evidence(vault: Path, code: str, cfg: dict | None = None) -> dict:
    ev = vault / "_evidence" / code
    meta = json.loads((ev / "meta.json").read_text())
    tr = json.loads((ev / "transcript.json").read_text())
    ocr = json.loads((ev / "ocr.json").read_text())
    frames = sorted((ev / "frames").glob("f*.jpg"))
    post = meta.get("media") == "post"
    lines = [f"[{'slide ' + str(s['slide']) + ' ' if s.get('slide') else ''}"
             f"{int(s['start']) // 60}:{int(s['start']) % 60:02d}] {s['text']}" for s in tr.get("segments", [])]
    if post:
        ocr_lines = []
        for o in ocr:
            where = f"slide {o.get('slide')}" + (f" video t={o['t']}s" if o.get("video") and o.get("t") else "")
            txt = (o.get("ocr") or "").strip()
            alt = (o.get("alt") or "").strip()
            if txt or alt:
                txt = txt.replace("\n", "\n        ")
                ocr_lines.append(f"{where} ({o['file']}):" + (f"\n  text: {txt}" if txt else "")
                                 + (f"\n  alt text from Instagram: {alt}" if alt else ""))
    else:
        ocr_lines = [f"{o['file']} (t={o['t']}s): {o['ocr'].strip()}" for o in ocr if (o.get("ocr") or "").strip()]
    return {"meta": meta, "transcript": "\n".join(lines) or "(no speech)", "language": tr.get("language"),
            "transcript_note": tr.get("note"), "ocr": "\n".join(ocr_lines) or "(no on-screen text)",
            "frames": frames, "sheet": ev / "contact_sheet.jpg", "video": clip_for(cfg, ev, code),
            "duration": meta.get("duration_s"), "post": post,
            "url": meta.get("source_url") if str(meta.get("source_url", "")).startswith("https://")
            else f"https://www.instagram.com/{'p' if post else 'reel'}/{code}/"}


def clip_for(cfg, ev: Path, code: str) -> Path:
    """The clip Gemini watches: the temporary processing copy, else an old in-vault preview."""
    if cfg:
        import extract
        tmp = extract.processing_copy(cfg, code)
        if tmp.exists():
            return tmp
    return ev / "preview.mp4"


def node_index(vault: Path, limit=None) -> str:
    g = graph.build(vault)
    nodes = sorted(g["nodes"], key=lambda n: -n["degree"])
    if limit:
        nodes = nodes[:limit]
    return "\n".join(f"- {n['id']} ({n['type']}): {n['excerpt'][:110]}" for n in nodes)


def _cap(text: str, cap) -> str:
    if not cap or len(text) <= cap:
        return text
    return text[:cap].rsplit("\n", 1)[0] + f"\n[... {len(text) - cap} more characters not shown ...]"


def evidence_block(e: dict, code: str, cap=None) -> str:
    m = e["meta"]
    e = {**e, "transcript": _cap(e["transcript"], cap), "ocr": _cap(e["ocr"], cap)}
    if e.get("post"):
        return (f"IMAGE POST {code} · creator: {m.get('creator')} · posted {m.get('upload_date')} · "
                f"{m.get('slides')} slide(s){' (some slides could not be read)' if m.get('warnings') else ''}\n"
                f"URL: {e['url']}\n\nCAPTION:\n{m.get('caption') or '(none)'}\n\n"
                f"SPEECH (only from video slides, Whisper{'; ' + e['transcript_note'] if e['transcript_note'] else ''}):\n"
                f"{e['transcript']}\n\nTEXT PER SLIDE (OCR is machine-read and may be garbled; the slide images are "
                f"ground truth):\n{e['ocr']}")
    return (f"REEL {code} · creator: {m.get('creator')} · posted {m.get('upload_date')} · {e['duration']} s\n"
            f"URL: {e.get('url') or f'https://www.instagram.com/reel/{code}/'}\n\n"
            f"CAPTION:\n{m.get('caption') or '(none)'}\n\n"
            f"TRANSCRIPT (Whisper, language={e['language']}{'; ' + e['transcript_note'] if e['transcript_note'] else ''}):\n"
            f"{e['transcript']}\n\nOCR PER FRAME (machine-read, may be garbled; frames are ground truth):\n{e['ocr']}")


# ---------------------------------------------------------------- stages
def understand_prompt(e, code, task, nodes, cap=None):
    return (f"{HOUSE_RULES}\n\nTASK 1 of 3: {task}.\n\n{evidence_block(e, code, cap)}\n\n"
              f"EXISTING IDEA NOTES (name (type): gist):\n{nodes}\n\n"
              "Return JSON:\n- title: a specific human title for the Reel note\n"
              "- topics: 3-6 lowercase-hyphenated topics\n- priority 1-5 (5 directly usable / strong new technique, "
              "4 worth trying soon, 3 useful reference, 2 minor, 1 no technical content)\n"
              "- music_only: true if the audio is only music/lyrics\n"
              "- summary: 3-5 sentences, what is actually taught or shown\n"
              "- extracted: one string per concept/tool/model/repo/URL/command/step, each with a tag and (m:ss)\n"
              "- on_screen_names: exact names, handles, packages and URLs you can read in the frames\n"
              "- claims: the 2-8 factual claims most worth checking on the web, each precise and searchable\n"
              "- candidate_nodes: be complete. One node for EVERY distinct tool, repo, product, model or resource that is "
              "named and explained (a Reel listing five repos yields five Tools nodes), plus one for each reusable "
              "technique or concept that is actually explained, plus an Ideas node only if a concrete experiment for the "
              "owner follows. When a tool rests on a general technique or concept that is worth knowing on its own (a "
              "code-search app built on embeddings -> a Concepts note on embedding search; a photo editor that relights "
              "faces with a depth model -> a Techniques note on depth-based relighting), add that general note too, or "
              "merge into an existing one that covers it, and lead with the reusable idea. "
              "Skip only names mentioned in passing with no explanation. action 'create' for something "
              "new, or 'merge' with merge_into = the exact existing note name when an existing note already covers it. "
              "Folder is one of Concepts, Tools, Techniques, Ideas. search_hint = the repo as owner/name or the official "
              "site exactly as read on screen, if visible. Every Reel yields at least one node unless priority is 1.")

def understand(cfg, vault, code, e, log):
    task = ("read every slide of this Instagram image post (an overview sheet comes first, then every slide in order "
            "from slide 1) and analyse it as you would a Reel" if e.get("post") else "watch this Reel and analyse it")
    full = understand_prompt(e, code, task, node_index(vault))
    imgs = [p for p in [e["sheet"]] if p.exists()] + pick_frames(e["frames"], 6 if e.get("post") else 3)

    def gem(model):
        def run():
            parts = [{"text": full}]
            if e.get("post"):  # every slide at full size, in order; the sheet goes first as an overview
                for f in pick_frames(e["frames"], 16):
                    parts.insert(len(parts) - 1, llm.gemini_part(f))
            if e["video"] and e["video"].exists():
                parts.insert(0, llm.gemini_part(e["video"]) if e["video"].stat().st_size < MAX_INLINE
                             else llm.gemini_upload(cfg["gemini_key"], e["video"]))
            if e["sheet"].exists():
                parts.insert(0, llm.gemini_part(e["sheet"]))
            return llm.gemini_generate(cfg["gemini_key"], model, parts, schema=S_UNDERSTAND, temperature=0.3)
        return run

    def chat(pid, model):
        spec = llm.REGISTRY[pid]
        small = spec.get("max_chars", 10 ** 9) < 30000  # Groq: tokens-per-minute caps reject big requests (413)
        text = understand_prompt(e, code, task, node_index(vault, limit=20), cap=5000) if small else full

        def run():
            try:
                return llm.openai_chat(pid, cfg[f"{pid}_key"], model, text, images=imgs[:spec.get("max_images", 4)],
                                       schema=S_UNDERSTAND, temperature=0.3)
            except llm.LLMError as ex:
                if ex.status != 413:
                    raise
                log(f"understand: {pid} said the request is too large, retrying smaller")
                tiny = understand_prompt(e, code, task, node_index(vault, limit=8), cap=1800)
                return llm.openai_chat(pid, cfg[f"{pid}_key"], model, tiny, images=imgs[:1], schema=S_UNDERSTAND,
                                       temperature=0.3, max_tokens=4000)
        return run

    attempts, skipped = [], 0
    for p in llm.chain_for(cfg, "vision"):
        if p["skip"]:
            log(f"understand: {p['id']} skipped, {p['skip']}")
            skipped += 1
            continue
        attempts.append((p["id"], gem(p["model"]) if p["id"] == "gemini" else chat(p["id"], p["model"])))
    return run_chain(attempts, "understand", log, skipped)


def verify(cfg, und, e, log):
    """Gather sources (Groq web search, GitHub READMEs, Wikipedia), then judge each claim against them."""
    claims = und.get("claims") or []
    try:
        res = research.gather(cfg, und, e, log)
    except Exception as ex:  # noqa: BLE001
        log(f"research failed: {ex}")
        res = {"web_report": "", "web": [], "docs": []}
    docs, web = res["docs"], res["web"]
    sources, seen = [], set()
    for d in docs + web:
        if d.get("url") and d["url"] not in seen:
            seen.add(d["url"])
            sources.append({"url": d["url"], "title": d.get("title") or d["url"]})
    out = {"report": "", "sources": sources, "docs": docs, "web_report": res["web_report"], "model": None}
    if not claims or not (docs or res["web_report"]):
        return out
    doc_text = "\n\n".join(f"=== {d['title']} <{d['url']}> ===\n{d['text']}" for d in docs)[:60000]
    prompt = ("Judge each claim from a short technical video or image post using ONLY the documents below (README files, Wikipedia, "
              "and a web-search report with its own citations). For each claim: VERIFIED / PARTLY / CONTRADICTED / "
              "UNCLEAR, one plain sentence on what the source says (keep exact numbers), and the URL of the document "
              "you relied on (only URLs that appear below). Then list each tool's official link from the documents. "
              "Do not use outside knowledge; if the documents do not settle a claim, say UNCLEAR.\n\n"
              "CLAIMS:\n" + "\n".join(f"{i + 1}. {c}" for i, c in enumerate(claims[:10])) +
              f"\n\nWEB SEARCH REPORT:\n{res['web_report'] or '(none)'}\n\nDOCUMENTS:\n{doc_text or '(none)'}\n\n"
              "WEB PAGES FOUND:\n" + "\n".join(f"- {w['title']}: {w['url']}" for w in web[:16]))
    for p in llm.chain_for(cfg, "text"):
        name = p["id"]
        if p["skip"]:
            log(f"verify: {name} skipped, {p['skip']}")
            continue
        try:
            text, meta = llm.call_text(cfg, name, p["model"], prompt, temperature=0.1, max_tokens=4000)
            out.update(report=text.strip(), model=meta.get("model"))
            log(f"verify: {meta.get('model')} ok")
            break
        except llm.LLMError as ex:
            log(f"verify: {name} failed: {str(ex)[:200]}")
    return out



S_REEL = {**S_WRITE, "properties": {k: v for k, v in S_WRITE["properties"].items() if k != "new_nodes"},
          "required": ["key_points", "extracted", "interpretation", "verification", "related"]}
S_NODE = S_WRITE["properties"]["new_nodes"]["items"]

# hand-written notes to copy tone from; the last name in each list ships in the public demo vault
REFERENCES = {"Tools": ["Openjutsu", "Anime.js", "ComfyUI", "Obsidian"],
              "Concepts": ["Planning fallacy", "Video character swap", "Choice friction", "Zettelkasten"],
              "Techniques": ["Reference class forecasting", "Thin app over a ComfyUI workflow", "Feynman technique"],
              "Ideas": ["Estimate log for engineering tasks", "Friction audit for deep work", "Weekly review of saved ideas"]}


def reference_note(notes, folder, code):
    """A hand-written note of the same type to copy tone from (never one built from this Reel).
    Falls back to any human-written note in that folder (no generated_by), then in any folder."""
    for name in REFERENCES.get(folder, []) + REFERENCES["Tools"]:
        n = notes.get(name)
        if n and code not in (n["fm"].get("reels") or []):
            return name, n["body"]
    for same in (True, False):
        for name, n in notes.items():
            if (not same or n["folder"] == folder) and not n["fm"].get("generated_by") \
                    and code not in (n["fm"].get("reels") or []) and len(n["body"]) > 400:
                return name, n["body"]
    return None, ""


def docs_for(name, ver, limit=14000):
    """Research documents about this node first (by name), then the rest, within a budget."""
    key = research.norm(name)
    docs = ver.get("docs") or []
    mine = [d for d in docs if key and (key in research.norm(d.get("title", "")) or key in research.norm(d.get("url", ""))
                                        or key in research.norm(d.get("text", "")[:400]))]
    rest = [d for d in docs if d not in mine]
    out, used = [], 0
    for d in mine + rest:
        chunk = f"=== {d['title']} <{d['url']}> ===\n{d['text']}"
        cap = 7000 if d in mine else 1200
        chunk = chunk[:cap]
        if used + len(chunk) > limit:
            break
        out.append(chunk)
        used += len(chunk)
    return "\n\n".join(out) or "(no documents)"


def common_context(cfg, vault, code, e, und, ver):
    src_list = "\n".join(f"- {s['title']}: {s['url']}" for s in ver.get("sources", [])) or "(none)"
    return (f"{evidence_block(e, code)}\n\nANALYSIS FROM TASK 1:\n{json.dumps(und, ensure_ascii=False, indent=1)}\n\n"
            f"VERIFICATION REPORT:\n{ver.get('report') or ver.get('web_report') or '(verification unavailable: mark claims (unverified))'}\n\n"
            f"CITABLE URLS (the ONLY web URLs you may link, besides URLs visible in the evidence):\n{src_list}\n\n"
            f"EXISTING IDEA NOTES:\n{node_index(vault)}")


def chain(cfg, prompt, schema, stage, log, max_tokens):
    attempts, skipped = [], 0
    for p in llm.chain_for(cfg, "text"):
        if p["skip"]:
            log(f"{stage}: {p['id']} skipped, {p['skip']}")
            skipped += 1
            continue
        attempts.append((p["id"], lambda pid=p["id"], model=p["model"]: llm.call_text(
            cfg, pid, model, prompt, schema=schema, temperature=0.5, max_tokens=max_tokens)))
    return run_chain(attempts, stage, log, skipped)


def write_node(cfg, vault, code, e, und, ver, cand, batch, ctx, log):
    notes = graph.load_notes(vault)
    folder = cand.get("folder") if cand.get("folder") in graph.FOLDERS else "Concepts"
    ref_name, ref_text = reference_note(notes, folder, code)
    prompt = (f"{HOUSE_RULES}\n\n{NODE_STYLE}\n\n{RELATION_HELP}\n\nTASK: write ONE idea note: \"{cand.get('name')}\" "
              f"in {folder}/ ({cand.get('why') or ''}).\n\n{ctx}\n\nOTHER NOTES BEING CREATED FROM THIS REEL (you may link "
              f"and relate to them): {', '.join(b for b in batch if b != cand.get('name')) or 'none'}\n\n"
              f"SOURCES ABOUT THIS AND RELATED THINGS (README files and pages; use their facts and numbers, cite their URLs):\n"
              f"{docs_for(cand.get('name', ''), ver)}\n\n"
              f"REFERENCE NOTE \"{ref_name}\" (match this tone, depth and format exactly; do not copy its facts):\n{ref_text}\n\n"
              "Return JSON: name (keep the given name unless it is misspelled), folder, body (the note in the exact "
              "format, ending with the **Related** line; no Instagram link), value 1-5 (how useful for the owner), "
              "hype 1-5 (market attention right now), relations (typed lists of exact note names, existing or in this batch).")
    data, meta = chain(cfg, prompt, S_NODE, f"write {cand.get('name')}", log, 6000)
    data.setdefault("folder", folder)
    return data, meta


def write(cfg, vault, code, e, und, ver, log):
    notes = graph.load_notes(vault)
    cands = [c for c in und.get("candidate_nodes", []) if c.get("name")]
    creates = [c for c in cands if c.get("action") != "merge" or (c.get("merge_into") or "").strip() not in notes]
    merges = [c for c in cands if c not in creates]
    batch = [safe_name(c["name"]) for c in creates]
    ctx = common_context(cfg, vault, code, e, und, ver)
    merge_ctx = "\n\n".join(f"=== EXISTING NOTE: {c['merge_into']} ===\n{notes[c['merge_into'].strip()]['body']}"
                             for c in merges[:4])
    prompt = (f"{HOUSE_RULES}\n\n{NODE_STYLE}\n\nTASK: write the Reel-level parts for Reel {code}. The idea notes "
              f"themselves are written separately; these will exist: {', '.join(batch) or 'none'}.\n\n{ctx}\n\n"
              + (merge_ctx + "\n\n" if merge_ctx else "") +
              "Return JSON:\n"
              "- key_points: 3-5 one-line bullets (<= 25 words), each starting with a bold label: **Learned:**, "
              "**Idea:**, **Resource:**, **Try it:**, **Pattern:**, **Steal for this vault:**; the last one is "
              "**Verdict:** (verified / hype / needs CUDA / runs on the Mac / gated link). Link idea notes as [[Name]].\n"
              "- extracted: final evidence bullets with tags and (m:ss)\n"
              "- interpretation: 2-4 paragraphs: the reusable idea first, how it fits an AI engineer's work, what is "
              "missing, whether it runs on the Mac\n"
              "- verification: bullets like '<claim> [verified: URL]' / '[claimed]' / '[unclear]', plus what was not checked\n"
              "- related: exact names of idea notes (new or existing) this Reel relates to\n"
              "- merges: for each existing note above: target (exact name), paragraph = 2-5 new sentences woven in "
              "the same tone with only the NEW facts, add_related = names to add to its Related line.")
    out, meta = chain(cfg, prompt, S_REEL, "write reel", log, 8000)
    out["new_nodes"] = []
    for c in creates:
        try:
            node, _m = write_node(cfg, vault, code, e, und, ver, c, batch, ctx, log)
            node["name"] = node.get("name") or c["name"]
            out["new_nodes"].append(node)
        except llm.LLMError as ex:
            log(f"write {c['name']} failed: {str(ex)[:200]}")
    return out, meta


def run_chain(attempts, stage, log, skipped=0):
    if not attempts:
        raise llm.LLMError(f"{stage}: every enabled provider's daily quota is used up" if skipped else
                           "no API key configured (add one in Brain Map → Settings)")
    errors = []
    for name, fn in attempts:
        try:
            text, meta = fn()
            data = llm.parse_json(text)
            if not isinstance(data, dict):
                raise llm.LLMError("reply is not an object")
            log(f"{stage}: {meta.get('model')} ok")
            return data, meta
        except Exception as ex:  # noqa: BLE001
            errors.append(f"{name}: {str(ex)[:160]}")
            log(f"{stage}: {name} failed: {str(ex)[:300]}")
    raise llm.LLMError(f"{stage} failed on every provider: " + " | ".join(errors))


def pick_frames(frames, n):
    if len(frames) <= n:
        return list(frames)
    return [frames[round(i * (len(frames) - 1) / (n - 1))] for i in range(n)] if n > 1 else [frames[len(frames) // 2]]


def resolve(uri: str, timeout=8):
    """Follow a grounding redirect to the real page. Returns None if it does not resolve."""
    if not uri:
        return None
    try:
        req = urllib.request.Request(uri, method="GET", headers={"User-Agent": "Mozilla/5.0 brain-map"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            url = r.geturl()
            return url if r.status < 400 and "vertexaisearch" not in url else None
    except Exception:  # noqa: BLE001
        return None


# ---------------------------------------------------------------- writing files
URL_RE = re.compile(r"\[([^\]]+)\]\((https?://[^)\s]+)\)")
BANNED = re.compile(r"\b(the (reel|video|creator|speaker|clip)|in this (reel|video))\b", re.I)


def safe_name(s: str) -> str:
    s = re.sub(r'[\\/:*?"<>|#^\[\]]', "", s).strip()
    return re.sub(r"\s+", " ", s)[:80]


def qa_body(body: str, allowed_urls: set, evidence_text: str, warnings: list, name: str) -> str:
    def fix(m):
        url = m.group(2).rstrip(".,")
        base = url.split("#")[0].rstrip("/")
        ok = any(base.startswith(a.rstrip("/")) or a.rstrip("/").startswith(base) for a in allowed_urls) \
            or base.split("://", 1)[-1] in evidence_text
        if ok:
            return m.group(0)
        warnings.append(f"{name}: unlinked unverified URL {url}")
        return f"{m.group(1)} (link not verified)"
    body = URL_RE.sub(fix, body)
    if BANNED.search(body):
        warnings.append(f"{name}: mentions the video/creator ({BANNED.search(body).group(0)})")
    words = len(re.findall(r"\w+", body))
    if words < 90 or words > 450:
        warnings.append(f"{name}: {words} words (target 150-350)")
    body = re.sub(r"^#\s.*\n", "", body.strip() + "\n")  # no H1
    return body.strip() + "\n"


def related_line(body: str):
    m = re.search(r"^\*\*Related\*\*(.*)$", body, re.M)
    return m


def ensure_related(text: str, names):
    m = related_line(text)
    have = set(re.findall(r"\[\[([^\]|#]+)", m.group(1))) if m else set()
    add = [n for n in names if n not in have]
    if not add:
        return text
    chips = " · ".join(f"[[{n}]]" for n in add)
    if m:
        joiner = " · " if have else " "
        return text[:m.end()] + joiner + chips + text[m.end():]
    m2 = re.search(r"\n\[Instagram (reel|post) ↗\]", text)
    if m2:
        return text[:m2.start()] + f"\n**Related** {chips}\n" + text[m2.start():]
    return text.rstrip() + f"\n\n**Related** {chips}\n"


def add_reel_to_frontmatter(text: str, code: str) -> str:
    fm_end = text.find("\n---", 3) if text.startswith("---") else -1
    if fm_end < 0:
        return f'---\nreels: ["{code}"]\n---\n\n' + text
    fm = text[3:fm_end]
    m = re.search(r"^reels:\s*\[(.*)\]\s*$", fm, re.M)
    if m:
        if code in m.group(1):
            return text
        inner = m.group(1).strip()
        new = f'reels: [{inner + ", " if inner else ""}"{code}"]'
        fm = fm[:m.start()] + new + fm[m.end():]
    else:
        fm = fm.rstrip("\n") + f'\nreels: ["{code}"]\n'
    return "---" + fm + text[fm_end:]


def write_files(vault: Path, code: str, und: dict, out: dict, ver: dict, models: list, e: dict) -> dict:
    warnings, created, merged = [], [], []
    notes = graph.load_notes(vault)
    url = e.get("url") or f"https://www.instagram.com/reel/{code}/"
    allowed = {s["url"] for s in ver.get("sources", [])}
    ev_text = " ".join([e["meta"].get("caption") or "", e["transcript"], e["ocr"]]).lower()
    insta = f"[Instagram {'post' if e.get('post') else 'reel'} ↗]({url})"
    valid_folders = set(graph.FOLDERS)
    new_names = []
    for n in out.get("new_nodes", []) or []:
        name = safe_name(n.get("name", ""))
        folder = n.get("folder") if n.get("folder") in valid_folders else "Concepts"
        if not name or len(n.get("body", "")) < 80:
            continue
        if name in notes:  # model proposed creating something that exists: treat as a merge
            out.setdefault("merges", []).append({"target": name, "paragraph": n["body"].split("\n\n")[0],
                                                 "add_related": []})
            continue
        new_names.append((name, folder, n))
    known = set(notes) | {x[0] for x in new_names}

    def keep_links(text):  # links to notes that do not exist become plain words
        return graph.WIKILINK.sub(lambda m: m.group(0) if m.group(1).strip() in known
                                  else (m.group(2) or m.group(1)), text)

    model_tag = ", ".join(dict.fromkeys(models))
    for name, folder, n in new_names:
        body = qa_body(keep_links(n["body"]), allowed, ev_text, warnings, name)
        if insta not in body:
            body = body.rstrip() + f"\n\n{insta}\n"
        fm = [f'reels: ["{code}"]']
        for k in ("value", "hype"):
            if isinstance(n.get(k), int):
                fm.append(f"{k}: {min(max(n[k], 1), 5)}")
        for rel, targets in (n.get("relations") or {}).items():
            ts = [t for t in (targets or []) if t in known and t != name]
            if rel in graph.RELATIONS and ts:
                fm.append(f"{rel}: [" + ", ".join(json.dumps(f"[[{t}]]") for t in ts) + "]")
        fm += [f'generated_by: "{model_tag}"', "watched: false"]
        p = vault / folder / f"{name}.md"
        if p.exists():
            warnings.append(f"{name}: already existed, skipped")
            continue
        p.write_text("---\n" + "\n".join(fm) + "\n---\n\n" + body, encoding="utf-8")
        created.append(name)
    notes = graph.load_notes(vault)
    for mg in out.get("merges", []) or []:
        t = (mg.get("target") or "").strip()
        if t not in notes or not (mg.get("paragraph") or "").strip():
            continue
        p = vault / notes[t]["path"]
        text = p.read_text(encoding="utf-8")
        para = qa_body(keep_links(mg["paragraph"].strip()), allowed, ev_text, [], t).strip()
        m = related_line(text)
        m2 = re.search(r"\n\[Instagram (reel|post) ↗\]", text)
        cut = m.start() if m else (m2.start() if m2 else len(text))
        text = text[:cut].rstrip() + "\n\n" + para + "\n\n" + text[cut:].lstrip("\n")
        text = ensure_related(text, [r for r in mg.get("add_related") or [] if r in known and r != t])
        text = add_reel_to_frontmatter(text, code)
        if insta not in text:
            text = text.rstrip() + f"\n{insta}\n"
        p.write_text(text, encoding="utf-8")
        merged.append(t)
    two_way(vault, set(created) | set(merged))
    fill_reel_note(vault, code, und, out, ver, model_tag, known, warnings)
    return {"created": created, "merged": merged, "warnings": warnings}


def two_way(vault: Path, touched: set):
    notes = graph.load_notes(vault)
    for src in touched:
        if src not in notes:
            continue
        m = related_line(notes[src]["body"])
        targets = re.findall(r"\[\[([^\]|#]+)", m.group(1)) if m else []
        for tgt in targets:
            if tgt in notes and tgt != src:
                p = vault / notes[tgt]["path"]
                p.write_text(ensure_related(p.read_text(encoding="utf-8"), [src]), encoding="utf-8")


def fill_reel_note(vault, code, und, out, ver, model_tag, known, warnings):
    p = vault / "Reels" / f"{code}.md"
    t = p.read_text(encoding="utf-8")

    def links(s):
        return graph.WIKILINK.sub(lambda m: m.group(0) if m.group(1).strip() in known or
                                  m.group(1).startswith("Reels/") else (m.group(2) or m.group(1)), s)

    def bullets(xs):
        return "\n".join(f"- {links(x.lstrip('- ').strip())}" for x in xs if str(x).strip()) or "_none_"

    title = (und.get("title") or f"Reel {code}").replace('"', "'")
    sections = {
        "## Key points": bullets(out.get("key_points", [])),
        "## Extracted": bullets(out.get("extracted") or und.get("extracted", [])),
        "## Interpretation": links(out.get("interpretation", "").strip()) or "_none_",
        "## Verification": bullets(out.get("verification", [])) +
                           ("\n\n_Sources consulted:_\n" + "\n".join(f"- [{s['title'] or s['url']}]({s['url']})"
                                                                       for s in ver.get("sources", [])[:10])
                            if ver.get("sources") else ""),
        "## Related": " · ".join(f"[[{r}]]" for r in out.get("related", []) if r in known) or "_none_",
    }
    for head, body in sections.items():
        i = t.find(head)
        if i < 0:
            continue
        j = t.find("_pending_", i)
        nxt = t.find("\n## ", i + len(head))
        if j >= 0 and (nxt < 0 or j < nxt):
            t = t[:j] + body + t[j + len("_pending_"):]
    topics = ", ".join(re.sub(r"[^a-z0-9-]", "", x.lower().replace(" ", "-")) for x in und.get("topics", [])[:6])
    t = re.sub(r'^title: .*$', f'title: "{title}"', t, count=1, flags=re.M)
    t = re.sub(r'^aliases: .*$', f'aliases: ["{code}"]', t, count=1, flags=re.M)
    t = re.sub(r'^topics: .*$', f"topics: [{topics}]", t, count=1, flags=re.M)
    prio = und.get("priority") if isinstance(und.get("priority"), int) else 3
    t = re.sub(r'^priority:.*$', f"priority: {min(max(prio, 1), 5)}", t, count=1, flags=re.M)
    t = re.sub(r'^status: .*$', "status: processed", t, count=1, flags=re.M)
    t = t.replace("\npipeline:", f'\nreview: pending\ngenerated_by: "{model_tag}"\npipeline:', 1)
    if warnings:
        t = t.replace("\npipeline:", "\nqa: " + json.dumps(warnings[:8], ensure_ascii=False) + "\npipeline:", 1)
    t = re.sub(r"^# Reel .*$", f"# {title}", t, count=1, flags=re.M)
    t = re.sub(r"> \[!info\] Extracted, not yet read by Claude\n> .*\n",
               f"> [!success] Processed by the free-model pipeline ({model_tag}) on {date.today().isoformat()}\n"
               "> Review pending. Transcript and on-screen sections are machine output and were not edited.\n", t, count=1)
    p.write_text(t, encoding="utf-8")


# ---------------------------------------------------------------- entry point
def process_reel(cfg: dict, code: str, log=print, progress=None) -> dict:
    vault = Path(cfg["vault"])
    step = progress or (lambda s: None)
    t0 = time.time()
    e = load_evidence(vault, code, cfg)
    step("understand")
    und, m1 = understand(cfg, vault, code, e, log)
    step("verify")
    ver = verify(cfg, und, e, log)
    step("write")
    out, m2 = write(cfg, vault, code, e, und, ver, log)
    step("link")
    if cfg.get("debug_dir"):
        d = Path(cfg["debug_dir"])
        d.mkdir(parents=True, exist_ok=True)
        for k, v in (("understand", und), ("verify", {**ver, "docs": [{**x, "text": x["text"][:3000]} for x in ver.get("docs", [])]}),
                     ("write", out)):
            (d / f"{k}.json").write_text(json.dumps(v, indent=1, ensure_ascii=False, default=str))
    res = write_files(vault, code, und, out, ver, [m1.get("model", "?"), m2.get("model", "?")], e)
    try:
        import brain
        brain.write_digest(vault)
    except Exception as ex:  # noqa: BLE001
        log(f"digest failed: {ex}")
    res.update({"seconds": round(time.time() - t0, 1), "models": [m1.get("model"), ver.get("model"), m2.get("model")],
                "sources": len(ver.get("sources", []))})
    return res


if __name__ == "__main__":  # manual run: python processor.py CODE
    import sys
    sys.path.insert(0, str(ROOT))
    import brain
    print(json.dumps(process_reel(brain.load_cfg(), sys.argv[1]), indent=1))
