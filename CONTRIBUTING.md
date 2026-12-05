# Contributing

Thanks for taking a look. Issues and pull requests are welcome.

- **Bugs:** open an issue with what you did, what you expected and what happened. Logs live in `~/.reels-brain/brain.log`; remove any keys or tokens before pasting.
- **Pull requests:** keep them focused. For the web app run `cd _system/web && npm ci && npm run typecheck && npm run build`. For the pipeline, keep it standard-library Python where possible (3.11+).
- **Never commit captures.** `Reels/`, `_evidence/`, `_archive/` and `Digest.md` hold other people's captions, transcripts and frames and are ignored on purpose. Example notes go in the demo folders with `reels: []`.
- **Providers:** a new AI provider is one entry in `llm.REGISTRY` plus, if you have verified figures, an entry in `model_facts.json` with its source and date.

The architecture is described in the README; the note-writing rules in `_system/PROCESSING_GUIDE.md`.
