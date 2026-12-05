# Development Guide

## Prerequisites
- **Python 3** (standard library only — zero pip/npm packages required)
- **Google Chrome** or **Chromium** (used by the automated headless test harness)
- **Make** (optional convenience wrapper around the Python scripts)

## Project Structure

```text
video-speed-controller-extension/
├── manifest.json             # Chrome / Edge Manifest V3 definition
├── shared.js                 # Shared constants, clamping, formatting, host helpers
├── page-hook.js              # MAIN-world hook (closed Shadow DOM, anti-reset lock)
├── content.js                # ISOLATED-world controller (overlay, shortcuts, observers)
├── background.js             # MV3 service worker (storage, cross-frame sync, badge)
├── popup.html / .css / .js   # Toolbar popup UI
├── icons/                    # Generated 16px, 48px, 128px PNG icons
├── scripts/
│   ├── generate_icons.py     # Deterministic PNG icon generator
│   ├── lint.py               # Manifest, asset, HTML ref, and MV3 CSP hygiene validator
│   └── package.py            # Reproducible dist/*.zip packager with SHA-256
├── tests/
│   └── verify_extension.py   # Headless Chromium unit + DOM + worker + popup test suite
├── docs/
│   ├── ARCHITECTURE.md       # Deep-dive system design and message protocol
│   └── DEVELOPMENT.md        # This guide
├── .github/workflows/ci.yml  # GitHub Actions CI pipeline
├── Makefile                  # Unified developer commands
├── CHANGELOG.md              # Release history
└── README.md                 # End-user quick start and overview
```

## Common Commands

```bash
# Run static manifest, icon, HTML, and MV3 CSP checks
make lint

# Run full headless Chrome verification suite
make test

# Run lint + test together
make check

# Regenerate icons/icon16.png, icon48.png, icon128.png
make icons

# Build a clean distributable ZIP in dist/ (runs check first)
make package

# Clean dist/ and Python caches
make clean
```

If Chrome/Chromium is installed in a non-standard location, pass `CHROME_BIN`:

```bash
CHROME_BIN=/path/to/chromium make test
```

## Loading Locally During Development
1. Open `chrome://extensions` (Chrome) or `edge://extensions` (Edge).
2. Enable **Developer mode**.
3. Click **Load unpacked** and choose this project folder.
4. After making edits:
   - Click the **Reload** icon on the extension card in `chrome://extensions`.
   - Refresh the target web tab so the updated `document_start` scripts inject cleanly.

## Debugging Each Context
- **Service Worker (`background.js`)**: Open `chrome://extensions` → click **Service worker** (blue link) on the extension card to inspect logs, `chrome.storage.local`, and message traffic.
- **Page & Iframes (`content.js`, `page-hook.js`)**: Open DevTools (`Cmd+Option+I`) on the video tab. Use the Console context dropdown to switch between `top`, any embedded `<iframe>`, and the `Video Speed Controller` isolated world.
- **Toolbar Popup (`popup.js`)**: Right-click the extension toolbar icon → **Inspect popup**.

## Release Checklist
1. Update `"version"` in `manifest.json`.
2. Add an entry to `CHANGELOG.md`.
3. Run `make package` (executes `lint`, `test`, and builds `dist/video-speed-controller-v<version>.zip`).
4. Verify the packaged ZIP loads cleanly in Chrome/Edge via unpacked extraction or store upload.
