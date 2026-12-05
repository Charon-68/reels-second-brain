"""research.py - gather real sources for the AI pass without paid search (stdlib only).

Google Search grounding is not available on Gemini's free tier, so verification gathers its own
evidence and the model judges claims against it:

  1. Groq web search: openai/gpt-oss-120b with the built-in `browser_search` tool searches and
     opens pages; the URLs it actually visited become citable sources.
  2. GitHub: every tool or repo named in the Reel is looked up (repo links found by the search
     first, then the GitHub search API) and its README is read. Primary source, real numbers.
  3. Wikipedia summaries for concepts.

Everything returned is plain text with its URL, so the writer can only cite pages that exist.
"""
from __future__ import annotations

import html
import json
import re
import urllib.error
import urllib.parse
import urllib.request

import llm

UA = {"User-Agent": "brain-map/0.4 (local research helper)"}
GH = "https://api.github.com"
REPO_URL = re.compile(r"https?://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)")
NOT_OWNERS = {"topics", "orgs", "features", "marketplace", "sponsors", "settings", "search", "collections", "about"}


def _get(url, headers=None, timeout=15, limit=400_000):
    req = urllib.request.Request(url, headers={**UA, **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(limit).decode("utf-8", errors="ignore"), r.geturl()


def _json(url, headers=None, timeout=15):
    text, _ = _get(url, headers, timeout)
    return json.loads(text)


def norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def clean_url(u: str) -> str:
    u = u.replace("‑", "-").replace("‐", "-").replace("–", "-")
    return u.rstrip(".,;:)]】").split("【")[0]


def repo_of(url: str):
    m = REPO_URL.match(clean_url(url))
    if not m or m.group(1).lower() in NOT_OWNERS:
        return None
    name = re.sub(r"\.git$", "", m.group(2))
    return f"{m.group(1)}/{name}"


def strip_markdown(md: str, limit=6000) -> str:
    md = re.sub(r"<!--.*?-->", "", md, flags=re.S)
    md = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", md)            # images / badges
    md = re.sub(r"\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)", "", md)  # linked badges
    md = re.sub(r"<img[^>]*>", "", md, flags=re.I)
    md = re.sub(r"</?(p|div|a|br|picture|source|h\d|b|i|em|strong|span|sup|sub|details|summary)[^>]*>", "", md, flags=re.I)
    md = html.unescape(md)
    md = re.sub(r"\n{3,}", "\n\n", md)
    return md.strip()[:limit]


# ---------------------------------------------------------------- GitHub
def github_repo(full: str, token=None):
    h = {"Accept": "application/vnd.github+json", **({"Authorization": f"Bearer {token}"} if token else {})}
    try:
        r = _json(f"{GH}/repos/{full}", h)
    except Exception:  # noqa: BLE001
        return None
    readme = ""
    for branch in (r.get("default_branch") or "HEAD", "HEAD"):
        for fn in ("README.md", "readme.md", "Readme.md", "README.rst", "README"):
            try:
                readme, _ = _get(f"https://raw.githubusercontent.com/{r['full_name']}/{branch}/{fn}", timeout=12)
                break
            except Exception:  # noqa: BLE001
                continue
        if readme:
            break
    return {
        "kind": "github", "url": r.get("html_url"), "title": f"GitHub: {r.get('full_name')}",
        "name": r.get("name"), "full_name": r.get("full_name"), "stars": r.get("stargazers_count"),
        "license": (r.get("license") or {}).get("spdx_id"), "homepage": r.get("homepage") or "",
        "description": r.get("description") or "", "pushed_at": r.get("pushed_at"), "archived": r.get("archived"),
        "text": (f"{r.get('full_name')}: {r.get('description') or ''}\nstars: {r.get('stargazers_count')} · "
                 f"licence: {(r.get('license') or {}).get('spdx_id')} · last push: {r.get('pushed_at')}"
                 f"{' · homepage: ' + r['homepage'] if r.get('homepage') else ''}\n\nREADME:\n{strip_markdown(readme)}"),
    }


def github_search(name: str, token=None, n=5):
    h = {"Accept": "application/vnd.github+json", **({"Authorization": f"Bearer {token}"} if token else {})}
    q = urllib.parse.quote(f"{name} in:name")
    try:
        items = _json(f"{GH}/search/repositories?q={q}&sort=stars&per_page={n}", h).get("items", [])
    except Exception:  # noqa: BLE001
        return []
    want = norm(name)
    good = [i["full_name"] for i in items if want and (norm(i["name"]) == want or
            (len(want) > 4 and (want in norm(i["name"]) or norm(i["name"]) in want)))]
    return good[:2]


# ---------------------------------------------------------------- Wikipedia
def wikipedia(title: str):
    try:
        d = _json("https://en.wikipedia.org/api/rest_v1/page/summary/" + urllib.parse.quote(title.replace(" ", "_")))
    except Exception:  # noqa: BLE001
        return None
    if d.get("type") != "standard" or not d.get("extract"):
        return None
    return {"kind": "wikipedia", "url": d["content_urls"]["desktop"]["page"], "title": f"Wikipedia: {d['title']}",
            "text": d["extract"]}


# ---------------------------------------------------------------- Groq web search
def web_search(cfg, claims, names, log):
    """One Groq browser_search session over all claims and names. Returns (report, sources)."""
    key = cfg.get("groq_key")
    if not key or not llm.enabled(cfg, "groq"):
        log("web search: skipped (Groq is off or has no key)")
        return "", []
    prompt = ("You are fact-checking a short technical video or image post. Use web search; open the most authoritative pages "
              "(official GitHub repo, docs, paper, product site) rather than news.\n\n"
              "1. For each NAME, give its official link (repo or product site) and one line on what it is. If you cannot "
              "find it, say NOT FOUND.\n2. For each CLAIM, give VERIFIED / PARTLY / CONTRADICTED / UNCLEAR, one plain "
              "sentence on what the source says (keep exact numbers), and the URL you relied on.\n\n"
              "NAMES:\n" + "\n".join(f"- {n}" for n in names[:12]) +
              "\n\nCLAIMS:\n" + "\n".join(f"{i + 1}. {c}" for i, c in enumerate(claims[:10])))
    prompt += ("\n\nBe economical: run at most 6 searches and open at most 6 pages, preferring official repos and docs.")
    res = None
    # 120b is the better researcher; 20b has its own daily token budget, so it takes over when 120b runs out
    for model in dict.fromkeys([cfg.get("groq_search_model", "openai/gpt-oss-120b"), "openai/gpt-oss-20b"]):
        body = {"model": model, "tools": [{"type": "browser_search"}], "tool_choice": "required",
                "messages": [{"role": "user", "content": prompt}], "max_completion_tokens": 4000, "temperature": 0.2}
        try:
            res = llm._post(llm.REGISTRY["groq"]["base"] + "/chat/completions", body,
                            {"Authorization": f"Bearer {key}", **UA}, timeout=180, tries=2, provider="groq", model=model)
            log(f"web search: {model}")
            break
        except llm.LLMError as ex:
            log(f"web search with {model} failed: {str(ex)[:160]}")
    if res is None:
        return "", []
    msg = (res.get("choices") or [{}])[0].get("message") or {}
    report = re.sub(r"【[^】]*】", "", msg.get("content") or "").strip()
    sources, seen = [], set()
    for t in msg.get("executed_tools") or []:
        for r in ((t.get("search_results") or {}).get("results") or []):
            u = clean_url(r.get("url") or "")
            if u.startswith("http") and "exa.ai/search" not in u and u not in seen:
                seen.add(u)
                sources.append({"url": u, "title": r.get("title") or u, "kind": "web",
                                "text": (r.get("content") or "")[:1500]})
    log(f"web search: {len(sources)} pages")
    return report, sources


# ---------------------------------------------------------------- all together
def gather(cfg, und: dict, e: dict, log) -> dict:
    cands = und.get("candidate_nodes") or []
    tool_names = [c.get("name", "") for c in cands if c.get("folder") == "Tools"]
    names = list(dict.fromkeys([n for n in tool_names + (und.get("on_screen_names") or []) if n and len(n) < 80]))
    claims = und.get("claims") or []
    report, web = web_search(cfg, claims, names, log)

    # repos: links the search actually found, links in the evidence, then GitHub search by name
    evidence = " ".join([e["meta"].get("caption") or "", e["ocr"], " ".join(und.get("on_screen_names") or [])])
    found = [repo_of(s["url"]) for s in web] + [repo_of(m.group(0)) for m in REPO_URL.finditer(evidence)]
    found += [repo_of("https://github.com/" + c["search_hint"]) for c in cands
              if re.fullmatch(r"[\w.-]+/[\w.-]+", (c.get("search_hint") or "").strip())]
    repos = list(dict.fromkeys([r for r in found if r]))

    def matches(name, full):
        a, b = norm(name), norm(full.split("/")[-1])
        return a and b and (a == b or (len(a) > 4 and (a in b or b in a)))

    token = cfg.get("github_token")
    chosen = []
    for name in tool_names:
        hit = next((r for r in repos if matches(name, r)), None)
        if not hit:
            hit = next(iter(github_search(name, token)), None)
        if hit and hit not in chosen:
            chosen.append(hit)
    for r in repos:  # repos the evidence names directly, even without a matching candidate
        if r not in chosen and len(chosen) < 8 and any(matches(n, r) for n in names):
            chosen.append(r)
    docs = []
    for full in chosen[:8]:
        d = github_repo(full, token)
        if d:
            docs.append(d)
    for c in cands:
        if c.get("folder") == "Concepts" and len(docs) < 14:
            w = wikipedia(c.get("name", ""))
            if w:
                docs.append(w)
    log(f"research: {len(docs)} documents ({sum(d['kind'] == 'github' for d in docs)} READMEs), {len(web)} web pages")
    return {"web_report": report, "web": web, "docs": docs}
