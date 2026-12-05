"""llm.py - small clients for free-tier LLM APIs (stdlib only).

  REGISTRY          the providers the pipeline can use, what each can do, and how to pick a model
  chain_for         enabled providers in the owner's order for a role ("vision" or "text")
  gemini_generate   Google AI Studio generateContent: text, images, video, JSON schema
  openai_chat       OpenAI-compatible chat completions (Groq, NVIDIA, SambaNova, DeepSeek, OpenAI)

Every call retries 429/5xx with backoff (Retry-After honoured) and raises LLMError when it gives up,
so the caller can fall through to the next provider. Each HTTP request is counted in usage.py.
"""
from __future__ import annotations

import base64
import json
import mimetypes
import re
import time
import urllib.error
import urllib.request
from pathlib import Path

import usage

GEMINI = "https://generativelanguage.googleapis.com"
# Groq sits behind Cloudflare, which rejects urllib's default User-Agent (error 1010)
UA = "brain-map/0.4 (+local second-brain pipeline)"
# free tiers allow only a few requests a minute per model: space calls to the same host out
MIN_GAP = {"generativelanguage.googleapis.com": 7.0, "api.groq.com": 2.0, "integrate.api.nvidia.com": 1.6,
           "api.sambanova.ai": 3.5}
_last_call: dict = {}


def _pace(url):
    host = url.split("/")[2]
    gap = MIN_GAP.get(host, 0)
    wait = _last_call.get(host, 0) + gap - time.time()
    if wait > 0:
        time.sleep(wait)
    _last_call[host] = time.time()


class LLMError(Exception):
    def __init__(self, msg, status=None, retryable=False):
        super().__init__(msg)
        self.status, self.retryable = status, retryable


def _tokens(res: dict) -> tuple[int, int]:
    u = res.get("usage") or {}
    if u:
        return u.get("prompt_tokens", 0) or 0, u.get("completion_tokens", 0) or 0
    g = res.get("usageMetadata") or {}
    return g.get("promptTokenCount", 0) or 0, (g.get("candidatesTokenCount", 0) or 0) + (g.get("thoughtsTokenCount", 0) or 0)


def _post(url, payload, headers, timeout=240, tries=4, provider=None, model=None):
    data = json.dumps(payload).encode()
    last = None
    for attempt in range(tries):
        if provider and model:  # a daily quota used up mid-chain: stop asking until it resets
            until = usage.exhausted_until(provider, model)
            if until:
                raise LLMError(f"daily quota used up until {time.strftime('%H:%M', time.localtime(until))}", 429)
        _pace(url)
        req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json", "User-Agent": UA, **headers})
        try:
            t0 = time.time()
            with urllib.request.urlopen(req, timeout=timeout) as r:
                res = json.loads(r.read().decode())
                if provider:
                    ti, to = _tokens(res)
                    usage.record(provider, model, True, r.status, ti, to, headers=r.headers,
                                 ms=(time.time() - t0) * 1000)
                return res
        except urllib.error.HTTPError as e:
            body = e.read().decode(errors="ignore")[:1500]
            if provider:
                usage.record(provider, model, False, e.code, error=body, headers=e.headers)
            last = LLMError(f"HTTP {e.code}: {body[:800]}", e.code, e.code in (408, 429, 500, 502, 503, 504))
            if not last.retryable or attempt == tries - 1:
                raise last
            wait = e.headers.get("Retry-After")
            m = re.search(r'"retryDelay":\s*"(\d+)s"', body)
            delay = float(wait) if wait and wait.isdigit() else float(m.group(1)) if m else 8 * (attempt + 1) ** 2
            # a daily quota (or a wait longer than ~2 minutes) will not clear by retrying: fail over now
            if e.code == 429 and (delay > 120 or re.search(r"per ?day|PerDay|TPD|RPD", body)):
                last.retryable = False
                raise last
            time.sleep(min(delay, 75))
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            if provider:
                usage.record(provider, model, False, None, error=f"network: {e}")
            last = LLMError(f"network: {e}", None, True)
            if attempt == tries - 1:
                raise last
            time.sleep(4 * (attempt + 1))
    raise last or LLMError("unreachable")


def parse_json(text: str):
    """JSON from a model reply: tolerates ``` fences and leading prose."""
    t = text.strip()
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", t)
    try:
        return json.loads(t)
    except ValueError:
        pass
    start = min([i for i in (t.find("{"), t.find("[")) if i >= 0], default=-1)
    if start < 0:
        raise LLMError("no JSON in reply")
    depth, q, esc = 0, False, False
    for i in range(start, len(t)):
        ch = t[i]
        if q:
            esc = (ch == "\\") and not esc
            if ch == '"' and not esc:
                q = False
            continue
        if ch == '"':
            q = True
        elif ch in "{[":
            depth += 1
        elif ch in "}]":
            depth -= 1
            if depth == 0:
                return json.loads(t[start:i + 1])
    raise LLMError("unterminated JSON in reply")


# ---------------------------------------------------------------- Gemini
def gemini_part(path: Path):
    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    return {"inlineData": {"mimeType": mime, "data": base64.b64encode(path.read_bytes()).decode()}}


def gemini_upload(key: str, path: Path, timeout=300) -> dict:
    """Files API (resumable upload) for media too big to inline. Returns a fileData part."""
    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    size = path.stat().st_size
    req = urllib.request.Request(
        f"{GEMINI}/upload/v1beta/files", method="POST",
        data=json.dumps({"file": {"display_name": path.name}}).encode(),
        headers={"x-goog-api-key": key, "X-Goog-Upload-Protocol": "resumable",
                 "X-Goog-Upload-Command": "start", "X-Goog-Upload-Header-Content-Length": str(size),
                 "X-Goog-Upload-Header-Content-Type": mime, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        upload_url = r.headers.get("X-Goog-Upload-URL")
    req = urllib.request.Request(upload_url, method="POST", data=path.read_bytes(),
                                 headers={"X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize",
                                          "Content-Length": str(size)})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        f = json.loads(r.read().decode())["file"]
    for _ in range(60):  # video needs processing before use
        if f.get("state") in (None, "ACTIVE"):
            break
        time.sleep(3)
        req = urllib.request.Request(f"{GEMINI}/v1beta/{f['name']}", headers={"x-goog-api-key": key})
        with urllib.request.urlopen(req, timeout=30) as r:
            f = json.loads(r.read().decode())
    if f.get("state") not in (None, "ACTIVE"):
        raise LLMError(f"file not ready: {f.get('state')}")
    return {"fileData": {"mimeType": f.get("mimeType", mime), "fileUri": f["uri"]}}


def gemini_generate(key, model, parts, system=None, schema=None, search=False, temperature=0.4,
                    max_tokens=8192):
    """Returns (text, meta). meta has 'sources' (grounding web URIs + titles) when search=True."""
    cfg = {"temperature": temperature, "maxOutputTokens": max_tokens}
    body = {"contents": [{"role": "user", "parts": parts}], "generationConfig": cfg}
    if system:
        body["systemInstruction"] = {"parts": [{"text": system}]}
    if search:
        body["tools"] = [{"google_search": {}}]
    url = f"{GEMINI}/v1beta/models/{model}:generateContent"
    headers = {"x-goog-api-key": key}
    variants = [None]
    if schema:  # field names have moved between API revisions; try the current ones first
        variants = [{"responseMimeType": "application/json", "responseJsonSchema": schema},
                    {"responseFormat": {"mimeType": "APPLICATION_JSON", "schema": schema}},
                    {"responseMimeType": "application/json"}]
    last = None
    for v in variants:
        body["generationConfig"] = {**cfg, **(v or {})}
        try:
            res = _post(url, body, headers, provider="gemini", model=model)
            break
        except LLMError as e:
            last = e
            if e.status == 400 and v is not variants[-1] and ("schema" in str(e).lower() or "field" in str(e).lower()
                                                               or "response" in str(e).lower()):
                continue
            raise
    else:
        raise last
    cands = res.get("candidates") or []
    if not cands:
        raise LLMError(f"no candidates: {json.dumps(res.get('promptFeedback', {}))[:300]}", retryable=True)
    c = cands[0]
    text = "".join(p.get("text", "") for p in (c.get("content") or {}).get("parts", []) if not p.get("thought"))
    if not text.strip():
        raise LLMError(f"empty reply (finishReason={c.get('finishReason')})", retryable=True)
    meta = {"model": model, "usage": res.get("usageMetadata", {}), "finish": c.get("finishReason")}
    gm = c.get("groundingMetadata") or {}
    meta["sources"] = [{"uri": ch["web"].get("uri"), "title": ch["web"].get("title")}
                       for ch in gm.get("groundingChunks", []) if ch.get("web")]
    meta["queries"] = gm.get("webSearchQueries", [])
    return text, meta


# ---------------------------------------------------------------- providers
# Free-tier facts as of December 2026 (they change; Settings links to each provider's own page).
# vision/text: regexes tried in order against the provider's /models list; the newest match wins.
REGISTRY = {
    "gemini": {
        "label": "Google Gemini", "api": "gemini", "vision": True, "video": True,
        "role": "Watches the whole clip (video and audio), reads every slide, writes the notes.",
        "free": "Free tier: Flash models only, a few requests a minute and a daily cap per model "
                "(resets at midnight Pacific). No free Search grounding.",
        "key_url": "https://aistudio.google.com/apikey", "usage_url": "https://aistudio.google.com/usage",
    },
    "groq": {
        "label": "Groq", "api": "openai", "base": "https://api.groq.com/openai/v1", "vision": True,
        "max_images": 3, "img_side": 768, "max_chars": 22000,
        "role": "Fast fallback with vision, and the web search that checks claims (gpt-oss browser_search).",
        "free": "Free with no card: per-model limits per minute and per day (gpt-oss-120b about 200k tokens a "
                "day). Small requests only, big prompts get HTTP 413.",
        "key_url": "https://console.groq.com/keys", "usage_url": "https://console.groq.com/dashboard/usage",
    },
    "nvidia": {
        "label": "NVIDIA NIM", "api": "openai", "base": "https://integrate.api.nvidia.com/v1", "vision": True,
        "max_images": 4, "max_chars": 60000,
        "prefer": {"vision": [r"llama-4-maverick", r"nemotron.*(vl|vision)", r"gemma-4", r"qwen.*vl",
                              r"llama-3\.2-90b-vision"],
                   "text": [r"gpt-oss-120b", r"deepseek-v3", r"qwen3.*235b", r"llama-3\.3-70b", r"nemotron.*super"]},
        "default": {"vision": "meta/llama-4-maverick-17b-128e-instruct", "text": "openai/gpt-oss-120b"},
        "role": "Open models (Llama 4, gpt-oss, DeepSeek) with vision, a generous minute rate.",
        "free": "Free developer key from build.nvidia.com, no card: about 40 requests a minute. Meant for "
                "prototyping and personal use, not production.",
        "key_url": "https://build.nvidia.com/settings/api-keys", "usage_url": None,
    },
    "sambanova": {
        "label": "SambaNova", "api": "openai", "base": "https://api.sambanova.ai/v1", "vision": True,
        "max_images": 4, "max_chars": 40000,
        "prefer": {"vision": [r"llama-4-maverick", r"gemma-4"],
                   "text": [r"gpt-oss-120b", r"deepseek-v3", r"llama-3\.3-70b", r"minimax"]},
        "default": {"vision": None, "text": "gpt-oss-120b"},
        "role": "Very fast open models for the writing stages.",
        "free": "$5 starter credit with no card, then a small free allowance (about 20 requests a minute).",
        "key_url": "https://cloud.sambanova.ai/apis", "usage_url": None,
    },
    "deepseek": {
        "label": "DeepSeek", "api": "openai", "base": "https://api.deepseek.com/v1", "vision": False,
        "max_chars": 120000,
        # deepseek-chat was discontinued on 2026-07-24; deepseek-flash replaced it
        "prefer": {"text": [r"^deepseek-flash$", r"^deepseek-v\d[\w.-]*-flash", r"^deepseek-chat$"]},
        "default": {"vision": None, "text": "deepseek-flash"},
        "role": "Strong, cheap writer (text only).",
        "free": "5M free tokens on sign-up, then pay as you go. Text only.",
        "key_url": "https://platform.deepseek.com/api_keys", "usage_url": "https://platform.deepseek.com/usage",
    },
    "openai": {
        "label": "OpenAI", "api": "openai", "base": "https://api.openai.com/v1", "vision": True, "max_images": 8,
        "max_chars": 200000,
        "prefer": {"vision": [r"^gpt-5(\.\d+)?-mini$", r"^gpt-5(\.\d+)?$", r"^gpt-4\.1-mini$", r"^gpt-4o-mini$"],
                   "text": [r"^gpt-5(\.\d+)?-mini$", r"^gpt-5(\.\d+)?$", r"^gpt-4\.1-mini$", r"^gpt-4o-mini$"]},
        "default": {"vision": "gpt-5-mini", "text": "gpt-5-mini"},
        "role": "Paid fallback with vision. Uses the small model to keep cost low.",
        "free": "Not free: the API is billed separately from ChatGPT Go, Plus or Pro, with prepaid credit on "
                "platform.openai.com. A ChatGPT subscription does not include API use.",
        "key_url": "https://platform.openai.com/api-keys", "usage_url": "https://platform.openai.com/usage",
    },
}
DEFAULT_ORDER = ["gemini", "groq", "nvidia", "sambanova", "deepseek", "openai"]
NOT_CHAT = re.compile(r"embed|rerank|guard|reward|safety|whisper|tts|audio|transcri|moderation|image-gen|dall-e|"
                      r"realtime|search-preview|clip|parse|ocr|retriev", re.I)


def order(cfg) -> list[str]:
    saved = [p for p in (cfg.get("providers_order") or []) if p in REGISTRY]
    return list(dict.fromkeys(saved + [p for p in DEFAULT_ORDER if p not in saved]))


def enabled(cfg, pid) -> bool:
    return bool(cfg.get(f"{pid}_key")) and pid not in (cfg.get("providers_off") or [])


def list_models(cfg, pid, timeout=12) -> list[str]:
    """The provider's model catalogue (a free call; uses no generation quota). Cached in usage.json."""
    spec, key = REGISTRY[pid], cfg.get(f"{pid}_key")
    if not key:
        raise LLMError("no key")
    if spec["api"] == "gemini":
        url, headers = f"{GEMINI}/v1beta/models?pageSize=200", {"x-goog-api-key": key}
    else:
        url, headers = f"{spec['base']}/models", {"Authorization": f"Bearer {key}"}
    req = urllib.request.Request(url, headers={"User-Agent": UA, **headers})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            d = json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        msg = f"HTTP {e.code}: {e.read().decode(errors='ignore')[:300]}"
        usage.remember_models(pid, None, msg)
        raise LLMError(msg, e.code)
    except (urllib.error.URLError, TimeoutError, ConnectionError, ValueError) as e:
        usage.remember_models(pid, None, f"network: {e}")
        raise LLMError(f"network: {e}")
    if spec["api"] == "gemini":
        names = [m["name"].split("/", 1)[-1] for m in d.get("models", [])
                 if "generateContent" in (m.get("supportedGenerationMethods") or [])]
    else:
        names = [m.get("id") for m in d.get("data", []) if m.get("id")]
    usage.remember_models(pid, names)
    return names


def _natural(s):
    return [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", s)]


def model_for(cfg, pid, role, fetch=True) -> str | None:
    """Which model a provider uses for a role. Owner overrides first, then the newest preferred
    model in the provider's own catalogue (refreshed daily), then a known default."""
    spec = REGISTRY[pid]
    if role == "vision" and not spec.get("vision"):
        return None
    override = ((cfg.get("models") or {}).get(pid) or {}).get(role)  # picked in Settings
    if override:
        return override
    if pid == "gemini":
        return cfg.get("gemini_model")
    if pid == "groq":
        return cfg.get("groq_model" if role == "vision" else "groq_text_model")
    cat = usage.catalog(pid)
    stale = time.time() - (cat.get("at") or 0) > (86400 if cat.get("models") else 3600)
    if stale and fetch and cfg.get(f"{pid}_key"):
        try:
            cat = {"models": list_models(cfg, pid)}
        except LLMError:
            cat = usage.catalog(pid)
    names = [n for n in (cat.get("models") or []) if not NOT_CHAT.search(n)]
    for pat in (spec.get("prefer") or {}).get(role, []):
        hits = [n for n in names if re.search(pat, n, re.I)]
        if hits:
            return max(hits, key=_natural)
    if names and role == "vision":
        return None  # the catalogue has no model known to read images: do not guess
    return (spec.get("default") or {}).get(role)


def chain_for(cfg, role) -> list[dict]:
    """Providers to try for a role, in the owner's order: enabled, keyed, able to do the role.
    Each: {id, model, skip} where skip says why it will not be tried right now (quota used up)."""
    out = []
    for pid in order(cfg):
        if not enabled(cfg, pid):
            continue
        model = model_for(cfg, pid, role)
        if not model:
            continue
        until = usage.exhausted_until(pid, model)
        out.append({"id": pid, "model": model,
                    "skip": f"daily quota used up until {time.strftime('%H:%M', time.localtime(until))}" if until else None})
    return out


def ready(cfg) -> tuple[bool, float | None]:
    """Can an AI pass run now (a usable provider for vision and for text)? If not because daily
    quotas are used up, also when the first of them resets."""
    resets, ok = [], True
    for role in ("vision", "text"):
        ch = chain_for(cfg, role)
        if not any(not p["skip"] for p in ch):
            ok = False
            resets += [usage.exhausted_until(p["id"], p["model"]) or 0 for p in ch]
    resets = [r for r in resets if r]
    return ok, (min(resets) if resets else None)


def call_text(cfg, pid, model, prompt, schema=None, temperature=0.4, max_tokens=6000):
    """One text-only request to any provider."""
    spec = REGISTRY[pid]
    if spec["api"] == "gemini":
        return gemini_generate(cfg["gemini_key"], model, [{"text": prompt}], schema=schema,
                               temperature=temperature, max_tokens=max_tokens)
    cap = spec.get("max_chars")
    return openai_chat(pid, cfg[f"{pid}_key"], model, prompt[:cap] if cap else prompt, schema=schema,
                       temperature=temperature, max_tokens=max_tokens)


# ---------------------------------------------------------------- OpenAI-compatible
def image_url_part(path: Path, max_side=1024):
    """Downscaled JPEG data URL (keeps Groq's per-image token cost down)."""
    try:
        from PIL import Image
        import io
        im = Image.open(path).convert("RGB")
        im.thumbnail((max_side, max_side))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=82)
        data = buf.getvalue()
    except Exception:  # noqa: BLE001
        data = path.read_bytes()
    return {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(data).decode()}}


def openai_chat(provider, key, model, user_text, images=(), system=None, schema=None, temperature=0.4,
                max_tokens=6000):
    spec = REGISTRY[provider]
    side = spec.get("img_side", 1024)
    content = [{"type": "text", "text": user_text}] + [image_url_part(p, side) for p in images]
    msgs = ([{"role": "system", "content": system}] if system else []) + \
           [{"role": "user", "content": content if images else user_text}]
    body = {"model": model, "messages": msgs, "temperature": temperature, "max_tokens": max_tokens}
    if provider == "openai":
        # current OpenAI models take max_completion_tokens; the reasoning ones only the default temperature
        body.pop("max_tokens")
        body["max_completion_tokens"] = max_tokens
        if re.match(r"(gpt-5|o\d)", model):
            body.pop("temperature")
            body["reasoning_effort"] = "low"
    if schema:
        body["response_format"] = {"type": "json_schema",
                                   "json_schema": {"name": "result", "schema": schema, "strict": False}}
    url = f"{spec['base']}/chat/completions"
    headers = {"Authorization": f"Bearer {key}"}
    post = lambda: _post(url, body, headers, provider=provider, model=model)  # noqa: E731
    try:
        res = post()
    except LLMError as e:
        if schema and e.status == 400:  # model without structured outputs: ask for JSON in words
            body["response_format"] = {"type": "json_object"}
            try:
                res = post()
            except LLMError:
                body.pop("response_format", None)
                res = post()
        else:
            raise
    ch = (res.get("choices") or [{}])[0]
    text = (ch.get("message") or {}).get("content") or ""
    if not text.strip():
        raise LLMError("empty reply", retryable=True)
    return text, {"model": f"{provider}:{model}", "usage": res.get("usage", {}), "sources": []}
