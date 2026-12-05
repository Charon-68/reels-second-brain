# Processing guide (for Claude)

You are maintaining an AI engineer's technical second brain. The owner is not a content creator: ignore hooks, virality, scripts, engagement. Value = technical novelty, learning value, implementation potential, relevance to AI engineering.

Trigger: new saves are processed automatically by the AI pass (`_system/pipeline/processor.py`). A vision model watches the clip or reads the frames. `research.py` gathers sources (web search, GitHub READMEs, Wikipedia) and a judge checks each claim against those only. Then the notes are written. Each stage tries the providers enabled in Settings in the owner's order (Gemini, Groq, NVIDIA, SambaNova, DeepSeek, OpenAI), skipping any whose daily quota is used up. It follows this guide, and its output carries `generated_by:` and `review: pending` until the owner marks it reviewed on the Brain Map Home page. Claude Code can still do the pass by hand: the owner says "process my inbox" (or similar). Inbox = every note in `Reels/` with `status: extracted`. Notes with `status: failed` are reported, not processed.

## Hard rules
1. **Never edit** the *Caption*, *What is said* or *What is shown* sections, or anything in `_evidence/`. They are source evidence. Only fill the sections marked `_pending_`, plus frontmatter `title`, `aliases`, `topics`, `priority`, `status`. Also replace the H1 with the new title and the "Extracted, not yet read" callout with `> [!success] Processed by Claude on <date>`.
2. **Never invent** commands, code, URLs, versions, benchmark numbers or API names. If something is not clearly in the transcript, caption or a frame, write "not stated" or "unreadable". If OCR is garbled, open the frame; if the frame is unreadable, say so.
3. Keep source and interpretation separate. Every claim you record carries a tag: `[said]` (creator says it, timestamp), `[shown]` (visible on screen, timestamp), `[claimed]` (creator asserts, unverified), `[verified: URL]` (you checked an independent source), `[inferred]` (your reasoning), `[unclear]`.
4. Do not rename note files. The file name is the Reel shortcode. Set a human `title:` in frontmatter and keep the shortcode as an alias.
5. Do not discard an unusual idea because it is not immediately actionable; record it under Ideas.
6. **OCR is weakest on exactly the text that matters**: links, package names, handles, small README text (trial: `@comfyorg/sdk` was read as "coatyan/sde"). Any name, URL, package or version you record must be read off the frame image, never copied from OCR alone. Say in the bullet when the frame corrected the OCR.
7. Frames are often only 360–720 px wide (Instagram serves low resolutions without login). If small text or a diagram is unreadable, say "unreadable at this resolution" and do not guess. Readable headings/labels can still be recorded.
8. `[verified: URL]` means you read that page (or a search result that quotes it). If you relied on a search summary rather than the page, write "(search summary)". Primary sources (repo, official docs, paper) beat news write-ups; cite secondary sources as supporting only.
9. Do not copy long install/run commands from a repo into notes. They go stale. Link the README and list requirements instead; copy a command only if it was shown in the Reel itself.

## Per Reel (and per post)

Image posts (`media: post` in the Reel note) have slides instead of a video: read every slide image, cite `(slide N)` where a Reel would use m:ss, and use Instagram's alt text only as a hint.

1. Read the note. View `_evidence/<code>/contact_sheet.jpg` first (one image = whole Reel).
2. Open individual frames (`_evidence/<code>/frames/...`) only where it matters: code, terminal output, diagrams, architecture, UI, benchmarks, config, URLs, or where OCR looks wrong/short. Do not open every frame.
3. Fill **Extracted**: concepts, tools/models/libraries/repos/papers/URLs, commands, code (verbatim only), steps, architectures. One bullet each with a tag and `(m:ss)`.
4. Fill **Interpretation**: what this means, how it fits what the owner builds, what is missing, ideas to try. Lead with the reusable technical idea, not the use case shown (a meme tutorial may hide a useful architecture). State whether it runs on the owner's Mac (Apple Silicon, no NVIDIA GPU); if it needs CUDA, say so.
5. Fill **Verification**: for each important factual claim, try to verify it (web search, repo/paper/docs). Record `[verified: URL]`, `[claimed]` or `[unclear]`. Say what you did not check. When the creator says "link in the comments/bio/notes", the link is not in the evidence: search for the primary source and say it was found independently.
6. Fill **Related** with `[[wikilinks]]` by note name (e.g. `[[Openjutsu]]`, not `[[Tools/Openjutsu]]`); Reel links use `[[Reels/<code>]]`.
7. Fill **Key points** (top of the note) last, once everything below is done. It is the short summary inside the Reel note (backup to the map). Rules:
   - 3 to 5 bullets, each one line (about 25 words max), each starting with a bold label: **Learned:**, **Idea:** / **Idea pitched:**, **Resource:** (with link), **Try it:**, **Pattern:**, **Steal for this vault:**, **Verdict:**.
   - Always end with **Verdict:** (verified / hype / needs CUDA / runs on the Mac / gated link).
   - No evidence tags or timestamps here; every bullet must be backed by the sections below. Write "(unverified)" for anything not verified.
   - Link the idea notes (`[[...]]`) and the main resource URL. No filler, no restating the caption.
8. Set frontmatter: `title`, `aliases: ["<shortcode>"]`, `topics` (lowercase-hyphenated, reuse existing ones), `priority`, `status: processed`.

Priority scale: 5 = directly usable in current work or a strong new technique; 4 = solid technique/tool worth trying soon; 3 = useful reference, one good idea inside; 2 = minor, mostly known; 1 = no technical content (music, pure hype). Priority 1 Reels still get processed briefly; they are the only Reels that may produce no idea note.

## Idea notes (the map) — this is the product
The owner opens Obsidian's graph and sees only these notes. Each node is one idea, tool, technique or resource. Reel notes and `_evidence/` are backup, hidden from the graph.

- Folders: `Concepts/`, `Tools/`, `Techniques/`, `Ideas/` (experiments to try). One idea per note; the file name is the idea's plain name.
- **Every Reel produces at least one node.** Pull out the ideas, tools, resources and anything genuinely interesting that was said, not just the headline.
- **Written for the owner, not about the video.** Never write "the Reel says", "the creator shows", "the video claims", timestamps or evidence tags. The only mention of the video is the single `[Instagram reel ↗](url)` line at the bottom.

### Tone: explain it like a good creator would, but to one smart friend
The owner found compressed bullet lists hard to follow. Write the way the best Reels explain things: in flowing, plain sentences that say **what it is, how it works, why it is built that way, and how to get and use it**. Short paragraphs first; numbered steps where there is a real sequence; bullets only for lists of links or follow-ups. Define jargon the first time in a few words. Connect ideas with "so", "because", "which is why". Aim for 150–350 words; shorter is fine when the idea is small. No hype words, no filler, no restating the caption. Reference: `Tools/Openjutsu.md` (in a fresh install, the demo notes such as `Concepts/Zettelkasten.md`).

### Format (copy `_system/templates/<Type>.md`)
- frontmatter `reels: ["<code>"]` (traceability; add codes when another Reel supports the note);
- 1–2 opening paragraphs: what it is and why it matters (no heading);
- **How it works** (explanation, numbered steps if sequential);
- **What you need** / **Try it** (hardware, cost, whether it runs on the owner's Apple Silicon Mac, licence catches) — Ideas notes use **Try it** with a small concrete experiment;
- **Get it** (real links with one line on what is there); **Follow up** (questions worth chasing);
- **Related** (`[[wikilinks]]` to other idea notes only, both ways), then the Instagram link.
- Leave out any section with nothing real in it. No H1 (Obsidian shows the file name), no other sections. Bold labels, not `##` headings, to keep the page quiet.

### Map fields (frontmatter, read by the Brain Map)
- `value: 1-5`: how useful the idea is to the owner (same scale as Reel priority). `hype: 1-5`: how much attention it gets in the market right now. The score blends `hype` with live GitHub stars and Hacker News points.
- Typed edges, only where the plain link would be inferred wrongly. Each is a list of wikilinks: `implements`, `enables`, `uses`, `applies`, `part_of`, `alternative_to`, `related`. Example: `alternative_to: ["[[Higgsfield Genjutsu]]"]`. Without them the map infers the type from the folders (Tool→Concept implements, Tool→Technique/Idea enables, Technique→Concept applies, Idea→Technique uses, otherwise related).
- `watched:` is the owner's toggle. Never set it yourself.

### Accuracy (unchanged)
- Write only what the evidence or a source you actually read supports. Mark unchecked claims "(unverified)"; call out hype plainly ("its own README retracts…"). Detailed tags stay in the Reel note.
- **Search before creating.** If a node for the idea exists, weave the new facts into its text, add the Reel code to `reels:`, and add a second Instagram link line. Never duplicate a node.
- Link liberally between idea notes: edges are what make the map useful.

## Answering questions across the vault
Search `Reels/`, `Concepts/`, `Tools/`, `Techniques/`, `Ideas/`. Cite the Reel note and timestamp. Say when the answer rests on unverified claims. When asked for gaps or experiments, propose small concrete projects and create an `Ideas/` note if the owner wants it.

## Housekeeping
After a batch, rebuild the digest: `~/.reels-brain/venv/bin/python ~/.reels-brain/app/brain.py digest`. Then report: processed count, new/updated notes, failed Reels, claims you could not verify.
