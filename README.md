# Video Speed Controller

A lightweight Chrome & Microsoft Edge (Manifest V3) extension that adds universal playback speed controls (`0.25x` – `4x`) to HTML5 video and audio on any website.

## Features
- **Works automatically on any site**: Enabled by default everywhere, remembers per-site playback speed across lessons/pages (including SPA route transitions) and reloads, and includes a one-click per-site disable toggle.
- **Zero clutter on non-media pages**: The floating overlay and keyboard shortcuts stay dormant until a `<video>` or `<audio>` element is detected.
- **Handles virtually any web player**: Controls `<video>` and `<audio>` elements directly on the page, inside open or closed Shadow DOM web components, and inside cross-origin embedded iframes (Vimeo, YouTube, HLS/DASH, Bunny/Cloudflare Stream, Wistia, SCORM, etc.).
- **Lock speed (anti-reset)**: Intercepts player scripts that attempt to reset `playbackRate` back to `1x` while a custom speed is active.
- **Natural voice pitch**: Keeps `preservesPitch` enabled so voices stay clear at `1.5x`–`3x`.
- **Three ways to control speed**:
  - **Floating on-page pill**: Compact, draggable controller in the bottom-right corner with `−`, `+`, and quick presets (`1x`–`3x`).
  - **Toolbar popup**: Fine `0.25x`–`4x` slider, presets, live detected video count across frames, per-site toggle, and settings.
  - **Keyboard shortcuts** (active on pages with detected media, including fullscreen frames):
    - `]` or `D` — Increase speed (`+0.25x` default step)
    - `[` or `S` — Decrease speed (`-0.25x` default step)
    - `\` or `R` — Toggle between `1x` and your last custom speed

## Install (30 seconds)

### Google Chrome
1. Open `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked**
4. Select `/Users/ranjanbinwani/video-speed-controller-extension`
5. Refresh any open video tab

### Microsoft Edge
1. Open `edge://extensions`
2. Turn on **Developer mode** (left sidebar)
3. Click **Load unpacked**
4. Select `/Users/ranjanbinwani/video-speed-controller-extension`
5. Refresh any open video tab

## How It Works (Summary)
The extension pairs a **`MAIN`-world hook** (`page-hook.js`) with an **`ISOLATED`-world controller** (`content.js`) injected at `document_start` across all frames, coordinated by a **Manifest V3 service worker** (`background.js`):
- `page-hook.js` hooks `attachShadow`, `play`, and `playbackRate`/`defaultPlaybackRate` before player JS runs so closed Shadow DOM players are reachable and player resets to `1x` are blocked when **Lock speed** is active.
- `content.js` monitors SPA DOM changes and media events, renders the Shadow DOM floating pill in the top frame when media is detected, and listens for keyboard shortcuts in every frame.
- `background.js` resolves each frame's top-level host via `sender.tab.url` (so cross-origin video iframes inherit the parent site's speed and enabled setting), persists per-site speeds in `chrome.storage.local`, updates the toolbar badge, and broadcasts updates to all frames.

For diagrams, the full message protocol, and storage schema, see **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

## Development & Infrastructure
Zero external npm or pip dependencies — everything runs on Python 3 + Chrome/Chromium:

```bash
make lint      # Validate manifest.json, icons, HTML references, and MV3 CSP hygiene
make test      # Run headless Chromium test suite (shared, page-hook, content, background, popup)
make check     # Run lint + test
make icons     # Regenerate 16px, 48px, and 128px PNG icons
make package   # Run checks and build dist/video-speed-controller-v<version>.zip
```

See **[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)** for debugging workflows and release steps.

## Troubleshooting
- **Overlay disappeared after clicking "Hide"**: Open the extension toolbar popup and toggle **On-page overlay** off and back on (or refresh the page).
- **Speed keeps reverting to 1x**: Ensure **Lock speed** is enabled in the extension popup, then refresh the tab so the `document_start` hook installs before the player loads.
- **Video not detected yet**: Click **Re-scan** in the popup or press Play on the video; speed applies automatically as soon as playback starts.

## Privacy
- All settings and per-site speeds are stored locally in `chrome.storage.local`.
- No analytics, no telemetry, and no external network requests.
- Stays invisible on pages without media and can be disabled per-site with one click.

