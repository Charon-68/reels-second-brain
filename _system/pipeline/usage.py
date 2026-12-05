"""usage.py - what each AI provider has been asked today, and what it said back (stdlib only).

Every HTTP request to a provider is counted here, so the Brain Map's Settings can show how much of
each free tier is used, what the provider reported about its own limits (rate-limit headers, the
daily quota named in a 429), and when a used-up daily quota resets. The worker reads the same file
to skip a model whose daily quota is gone instead of waiting on it.

    ~/.reels-brain/usage.json   (14 days per provider, no prompts or keys)
"""
from __future__ import annotations

import datetime as dt
import json
import re
import threading
import time
from pathlib import Path

FILE = Path.home() / ".reels-brain" / "usage.json"
KEEP_DAYS = 14
_lock = threading.Lock()
_data: dict | None = None

# headers OpenAI-compatible APIs send with every reply (Groq: requests per day, tokens per minute)
LIMIT_HEADERS = ("limit-requests", "remaining-requests", "reset-requests",
                 "limit-tokens", "remaining-tokens", "reset-tokens")


def _load() -> dict:
    global _data
    if _data is None:
        try:
            _data = json.loads(FILE.read_text())
        except (OSError, ValueError):
            _data = {}
        _data.setdefault("providers", {})
    return _data


def _save():
    FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(_data, indent=1))
    tmp.replace(FILE)


def _today() -> str:
    return dt.date.today().isoformat()


def next_pacific_midnight(now: float | None = None) -> float:
    """Gemini's free-tier daily quotas reset at midnight Pacific time."""
    try:
        from zoneinfo import ZoneInfo
        tz = ZoneInfo("America/Los_Angeles")
    except Exception:  # noqa: BLE001
        tz = dt.timezone(dt.timedelta(hours=-8))
    t = dt.datetime.fromtimestamp(now or time.time(), tz)
    nxt = (t + dt.timedelta(days=1)).replace(hour=0, minute=0, second=5, microsecond=0)
    return nxt.timestamp()


def _duration(s: str) -> float | None:
    """'7m12.5s', '2h3m', '45s', '120ms' -> seconds."""
    if not s:
        return None
    total, found = 0.0, False
    for num, unit in re.findall(r"([\d.]+)\s*(ms|h|m|s)", s):
        found = True
        total += float(num) * {"ms": 0.001, "h": 3600, "m": 60, "s": 1}[unit]
    return total if found else None


def quota_from_error(provider: str, status: int | None, body: str) -> dict | None:
    """When a 429 means a daily quota is used up, how long until it resets (and the limit, if named)."""
    if status != 429:
        return None
    daily = re.search(r"per ?day|PerDay|\bTPD\b|\bRPD\b|daily", body, re.I)
    out = {"daily": bool(daily)}
    m = re.search(r'"quotaValue":\s*"?(\d+)', body)
    if m:
        out["limit"] = int(m.group(1))
    m = re.search(r"Limit (\d[\d,]*)", body)
    if m and "limit" not in out:
        out["limit"] = int(m.group(1).replace(",", ""))
    wait = None
    m = re.search(r'"retryDelay":\s*"([\d.]+)s"', body)
    if m:
        wait = float(m.group(1))
    m = re.search(r"try again in ([\dhms.]+)", body)
    if m:
        wait = _duration(m.group(1)) or wait
    if daily and provider == "gemini":
        out["until"] = next_pacific_midnight()
    elif wait:
        out["until"] = time.time() + wait
    elif daily:
        out["until"] = time.time() + 3600
    return out if out.get("until") else None


def record(provider: str, model: str | None, ok: bool, status: int | None = None, tokens_in: int = 0,
           tokens_out: int = 0, error: str | None = None, headers=None, ms: float | None = None):
    """One HTTP request to a provider (retries count: they use the quota too)."""
    now = time.time()
    with _lock:
        d = _load()
        p = d["providers"].setdefault(provider, {})
        days = p.setdefault("days", {})
        day = days.setdefault(_today(), {"requests": 0, "ok": 0, "failed": 0, "rate_limited": 0,
                                         "tokens_in": 0, "tokens_out": 0, "models": {}})
        day["requests"] += 1
        day["ok" if ok else "failed"] += 1
        day["tokens_in"] += int(tokens_in or 0)
        day["tokens_out"] += int(tokens_out or 0)
        if model:
            day.setdefault("models", {})[model] = day.get("models", {}).get(model, 0) + 1
            mt = day.setdefault("model_tokens", {}).setdefault(model, [0, 0])  # [in, out] per model
            mt[0] += int(tokens_in or 0)
            mt[1] += int(tokens_out or 0)
        for k in sorted(days)[:-KEEP_DAYS]:
            del days[k]
        exhausted = p.setdefault("exhausted", {})
        if ok and ms:  # how long a successful reply took (last 60), for Advanced stats
            p["latency"] = (p.get("latency") or [])[-59:] + [[round(now), model, round(ms)]]
        if ok:
            p["last_ok_at"] = now
            p["last_model"] = model
            exhausted.pop(model or "", None)
        else:
            p["last_error"] = {"at": now, "status": status, "model": model,
                               "message": re.sub(r"\s+", " ", error or "")[:280]}
            if status == 429:
                day["rate_limited"] += 1
                p["last_429_at"] = now
                q = quota_from_error(provider, status, error or "")
                if q and (q.get("daily") or q["until"] - now > 120):
                    exhausted[model or "*"] = {"until": q["until"], "limit": q.get("limit"), "daily": q.get("daily")}
        if headers is not None:
            lim = {}
            for h in LIMIT_HEADERS:
                v = headers.get(f"x-ratelimit-{h}")
                if v is not None:
                    lim[h] = v
            if lim:
                p.setdefault("limits", {})[model or "*"] = {**lim, "at": now}
        _save()


def exhausted_until(provider: str, model: str | None) -> float | None:
    """Epoch seconds when a used-up daily quota resets, or None if the model can be used now."""
    with _lock:
        p = _load()["providers"].get(provider) or {}
        now = time.time()
        for key in (model or "", "*"):
            e = (p.get("exhausted") or {}).get(key)
            if e and e.get("until", 0) > now:
                return e["until"]
    return None


def remember_models(provider: str, models: list[str] | None, error: str | None = None):
    with _lock:
        p = _load()["providers"].setdefault(provider, {})
        p["catalog"] = {"at": time.time(), "models": models or [], "error": error}
        _save()


def catalog(provider: str) -> dict:
    with _lock:
        return dict((_load()["providers"].get(provider) or {}).get("catalog") or {})


def forget(provider: str):
    """A key was replaced or removed: its old quota notes and model list no longer apply."""
    with _lock:
        p = _load()["providers"].get(provider)
        if p:
            for k in ("exhausted", "limits", "catalog", "last_error"):
                p.pop(k, None)
            _save()


def summary(provider: str) -> dict:
    """What Settings shows for one provider."""
    with _lock:
        p = json.loads(json.dumps(_load()["providers"].get(provider) or {}))
    days = p.get("days") or {}
    today = days.get(_today()) or {"requests": 0, "ok": 0, "failed": 0, "rate_limited": 0,
                                   "tokens_in": 0, "tokens_out": 0, "models": {}}
    week = sorted(days.items())[-7:]
    now = time.time()
    exhausted = {m: e for m, e in (p.get("exhausted") or {}).items() if e.get("until", 0) > now}
    lat = sorted(x[2] for x in (p.get("latency") or []) if now - x[0] < 7 * 86400)
    wk_req = sum(v.get("requests", 0) for _, v in week)
    wk_ok = sum(v.get("ok", 0) for _, v in week)
    return {
        "measured": {"requests_7d": wk_req, "ok_7d": wk_ok,
                     "success_7d": round(wk_ok / wk_req, 3) if wk_req else None,
                     "latency_ms_p50": lat[len(lat) // 2] if lat else None,
                     "latency_ms_p90": lat[min(len(lat) - 1, int(len(lat) * 0.9))] if lat else None,
                     "latency_n": len(lat),
                     "tokens_per_request": round(sum(v.get("tokens_in", 0) + v.get("tokens_out", 0) for _, v in week) / wk_ok)
                     if wk_ok else None},
        "today": today,
        "week": [{"day": k, "requests": v.get("requests", 0), "ok": v.get("ok", 0), "failed": v.get("failed", 0),
                  "tokens": v.get("tokens_in", 0) + v.get("tokens_out", 0)} for k, v in week],
        "last_ok_at": p.get("last_ok_at"), "last_model": p.get("last_model"),
        "last_error": p.get("last_error"), "last_429_at": p.get("last_429_at"),
        "exhausted": exhausted, "limits": p.get("limits") or {},
        "catalog": {"at": (p.get("catalog") or {}).get("at"), "count": len((p.get("catalog") or {}).get("models") or []),
                    "error": (p.get("catalog") or {}).get("error")},
    }
