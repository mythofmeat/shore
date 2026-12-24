Read a file or list a directory (relative paths resolve from your workspace).

Shore-specific behavior:
- Wikilinks (`[[name]]`, `![[name]]`) match non-hidden workspace files by exact case-sensitive name (with or without extension; text after `|` or `#` is ignored). Disambiguate with parent folders (`[[city/market]]`), workspace-root `/` (`[[/market]]`), or extension (`[[photo.png]]`). Exact names beat extensionless matches; text beats binary. `[[name/]]` matches a directory and returns its `INDEX.md` (if present) plus listing. Plain paths fall back to name lookup if not found.
- Markdown files (up to 1 MiB) automatically expand unique local image references (Markdown and `![[...]]`) inline.
- Images (PNG, JPEG, WebP, GIF up to 64 MiB; first frame for GIF) are scaled down by default; pass `original: true` for full resolution.
- Audio (WAV, MP3, AIFF, AAC, Ogg, FLAC, M4A) and video (MP4, WebM) up to 20 MiB are returned natively when supported; unsupported or oversized audio transcodes to MP3, and unsupported or oversized video returns its first frame.
