<p align="center">
  <img src="_system/readme/assets/hero.webp" alt="An idea graph rotating in 3D: each sphere is an idea note, coloured by type" width="100%">
</p>

<h1 align="center">Second Brain</h1>

<p align="center">
  <b>Every Reel and post you save becomes an idea on a living map in Obsidian.</b><br>
  <sub>Captured in your browser · extracted on your Mac · written up by free AI tiers · explored in the Brain Map</sub>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS-Apple%20Silicon-8b7cf6?style=flat-square&labelColor=0e1014" alt="macOS, Apple Silicon">
  <img src="https://img.shields.io/badge/runs-local--first-6ea8fe?style=flat-square&labelColor=0e1014" alt="local-first">
  <img src="https://img.shields.io/badge/AI-6%20providers%2C%20free%20tiers%20first-4ade80?style=flat-square&labelColor=0e1014" alt="six AI providers, free tiers first">
  <img src="https://img.shields.io/badge/video%20kept-0%20MB-f5a623?style=flat-square&labelColor=0e1014" alt="no video kept">
  <img src="https://img.shields.io/badge/license-MIT-c084fc?style=flat-square&labelColor=0e1014" alt="MIT licence">
</p>

<br>

You save Reels about AI, tools and ideas, then never look at them again. **Second Brain** fixes that. Each save turns into nodes on a map: one per idea, tool, technique or experiment. A node explains the idea well enough that you never need to rewatch the Reel, and keeps one link back to it.

Nothing waits for you. Save a Reel and a minute later it has been downloaded, transcribed, OCR'd, fact-checked against real sources and written into the map. The **Brain Map** plays the Reel beside each note, straight from Instagram, so nothing heavy stays on your Mac.

<br>

## Highlights

<table>
<tr>
<td width="50%" valign="top">

**🎯 Zero-effort capture**<br>
Save the way you always do: bookmark, the ⋯ menu, a collection, <kbd>⌥</kbd><kbd>⇧</kbd><kbd>S</kbd>. The browser extension (Brave, Chrome or Edge) only sends the URL to `127.0.0.1`. Photo and carousel posts are read from the page you are already signed in to.

</td>
<td width="50%" valign="top">

**🔬 Evidence first**<br>
Whisper on the GPU, scene-aware frames, Apple Vision OCR and a contact sheet for every save. The AI writes on top of that evidence and never edits it. Every claim is either backed by a source or marked *(unverified)*.

</td>
</tr>
<tr>
<td valign="top">

**🧠 Six AI providers, your choice**<br>
Gemini, Groq, NVIDIA, SambaNova, DeepSeek and OpenAI. Turn each on or off, set the order, pin a model. A provider whose daily quota is spent is skipped until it resets, and if every one is spent the save waits and resumes by itself.

</td>
<td valign="top">

**📊 Usage and advanced stats**<br>
Each model's share of its daily allowance shows as a filled tube. **Advanced stats** compares the providers on quality, speed, free headroom, price, context and what your own Mac measured, and suggests an order you can apply in one click.

</td>
</tr>
<tr>
<td valign="top">

**🪶 No video on disk**<br>
The Reel is downloaded only to be processed. The player streams it from Instagram's CDN through a local redirect that refreshes the signed link when it expires.

</td>
<td valign="top">

**📝 Your own remarks**<br>
Hover a node: its score floats above the card as a filling ring, and resting on **Remark** swaps the card to your own note on that idea. Click to edit. Remarks live in the note's frontmatter, so Obsidian sees them too.

</td>
</tr>
</table>

<br>

## The flow

<p align="center">
  <img src="_system/readme/assets/pipeline.svg" alt="Pipeline: Capture in the browser, Extract on the Mac, Understand with free AI tiers on every save, Map in Obsidian" width="100%">
</p>

| | Stage | What happens |
|---|---|---|
| **01** | Capture | The extension notices a save and sends the URL with a pairing token. For a photo or carousel post it reads the images, alt text and caption from the signed-in page. |
| **02** | Extract | A launchd service downloads the Reel logged out with yt-dlp (one at a time, spaced out), transcribes it with Whisper, samples frames at cuts, OCRs them and builds a contact sheet. The download is deleted; the AI pass gets a temporary clip that is deleted once its notes are written. |
| **03** | Understand | A vision model watches the clip or reads the frames and lists the claims worth checking. Web search, GitHub READMEs and Wikipedia gather sources, and a judge checks each claim against those documents only. Notes are written in the house style and QA'd: links without evidence are removed and every note is marked for review. The rules are in [`PROCESSING_GUIDE.md`](_system/PROCESSING_GUIDE.md). |
| **04** | Map | Nodes land in `Concepts/`, `Tools/`, `Techniques/` and `Ideas/` with typed, directed links and a 0–100 score built from value, hype, your interest and how central the idea is. |
| **05** | Explore | The Brain Map at `http://127.0.0.1:8765` or as a pane inside Obsidian. Read a note beside its Reel, flip **Watched** when done, leave a remark. Removing a node can also un-save its Reel on Instagram. |

<br>

## Inside the app

<table>
<tr>
<td width="62%" valign="top">
  <img src="_system/readme/assets/home.webp" alt="Home: a pipeline of saves in progress, a Needs attention list and the ideas to try next">
  <p><sub><b>Home.</b> Every save moving through the pipeline, what needs attention and the best ideas to try next.</sub></p>
</td>
<td width="38%" valign="top">
  <img src="_system/readme/assets/settings.webp" alt="Settings: AI providers with keys, usage and quota status">
  <p><sub><b>Settings.</b> Provider order, on/off, keys, models and live usage.</sub></p>
</td>
</tr>
</table>

<br>

## Run it

Requirements: an Apple Silicon Mac, Homebrew, Python 3.11+, Node 20+, Obsidian, and a Chromium browser.

```bash
brew install ffmpeg
git clone https://github.com/Charon-68/reels-second-brain.git
cd reels-second-brain
bash _system/pipeline/install_mac.sh          # venv, pairing token, launchd service
(cd _system/web && npm ci && npm run build)   # the Brain Map app
```

1. **Vault:** open this folder (or a parent folder) as a vault in Obsidian. The five demo notes show up on the map; delete them whenever you like.
2. **Extension:** install it as described in [Install the browser extension](#install-the-browser-extension) below, then paste the token from `~/.reels-brain/config.json` into the extension's options.
3. **Keys:** open `http://127.0.0.1:8765` → **Settings → Add key** for any provider (Gemini or Groq are good free starts). Keys stay in `~/.reels-brain/config.json` (mode 600).
4. **Obsidian pane:** copy `_system/obsidian-plugin/brain-map` to `<vault>/.obsidian/plugins/brain-map`, enable it under Community plugins, and optionally enable the CSS snippet from `_system/obsidian/`.
5. Save Reels as usual. They show up on the map by themselves.

### Install the browser extension

The extension isn't in a browser store yet. It's free to install by hand, and works in Chrome, Brave, Edge, Arc, Opera and other Chromium browsers.

1. Download `reels-to-second-brain-<version>.zip` from the [latest release](https://github.com/Charon-68/reels-second-brain/releases/latest) and unzip it into a folder you'll keep. The browser loads it from there, so don't delete or move that folder.
2. Open the extensions page: `chrome://extensions`, `brave://extensions` or `edge://extensions`.
3. Turn on **Developer mode** (a switch, usually top right).
4. Click **Load unpacked** and choose the unzipped folder (the one that contains `manifest.json`).
5. Pin it from the puzzle-piece menu if you want the toolbar button, then open its **Options** and paste your token.

Already cloned the repo? You can skip the download and choose `_system/extension` in step 4.

**Updating:** download the new zip, replace the folder's contents, then press the reload icon on the extension's card. Your token is kept. Chrome may show a "developer mode extensions" reminder at startup; that's normal for hand-installed extensions.

<details>
<summary><b>CLI</b></summary>

```bash
B=~/.reels-brain/venv/bin/python; A=~/.reels-brain/app/brain.py
$B $A status                 # queue counts
$B $A add <url> ...          # queue by hand
$B $A import-export <file>   # backfill from Instagram's data export
$B $A retry <code>           # re-queue a failed save
$B $A ai <code>              # run the AI pass on one save now
$B $A set-key gemini         # store a key from the terminal (hidden prompt)
$B $A digest                 # rebuild Digest.md
```
</details>

<details>
<summary><b>Layout</b></summary>

```
Concepts/  Tools/  Techniques/  Ideas/     the map (demo notes to start)
Reels/<code>.md                            evidence + analysis per save (local only, gitignored)
_evidence/<code>/                          transcript, OCR, frames, contact sheet (local only, gitignored)
_system/pipeline/                          brain.py, extract.py, processor.py, llm.py, usage.py, research.py, model_facts.json
_system/web/                               the Brain Map app (Vite + React + Canvas2D)
_system/extension/                         browser extension (MV3)
_system/obsidian-plugin/brain-map/         the Obsidian pane
_system/templates/  PROCESSING_GUIDE.md    note format and writing rules
~/.reels-brain/                            config, keys, state, usage, temporary clips (outside the repo)
```
</details>

<br>

## AI providers

All six are optional. Add any keys you like in **Settings**, order them, switch them on or off, and pin a model if you want. Each key is checked by listing the provider's models, which uses none of your quota. Published limits change often; `model_facts.json` records the figures shown in Advanced stats with their sources and date.

| Provider | Can do | Free tier (checked Dec 2026) |
|---|---|---|
| **Google Gemini** | video · vision · text | Flash models, a small daily cap per model; free-tier prompts may be used for training |
| **Groq** | vision · text · web search | No card; per model about 1,000 requests and 200k tokens a day |
| **NVIDIA NIM** | vision · text | Free developer key, about 40 requests a minute, trial use |
| **SambaNova** | vision · text | Small free allowance; may need a card |
| **DeepSeek** | text | Paid, inexpensive, half price off-peak |
| **OpenAI** | vision · text | Paid; not included in ChatGPT plans |

<br>

## Privacy, copyright and what's not in this repo

- **Local first.** Notes are Markdown, state is JSON, there is no database or cloud service. The extension talks only to `127.0.0.1`.
- **No account risk by design.** Nothing logs into Instagram and nothing polls it. Downloads are logged out, spaced out and limited to your own saves.
- **Your captures stay yours.** Captions, transcripts, frames and Reel notes are other people's content and your saves are private, so `Reels/`, `_evidence/`, `_archive/` and `Digest.md` are gitignored. This repo contains the code, the method and a demo vault only.
- Downloading from Instagram may conflict with its terms of use. This tool is meant as a personal archive of your own saves; you are responsible for how you use it.

<br>

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under [MIT](LICENSE); bundled third-party work is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
