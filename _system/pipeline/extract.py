"""extract.py - Reel URL -> evidence bundle + draft Obsidian note.

Free, local tools only: yt-dlp, ffmpeg, Whisper (mlx-whisper or faster-whisper),
Apple Vision OCR (ocrmac) with a tesseract fallback, Pillow.
This module never calls a cloud AI service. Claude does the interpretation later.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from datetime import datetime
from pathlib import Path

VERSION = "0.2.0"
URL_RE = re.compile(r"instagram\.com/(?:[\w.]+/)?(?:reel|reels|p|tv)/([A-Za-z0-9_-]{5,})")


def shortcode(url: str):
    m = URL_RE.search(url or "")
    return m.group(1) if m else None


def canonical(code: str, kind: str = "reel") -> str:
    return f"https://www.instagram.com/{'p' if kind == 'post' else 'reel'}/{code}/"


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def run(cmd, **kw):
    return subprocess.run([str(c) for c in cmd], capture_output=True, text=True, **kw)


def mmss(t: float) -> str:
    t = int(t)
    return f"{t // 60}:{t % 60:02d}"


# ---------------------------------------------------------------- download
def download(url: str, out_dir: Path, cookies_browser=None):
    import yt_dlp  # imported lazily so tests can run without it

    opts = {
        "outtmpl": str(out_dir / "video.%(ext)s"),
        "format": "bv*[height<=1080]+ba/b[height<=1080]/b",
        "merge_output_format": "mp4",
        "quiet": True,
        "noprogress": True,
        "retries": 3,
    }
    if cookies_browser:
        opts["cookiesfrombrowser"] = (cookies_browser,)
    with yt_dlp.YoutubeDL(opts) as y:
        info = y.extract_info(url, download=True)
    files = [p for p in out_dir.glob("video.*") if p.suffix not in (".part", ".ytdl")]
    if not files:
        raise RuntimeError("yt-dlp finished but no video file was produced")
    return files[0], info


def probe_duration(video: Path) -> float:
    r = run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "default=nw=1:nk=1", video])
    try:
        return float(r.stdout.strip())
    except ValueError:
        return 0.0


def has_audio(video: Path) -> bool:
    r = run(["ffprobe", "-v", "error", "-select_streams", "a",
             "-show_entries", "stream=index", "-of", "csv=p=0", video])
    return bool(r.stdout.strip())


def make_preview(video: Path, dest: Path, width: int = 720) -> bool:
    """Small H.264 copy for the Brain Map's muted autoplay panel (~1-4 MB per Reel).
    faststart puts the index first so the browser can start playing before the end arrives."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".tmp.mp4")
    r = run(["ffmpeg", "-y", "-v", "error", "-i", video,
             "-vf", f"scale='min({width},iw)':-2", "-c:v", "libx264", "-preset", "veryfast",
             "-crf", "27", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k",
             "-movflags", "+faststart", tmp])
    if r.returncode != 0 or not tmp.exists() or tmp.stat().st_size == 0:
        tmp.unlink(missing_ok=True)
        return False
    tmp.replace(dest)
    return True


def processing_copy(cfg: dict, code: str) -> Path:
    """Where the small clip the AI pass watches lives until the pass finishes (outside the vault).
    Nothing playable is kept for the Brain Map: it streams from Instagram's CDN instead."""
    return Path(cfg.get("cache_dir") or Path(cfg["work_dir"]).parent / "cache").expanduser() / f"{code}.mp4"


def keep_clip(cfg: dict, code: str, video: Path, evid: Path):
    """Small 720p copy for the AI pass (temporary cache), plus the old in-vault preview only when
    keep_preview is switched back on."""
    make_preview(video, processing_copy(cfg, code), cfg.get("preview_width", 720))
    if cfg.get("keep_preview"):
        make_preview(video, evid / "preview.mp4", cfg.get("preview_width", 720))


# ------------------------------------------------------------------ streaming
def url_expiry(url: str) -> float | None:
    """Instagram CDN links carry their expiry as hex epoch seconds in `oe`."""
    from urllib.parse import parse_qs, urlparse

    try:
        oe = parse_qs(urlparse(url).query).get("oe", [None])[0]
        return float(int(oe, 16)) if oe else None
    except (ValueError, TypeError):
        return None


def stream_from_info(info: dict) -> dict | None:
    """The progressive MP4 (H.264 + AAC in one file) from yt-dlp's formats, which a plain <video>
    can play straight from the CDN. DASH formats are video-only or audio-only, so they are skipped."""
    best = None
    for f in (info or {}).get("formats") or []:
        u, v, a = f.get("url") or "", f.get("vcodec"), f.get("acodec")
        if not cdn_ok(u) or f.get("protocol") not in (None, "https") or str(f.get("format_id", "")).startswith("dash"):
            continue
        if v == "none" or a == "none" or (f.get("ext") or "mp4") != "mp4":
            continue
        score = (f.get("height") or 0) + (1 if v and a else 0)
        if best is None or score > best[0]:
            best = (score, u)
    if not best:
        return None
    return {"url": best[1], "expires": url_expiry(best[1]) or (datetime.now().timestamp() + 6 * 3600)}


def resolve_stream(code: str, kind: str = "reel", cookies_browser=None) -> dict | None:
    """A fresh CDN link for a Reel, asked for only when the owner opens it in the Brain Map.
    One metadata request, nothing downloaded."""
    import yt_dlp

    opts = {"quiet": True, "skip_download": True, "noprogress": True, "retries": 1, "socket_timeout": 15}
    if cookies_browser:
        opts["cookiesfrombrowser"] = (cookies_browser,)
    with yt_dlp.YoutubeDL(opts) as y:
        info = y.extract_info(canonical(code, kind), download=False)
    return stream_from_info(info)


# ------------------------------------------------------------------ frames
def scene_times(video: Path, threshold: float):
    r = run(["ffmpeg", "-hide_banner", "-i", video, "-vf",
             f"select='gt(scene,{threshold})',metadata=print:file=-",
             "-an", "-f", "null", "-"])
    return [float(x) for x in re.findall(r"pts_time:([0-9.]+)", r.stdout)]


def candidate_times(video: Path, duration: float, cfg: dict):
    times = {0.3}
    t = 0.0
    while t < duration:
        times.add(round(t, 2))
        t += cfg["frame_interval_s"]
    times.update(scene_times(video, cfg["scene_threshold"]))
    out = []
    for t in sorted(times):
        t = min(t, max(duration - 0.1, 0.0))
        if not out or t - out[-1] >= 0.7:
            out.append(t)
    return out


def grab_frame(video: Path, t: float, dest: Path, width: int) -> bool:
    run(["ffmpeg", "-y", "-v", "error", "-ss", f"{t:.2f}", "-i", video, "-frames:v", "1",
         "-vf", f"scale='min({width},iw)':-2", "-q:v", "3", dest])
    return dest.exists() and dest.stat().st_size > 0


def dhash(path: Path, size: int = 16) -> int:
    from PIL import Image

    im = Image.open(path).convert("L").resize((size + 1, size))
    px = list(im.getdata())
    bits = 0
    for row in range(size):
        for col in range(size):
            i = row * (size + 1) + col
            bits = (bits << 1) | (1 if px[i] > px[i + 1] else 0)
    return bits


def extract_frames(video: Path, duration: float, frames_dir: Path, cfg: dict):
    """Sample frames at intervals + scene changes; drop near-identical neighbours."""
    frames_dir.mkdir(parents=True, exist_ok=True)
    tmp = frames_dir / "_tmp"
    tmp.mkdir(exist_ok=True)
    kept = []  # (t, tmp_path, hash)
    for i, t in enumerate(candidate_times(video, duration, cfg)):
        p = tmp / f"c{i:03d}.jpg"
        if not grab_frame(video, t, p, cfg["frame_width"]):
            continue
        h = dhash(p)
        if kept and bin(h ^ kept[-1][2]).count("1") <= cfg["dedupe_hamming"]:
            p.unlink()
            continue
        kept.append((t, p, h))
    if len(kept) > cfg["max_frames"]:  # even subsample, always keep first and last
        n = cfg["max_frames"]
        idx = sorted({round(i * (len(kept) - 1) / (n - 1)) for i in range(n)})
        kept = [kept[i] for i in idx]
    frames = []
    for n, (t, p, _) in enumerate(kept, 1):
        name = f"f{n:02d}_t{int(t):04d}.jpg"
        p.rename(frames_dir / name)
        frames.append({"file": name, "t": round(t, 2)})
    shutil.rmtree(tmp, ignore_errors=True)
    return frames


def contact_sheet(frames_dir: Path, frames: list, dest: Path, max_tiles: int = 12):
    """One overview image so Claude can look at the whole Reel with a single image read."""
    from PIL import Image, ImageDraw

    if not frames:
        return False
    pick = frames
    if len(frames) > max_tiles:
        idx = sorted({round(i * (len(frames) - 1) / (max_tiles - 1)) for i in range(max_tiles)})
        pick = [frames[i] for i in idx]
    first = Image.open(frames_dir / pick[0]["file"])
    tw = 360 if first.height > first.width else 480
    th = int(first.height * tw / first.width)
    cols = min(4, len(pick))
    rows = (len(pick) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * tw, rows * th), "black")
    d = ImageDraw.Draw(sheet)
    for k, f in enumerate(pick):
        im = Image.open(frames_dir / f["file"]).convert("RGB")
        im.thumbnail((tw, th))  # keep the aspect: post slides and video frames can differ
        x, y = (k % cols) * tw, (k // cols) * th
        sheet.paste(im, (x + (tw - im.width) // 2, y + (th - im.height) // 2))
        label = f.get("label") or f"{f['file'][:3]} t={mmss(f['t'])}"
        d.rectangle([x, y, x + 7 * len(label) + 8, y + 16], fill="black")
        d.text((x + 3, y + 2), label, fill="white")
    sheet.save(dest, quality=80)
    return True


# --------------------------------------------------------------------- OCR
def ocr_image(path: Path):
    """Returns (text, engine). Apple Vision on macOS, tesseract elsewhere."""
    try:
        from ocrmac import ocrmac

        res = ocrmac.OCR(str(path), recognition_level="accurate").recognize()
        return "\n".join(r[0] for r in res), "apple-vision"
    except Exception:
        pass
    if shutil.which("tesseract"):
        r = run(["tesseract", path, "-", "--psm", "6"])
        return r.stdout.strip(), "tesseract"
    return "", None


# -------------------------------------------------------------- transcript
def latin_share(text: str) -> float:
    """Share of letters that are Latin script (used to sanity-check Whisper's language guess)."""
    letters = [c for c in text if c.isalpha()]
    return sum(c.isascii() for c in letters) / len(letters) if letters else 0.0


def transcribe(video: Path, cfg: dict, workdir: Path, language=None) -> dict:
    if not has_audio(video):
        return {"engine": None, "language": None, "segments": [], "note": "no audio stream"}
    wav = workdir / "audio.wav"
    if not wav.exists():
        run(["ffmpeg", "-y", "-v", "error", "-i", video, "-vn", "-ac", "1", "-ar", "16000", wav])
    errors = []
    try:
        import mlx_whisper

        r = mlx_whisper.transcribe(str(wav), path_or_hf_repo=cfg["mlx_model"], language=language)
        segs = [{"start": s["start"], "end": s["end"], "text": s["text"].strip()}
                for s in r["segments"]]
        return {"engine": f"mlx-whisper:{cfg['mlx_model']}", "language": r.get("language"),
                "segments": segs}
    except ImportError:
        errors.append("mlx_whisper not installed")
    except Exception as e:  # noqa: BLE001
        errors.append(f"mlx_whisper failed: {e}")
    try:
        from faster_whisper import WhisperModel

        m = WhisperModel(cfg["faster_model"], compute_type="int8")
        it, info = m.transcribe(str(wav), vad_filter=True, language=language)
        segs = [{"start": s.start, "end": s.end, "text": s.text.strip()} for s in it]
        return {"engine": f"faster-whisper:{cfg['faster_model']}", "language": info.language,
                "segments": segs, "errors": errors}
    except ImportError:
        errors.append("faster_whisper not installed")
    except Exception as e:  # noqa: BLE001
        errors.append(f"faster_whisper failed: {e}")
    return {"engine": None, "language": None, "segments": [], "errors": errors}


# -------------------------------------------------------------------- note
def q(s) -> str:
    """JSON string == valid YAML double-quoted string."""
    return json.dumps("" if s is None else s, ensure_ascii=False)


def build_note(code: str, meta: dict, transcript: dict, frames: list, has_sheet: bool) -> str:
    ev = f"_evidence/{code}"
    post = meta.get("media") == "post"
    noun = "Post" if post else "Reel"
    L = ["---",
         "type: reel",
         "status: extracted",
         f"shortcode: {q(code)}",
         f"title: {q(noun + ' ' + code)}",
         "aliases: []",
         f"source_url: {q(meta['source_url'])}",
         f"creator: {q(meta.get('creator'))}",
         f"posted: {q(meta.get('upload_date'))}",
         f"saved_at: {q(meta['saved_at'])}",
         f"duration_s: {meta.get('duration_s', 0)}",
         *([f"media: post", f"slides: {meta.get('slides', 0)}"] if post else []),
         f"evidence: {q(ev)}",
         "topics: []",
         "priority: ",
         f"pipeline: {q(VERSION)}",
         "---", "",
         f"# {noun} {code}", "",
         "> [!info] Extracted, not yet read by Claude",
         "> Sections below marked *pending* are filled in the Claude pass. "
         "Transcript and on-screen sections are machine output and are never edited by Claude.",
         "", "## Key points", "", "_pending_",
         "", "## Source", "",
         f"- Original: {meta['source_url']}",
         f"- Creator: {meta.get('creator') or 'unknown'}",
         f"- Evidence folder: `{ev}/`", "",
         "## Caption (as posted)", "",
         (meta.get("caption") or "_no caption_"), "",
         "## What is said", ""]
    tr = transcript
    L.append(f"_Engine: {tr.get('engine') or 'none'}"
             f"{' · language: ' + tr['language'] if tr.get('language') else ''}"
             f"{' · ' + tr['note'] if tr.get('note') else ''}_")
    L.append("")
    if tr["segments"]:
        for s in tr["segments"]:
            L.append(f"- [{mmss(s['start'])}] {s['text']}")
        L.append("")
        L.append("_Note: if the audio is mostly music, this may be lyrics, not the creator speaking._")
    else:
        L.append("_No speech transcript (silent, music-only, or transcription unavailable)._")
        for e in tr.get("errors", []):
            L.append(f"- warning: {e}")
    L += ["", "## What is shown", ""]
    if has_sheet:
        L += [f"![[{ev}/contact_sheet.jpg]]", ""]
    L.append("_OCR text is machine-read and may contain errors. Frames are the ground truth._")
    L.append("")
    for f in frames:
        if post:
            L.append(f"### Slide {f.get('slide')}{' [' + mmss(f['t']) + ']' if f.get('video') else ''} {f['file']}")
        else:
            L.append(f"### [{mmss(f['t'])}] {f['file']}")
        L.append(f"![[{ev}/frames/{f['file']}|360]]")
        if f.get("alt"):
            L += ["", f"Alt text (Instagram): {f['alt']}"]
        if f.get("ocr"):
            L += ["", f"OCR ({f.get('ocr_engine')}):", "```text", f["ocr"], "```"]
        L.append("")
    L += ["## Extracted (concepts, tools, links, commands, steps)", "", "_pending_", "",
          "## Interpretation (Claude)", "", "_pending_", "",
          "## Verification (claimed vs verified vs inferred)", "", "_pending_", "",
          "## Related", "", "_pending_", ""]
    return "\n".join(L)


def read_status(note: Path):
    if not note.exists():
        return None
    m = re.search(r"^status:\s*(\S+)", note.read_text(encoding="utf-8", errors="ignore"), re.M)
    return m.group(1) if m else "unknown"


def write_failed_note(vault: Path, code: str, url: str, error: str):
    note = vault / "Reels" / f"{code}.md"
    if read_status(note) not in (None, "failed"):
        return
    note.parent.mkdir(parents=True, exist_ok=True)
    note.write_text(
        "---\ntype: reel\nstatus: failed\n" + ("media: post\n" if "/p/" in url else "") +
        f"shortcode: {q(code)}\nsource_url: {q(url)}\nsaved_at: {q(now_iso())}\n---\n\n"
        f"# Reel {code} (extraction failed)\n\n- Original: {url}\n- Error: {error}\n\n"
        "Retry with `brain.py retry " + code + "` or watch the Reel and add notes by hand.\n",
        encoding="utf-8")


# ------------------------------------------------------------------ driver
def process(code: str, url: str, cfg: dict, local_video: Path | None = None, log=print, progress=None,
            info: dict | None = None) -> dict:
    vault = Path(cfg["vault"])
    note = vault / "Reels" / f"{code}.md"
    if read_status(note) not in (None, "failed", "extracted", "removed"):
        return {"ok": False, "skipped": "note already processed by Claude; not overwriting"}
    evid = vault / "_evidence" / code
    frames_dir = evid / "frames"
    work = Path(cfg["work_dir"]) / code
    work.mkdir(parents=True, exist_ok=True)
    step = progress or (lambda s: None)
    try:
        info = dict(info or {})
        if local_video:
            video = Path(local_video)
        else:
            log(f"[{code}] downloading")
            step("download")
            video, info = download(url, work, cfg.get("cookies_from_browser"))
        duration = probe_duration(video)
        log(f"[{code}] {duration:.1f}s - transcribing")
        step("transcribe")
        transcript = transcribe(video, cfg, work)
        log(f"[{code}] frames")
        step("frames")
        if frames_dir.exists():
            shutil.rmtree(frames_dir)
        frames = extract_frames(video, duration, frames_dir, cfg)
        engine = None
        step("ocr")
        for f in frames:
            f["ocr"], f["ocr_engine"] = ocr_image(frames_dir / f["file"])
            engine = engine or f["ocr_engine"]
        # Whisper sometimes mis-detects English speech as another language (seen: Hindi),
        # producing gibberish. If the on-screen text is clearly English-script, redo in English.
        ocr_text = " ".join(f["ocr"] or "" for f in frames)
        if (transcript.get("language") not in (None, "en") and len(ocr_text) >= 40
                and latin_share(ocr_text) >= 0.9):
            log(f"[{code}] language '{transcript['language']}' but on-screen text is Latin; "
                "re-transcribing as English")
            first = transcript["language"]
            transcript = transcribe(video, cfg, work, language="en")
            transcript["note"] = f"auto-detected '{first}', re-run as English (on-screen text is Latin script)"
        has_sheet = contact_sheet(frames_dir, frames, evid / "contact_sheet.jpg")
        step("preview")
        keep_clip(cfg, code, video, evid)
        meta = {
            "shortcode": code,
            "source_url": url,
            "creator": info.get("uploader") or info.get("channel"),
            "caption": info.get("description") or info.get("title"),
            "upload_date": info.get("upload_date"),
            "duration_s": round(duration, 1),
            "saved_at": now_iso(),
            "pipeline": VERSION,
            "ocr_engine": engine,
        }
        (evid / "meta.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False))
        (evid / "transcript.json").write_text(json.dumps(transcript, indent=2, ensure_ascii=False))
        (evid / "ocr.json").write_text(json.dumps(
            [{k: f[k] for k in ("file", "t", "ocr", "ocr_engine")} for f in frames],
            indent=2, ensure_ascii=False))
        note.parent.mkdir(parents=True, exist_ok=True)
        note.write_text(build_note(code, meta, transcript, frames, has_sheet), encoding="utf-8")
        if cfg.get("keep_video") and not local_video:
            vdir = Path(cfg["video_dir"]).expanduser()
            vdir.mkdir(parents=True, exist_ok=True)
            shutil.move(str(video), vdir / f"{code}{video.suffix}")
        return {"ok": True, "frames": len(frames), "segments": len(transcript["segments"]),
                "ocr_engine": engine, "transcript_engine": transcript.get("engine"),
                "stream": stream_from_info(info)}
    finally:
        shutil.rmtree(work, ignore_errors=True)


# ------------------------------------------------------------------- posts
# Photo and carousel posts have no video for yt-dlp. The browser extension reads the post's
# media from the signed-in page (image and video URLs on Instagram's CDN, alt text, caption) and
# hands it over; here we fetch those files, OCR every slide and build the same evidence bundle.
CDN_SUFFIXES = (".cdninstagram.com", ".fbcdn.net")
BROWSER_UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")


def cdn_ok(url) -> bool:
    from urllib.parse import urlparse

    try:
        u = urlparse(str(url or ""))
    except ValueError:
        return False
    host = (u.hostname or "").lower()
    return u.scheme == "https" and any(host.endswith(sfx) for sfx in CDN_SUFFIXES)


def fetch_cdn(url: str, dest: Path, limit: int = 3 * 1024 * 1024 * 1024) -> Path:
    """Download one media file from Instagram's CDN (signed URL, no cookies needed)."""
    import urllib.request

    if not cdn_ok(url):
        raise ValueError("media URL is not on Instagram's CDN")
    req = urllib.request.Request(url, headers={"User-Agent": BROWSER_UA, "Referer": "https://www.instagram.com/"})
    with urllib.request.urlopen(req, timeout=60) as r, dest.open("wb") as f:
        got = 0
        while True:
            chunk = r.read(256 * 1024)
            if not chunk:
                break
            got += len(chunk)
            if got > limit:
                raise ValueError("media file too large")
            f.write(chunk)
    if dest.stat().st_size == 0:
        raise RuntimeError("empty media file")
    return dest


def to_jpeg(src: Path, dest: Path, max_side: int = 1440) -> tuple:
    from PIL import Image

    im = Image.open(src).convert("RGB")
    im.thumbnail((max_side, max_side))
    im.save(dest, quality=90)
    return im.size


def post_date(taken_at):
    try:
        return datetime.fromtimestamp(int(taken_at)).strftime("%Y%m%d")
    except (TypeError, ValueError, OSError):
        return None


def process_post(code: str, url: str, media: dict, cfg: dict, log=print, progress=None) -> dict:
    """media: {items: [{type: image|video, url, poster, alt}], caption, creator, taken_at, source, complete}"""
    import random
    import time

    vault = Path(cfg["vault"])
    note = vault / "Reels" / f"{code}.md"
    if read_status(note) not in (None, "failed", "extracted", "removed"):
        return {"ok": False, "skipped": "note already processed by Claude; not overwriting"}
    items = [i for i in (media.get("items") or []) if isinstance(i, dict)][:20]
    if not items:
        raise RuntimeError("no media for this post")
    if len(items) == 1 and items[0].get("type") == "video" and cdn_ok(items[0].get("url")):
        # a single video read from the signed-in page (yt-dlp could not get it logged out): a Reel
        dl = Path(cfg["work_dir"]) / f"{code}.page.mp4"
        dl.parent.mkdir(parents=True, exist_ok=True)
        try:
            (progress or (lambda s: None))("download")
            fetch_cdn(items[0]["url"], dl)
            return process(code, canonical(code), cfg, local_video=dl, log=log, progress=progress,
                           info={"uploader": media.get("creator"), "description": media.get("caption"),
                                 "upload_date": post_date(media.get("taken_at"))})
        finally:
            dl.unlink(missing_ok=True)
    evid = vault / "_evidence" / code
    frames_dir = evid / "frames"
    work = Path(cfg["work_dir"]) / code
    work.mkdir(parents=True, exist_ok=True)
    step = progress or (lambda s: None)
    try:
        if frames_dir.exists():
            shutil.rmtree(frames_dir)
        frames_dir.mkdir(parents=True)
        frames, segments, notes, engines = [], [], [], set()
        offset, n, first_video, lang = 0.0, 0, None, None
        step("download")
        for k, it in enumerate(items, 1):
            if k > 1:
                time.sleep(random.uniform(0.4, 1.2))  # unhurried, one file at a time
            alt = (it.get("alt") or "").strip()[:600]
            vurl = it.get("url") if it.get("type") == "video" else None
            if vurl and cdn_ok(vurl):
                log(f"[{code}] slide {k}: video")
                video = fetch_cdn(vurl, work / f"s{k:02d}.mp4")
                first_video = first_video or video
                dur = probe_duration(video)
                step("transcribe")
                (work / f"s{k:02d}").mkdir(exist_ok=True)  # own folder: one audio.wav per slide
                tr = transcribe(video, cfg, work / f"s{k:02d}")
                engines.add(tr.get("engine"))
                lang = lang or tr.get("language")
                for sgm in tr.get("segments", []):
                    segments.append({"start": sgm["start"] + offset, "end": sgm["end"] + offset,
                                     "text": sgm["text"], "slide": k})
                sub = work / f"frames_s{k:02d}"
                vcfg = {**cfg, "max_frames": min(int(cfg.get("max_frames", 12)), 8)}
                for fr in extract_frames(video, dur, sub, vcfg):
                    n += 1
                    name = f"f{n:02d}_s{k:02d}_t{int(fr['t']):04d}.jpg"
                    (sub / fr["file"]).rename(frames_dir / name)
                    frames.append({"file": name, "t": fr["t"], "slide": k, "video": True, "alt": alt,
                                   "label": f"slide {k} {mmss(fr['t'])}"})
                offset += dur
                continue
            src = it.get("url") if it.get("type") != "video" else it.get("poster")
            if not cdn_ok(src):
                notes.append(f"slide {k}: no downloadable media")
                continue
            log(f"[{code}] slide {k}: image")
            raw = fetch_cdn(src, work / f"s{k:02d}.img")
            n += 1
            name = f"f{n:02d}_s{k:02d}.jpg"
            to_jpeg(raw, frames_dir / name)
            frames.append({"file": name, "t": 0, "slide": k, "alt": alt, "label": f"slide {k}",
                           **({"video": True, "poster_only": True} if it.get("type") == "video" else {})})
            if it.get("type") == "video":
                notes.append(f"slide {k}: video, only its cover image was available")
        if not frames:
            raise RuntimeError("could not download any slide of this post")
        step("ocr")
        engine = None
        for f in frames:
            f["ocr"], f["ocr_engine"] = ocr_image(frames_dir / f["file"])
            engine = engine or f["ocr_engine"]
        has_sheet = contact_sheet(frames_dir, frames, evid / "contact_sheet.jpg", max_tiles=16)
        step("preview")
        if first_video:
            keep_clip(cfg, code, first_video, evid)
        slides = len({f["slide"] for f in frames})
        engines.discard(None)
        transcript = {"engine": ", ".join(sorted(engines)) or None, "language": lang, "segments": segments,
                      "note": ("static post, no audio" if not engines else "audio from the post's video slides")}
        meta = {
            "shortcode": code, "source_url": url, "media": "post", "slides": slides,
            "creator": media.get("creator"), "caption": media.get("caption"),
            "upload_date": post_date(media.get("taken_at")), "duration_s": round(offset, 1),
            "saved_at": now_iso(), "pipeline": VERSION, "ocr_engine": engine,
            "media_source": media.get("source"), "complete": bool(media.get("complete")),
            "alts": [{"slide": f["slide"], "alt": f["alt"]} for f in frames if f.get("alt")],
            **({"warnings": notes} if notes else {}),
        }
        (evid / "meta.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False))
        (evid / "transcript.json").write_text(json.dumps(transcript, indent=2, ensure_ascii=False))
        (evid / "ocr.json").write_text(json.dumps(
            [{k: f.get(k) for k in ("file", "t", "slide", "video", "alt", "ocr", "ocr_engine")} for f in frames],
            indent=2, ensure_ascii=False))
        note.parent.mkdir(parents=True, exist_ok=True)
        note.write_text(build_note(code, meta, transcript, frames, has_sheet), encoding="utf-8")
        return {"ok": True, "media": "post", "slides": slides, "frames": len(frames),
                "segments": len(segments), "ocr_engine": engine, "warnings": notes}
    finally:
        shutil.rmtree(work, ignore_errors=True)
