# Changelog

All notable changes to **Video Speed Controller** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-05

### Added
- Chrome & Microsoft Edge Manifest V3 extension enabling `0.25x`–`4x` playback speed control on any website with per-site memory and enable/disable toggle.
- `MAIN`-world `page-hook.js` supporting direct `<video>`/`<audio>`, open/closed Shadow DOM players, and anti-reset speed locking (`playbackRate` & `defaultPlaybackRate`).
- `ISOLATED`-world `content.js` injected across `all_frames` (including cross-origin iframes and `blob:`/`about:blank` fallback origins) with SPA `MutationObserver`, capture-phase media listeners, keyboard shortcuts (`[`/`]`/`\` and `S`/`D`/`R`), HUD toast, and Shadow DOM floating pill overlay.
- `background.js` MV3 service worker handling `chrome.storage.local` persistence, cross-origin iframe host resolution, multi-frame media aggregation, and live toolbar badge updates.
- Toolbar popup UI (`popup.html`, `popup.css`, `popup.js`) with `0.25x`–`4x` slider, speed presets, frame detection status, and settings controls.
- Project infrastructure: deterministic PNG icon generator (`scripts/generate_icons.py`), static validator (`scripts/lint.py`), reproducible ZIP packager (`scripts/package.py`), `Makefile`, GitHub Actions CI (`.github/workflows/ci.yml`), headless Chrome test suite (`tests/verify_extension.py`), and architecture/development documentation (`docs/`).
