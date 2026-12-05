# Chrome Web Store listing (draft, not submitted)

**Name:** Reels to Second Brain
**Category:** Productivity
**Language:** English

**Short description (≤132 chars)**
Turn the Instagram Reels and posts you save into notes on your own computer. Talks only to a local app on 127.0.0.1. No accounts, no cloud.

**Detailed description**
You save Reels about tools, ideas and techniques, then never watch them again. This extension is the capture half of a local-first "second brain".

When you save a Reel on instagram.com (the bookmark, the ⋯ menu, a collection, or ⌥⇧S), the extension sends just that Reel's link to a companion app running on your own computer at 127.0.0.1. For a photo or carousel post it also sends the post's image links, alt text and caption, reading the post in a background tab if not every slide was on screen. The app downloads and transcribes the Reel (or reads every slide of the post), writes plain-language notes into your Obsidian vault, and links them into an idea map.

When you remove an idea from the map, the extension can un-save that Reel for you: next time your browser is open, it opens the Reel in a background tab, taps the bookmark once, and closes the tab.

• Sends only the saved post's link and media links, and only to 127.0.0.1 (your own machine)
• No sign-in, no cookies read, no analytics, no remote servers
• Works with your normal Instagram session; never signs in for you
• Requires the free companion app (macOS), set up from the project's README

**Single purpose (for review)**
Send the URL of an Instagram Reel or post the user saves (and, for photo posts, its image links, alt text and caption) to a companion app on the user's own computer, and un-save posts the user removes in that app.

**Permission justifications**
- `storage`: keeps the pairing token for the local app and a retry queue of links when the app is offline.
- `alarms`: retries queued links every minute while the app is offline, and checks the local un-save queue every 30 minutes.
- Host `http://127.0.0.1:8765/*`: the only server the extension talks to, the companion app on the user's own computer.
- Content script on `https://www.instagram.com/*`: detects the user's own save action and reads the saved post's link and media from the page; reads a saved carousel in a background tab; performs the un-save tap the user asked for in the app.
- Content script on `http://127.0.0.1:8765/*`: lets the local app ask the extension to run an un-save right away.

**Remote code:** none. **Data sale / transfer:** none.

**Screenshots:** `screenshots/` (1280×800). Retake the map one by hand once it has settled for a cleaner frame.
**Icon:** `../icons/icon-128.png`.

## Before submitting (owner)
1. Pay the one-time $5 developer registration at the Chrome Web Store developer dashboard.
2. Paste the public URL of `_system/extension/store/PRIVACY.md` on GitHub as the privacy policy.
3. Upload `dist/reels-to-second-brain-<version>.zip`.
4. Expect reviewers to ask how to test it: it does nothing without the local app. Consider "Unlisted" visibility, and give reviewers short setup steps or a screen recording.
5. Automating a tap on instagram.com may conflict with Instagram's terms. The un-save runs only for Reels the user removed, one at a time and spaced out, but it is the owner's call.
