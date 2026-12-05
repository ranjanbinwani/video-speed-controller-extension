# Architecture — Video Speed Controller

This document explains how **Video Speed Controller** controls HTML5 video and audio playback speed reliably on any website—even when players hide speed controls, live inside cross-origin `<iframe>`s, render inside closed Shadow DOMs, swap videos in Single Page Applications (SPAs), or actively reset `playbackRate` back to `1x`.

## High-Level Component Diagram

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                          Chrome / Edge Browser                          │
│                                                                         │
│  ┌───────────────────────┐        chrome.runtime.sendMessage            │
│  │  Toolbar Popup        │ ───────────────────────────────────────┐     │
│  │  popup.html/css/js    │                                        ▼     │
│  └───────────────────────┘                              ┌───────────────────┐
│                                                         │  Service Worker   │
│  ┌───────────────────────────────────────────────────┐  │  background.js    │
│  │  Top Frame (e.g. https://example.com/lesson/1)    │  │  + shared.js      │
│  │  ┌────────────────────┐   CustomEvent (JSON)      │  │                   │
│  │  │ content.js         │ ◄───────────────────────► │  │  • Per-tab media  │
│  │  │ (ISOLATED world)   │   ┌────────────────────┐  │  │    counts by      │
│  │  │ • Floating Shadow  │   │ page-hook.js       │  │  │    frameId        │
│  │  │   DOM pill UI      │   │ (MAIN world)       │  │  │  • Resolves host  │
│  │  │ • Keyboard keys    │   │ • playbackRate     │  │  │    via tab.url    │
│  │  │ • MutationObserver │   │   setter lock      │  │  │  • Updates action │
│  │  └─────────┬──────────┘   │ • attachShadow()   │  │  │    badge          │
│  │            │              │   closed root hook │  │  │  • Broadcasts to  │
│  │  ┌─────────▼──────────┐   │ • play() hook      │  │  │    all frames     │
│  │  │ Cross-Origin Iframe│   └────────────────────┘  │  └─────────┬─────────┘
│  │  │ (Vimeo/YouTube/    │                           │            │
│  │  │  HLS/SCORM/etc.)   │ ◄── chrome.tabs.sendMessage (allFrames)┘
│  │  │ • content.js       │                           │            │
│  │  │ • page-hook.js     │                           │            ▼
│  │  │ • <video>/<audio>  │                           │  ┌───────────────────┐
│  │  └────────────────────┘                           │  │ chrome.storage    │
│  └───────────────────────────────────────────────────┘  │ .local            │
│                                                         └───────────────────┘
└─────────────────────────────────────────────────────────────────────────┘
```

## Core Mechanism

### 1. Native HTML5 Media Playback API
Virtually all modern web video players (native `<video>`, Video.js, Plyr, HLS.js, Shaka, Vimeo, YouTube, Wistia, Bunny/Cloudflare Stream, SCORM embeds) render HTML5 `<video>` (and occasionally `<audio>`) elements. Even when a site hides playback speed controls in its UI, the browser engine exposes:
- `HTMLMediaElement.prototype.playbackRate` — immediate playback speed (`0.25`–`4.0`)
- `HTMLMediaElement.prototype.defaultPlaybackRate` — rate restored on media source changes/reloads
- `media.preservesPitch` (plus vendor fallbacks) — keeps audio pitch natural at elevated speeds

### 2. Two-World Injection (`manifest.json`)
Both content scripts are injected with:
- `"run_at": "document_start"` — executes before the page or player JavaScript initializes.
- `"all_frames": true` — runs in the top document and every nested same-origin or cross-origin `<iframe>`.
- `"match_about_blank": true` and `"match_origin_as_fallback": true` — covers dynamically created `about:blank`, `blob:`, and `data:` player frames.

#### `page-hook.js` (`world: "MAIN"`)
Executes in the page's JavaScript world and installs three lightweight, non-invasive prototype hooks before site scripts run:
1. **Closed Shadow DOM Discovery (`Element.prototype.attachShadow`)**: Records any `mode: "closed"` shadow root in a `WeakRef` array so web-component players (e.g., Vidstack, Mux, Media Chrome) cannot hide `<video>` elements from speed updates. Dead references are pruned automatically so detached nodes can be garbage-collected.
2. **Immediate Catch on Play (`HTMLMediaElement.prototype.play`)**: Records the media element in a `WeakRef` list and applies the configured `playbackRate` right before invoking the native `play()`. This catches dynamically constructed or off-DOM media elements.
3. **Anti-Reset Speed Lock (`playbackRate` & `defaultPlaybackRate` descriptors)**: Captures the browser's original property descriptors before defining guarded accessors.
   - When the extension is **disabled** for the tab's host, `lockSpeed` is off, or speed is at default `1.0x`, every setter passes straight through to the native browser setter—zero interference with native player speed menus.
   - When **enabled** with `lockSpeed: true` and a non-`1x` target speed, writes originating from site/player code are intercepted and replaced with the user's chosen speed, while internal writes from `page-hook.js` bypass the guard via an `internalWrite` flag and call the saved native setter.

#### `content.js` (`world: "ISOLATED"`)
Runs in Chrome's isolated extension world inside every frame:
- **World Bridge**: Communicates with `page-hook.js` via JSON-stringified `CustomEvent` payloads (`vsc:cmd`, `vsc:report`, `vsc:ready`). Stringifying the `detail` avoids Chromium cross-world object wrapper issues.
- **Defense-in-Depth**: Also directly scans accessible DOM and open Shadow DOM media elements as a fallback.
- **SPA & Dynamic Player Support**: Combines a debounced `MutationObserver` on `document.documentElement`, capture-phase listeners for `play`, `playing`, `loadedmetadata`, `loadeddata`, `canplay`, `durationchange`, and `ratechange`, plus a lightweight 2-second check while visible. SPA route transitions automatically receive the site's saved speed.
- **Isolated On-Page Pill (Top Frame Only)**: Mounts a draggable floating speed pill inside an open Shadow DOM (`#vsc-overlay-host`) only when media is detected, so non-video pages stay uncluttered and site CSS never leaks in or out. On `fullscreenchange`, re-parents into `document.fullscreenElement` when a container element enters fullscreen.
- **Keyboard Shortcuts (All Frames)**: Captures `[` / `]` / `\` and `S` / `D` / `R` only on tabs/frames with detected media (preventing conflicts on text/web apps like GitHub or Gmail), and ignores events when focus is inside `<input>`, `<textarea>`, `<select>`, or `contentEditable` elements (checked via `event.composedPath()` to respect Shadow DOM inputs). Displays a brief translucent HUD toast in the active frame.

### 3. Cross-Origin Iframe Coordination (`background.js`)
Cross-origin video `<iframe>`s (e.g., an embedded Vimeo or Bunny Stream player inside a course site) cannot read `window.top.location.hostname` due to the Same-Origin Policy.

`background.js` (MV3 service worker) solves this centrally:
1. Every frame sends `{ type: "GET_TAB_STATE" }` on load.
2. `background.js` inspects `sender.tab.url` (which is always the top-level tab URL), extracts the hostname, and resolves `{ enabled, speed, settings }` from `chrome.storage.local` (defaulting `enabled` to `true` unless explicitly turned off for that host).
3. Each frame reports its detected `{ videoCount, audioCount, activeRate }` via `REPORT_MEDIA`. `background.js` aggregates counts per `tabId` across all `frameId`s and forwards totals to frame `0` (top frame) and the popup.
4. Any speed or setting change is saved to `chrome.storage.local` and broadcast via `chrome.tabs.sendMessage(tabId, { type: "APPLY_STATE", state })` (without `frameId`), delivering the update to **every frame** in matching tabs simultaneously and updating the extension toolbar badge.

## Storage Schema (`chrome.storage.local`)

```json
{
  "enabledHosts": {
    "example.com": true,
    "disabled-site.example": false
  },
  "hostSpeeds": {
    "example.com": 1.75
  },
  "settings": {
    "step": 0.25,
    "lockSpeed": true,
    "showOverlay": true,
    "keyboardShortcuts": true,
    "preservesPitch": true,
    "lastCustomSpeed": 1.75
  }
}
```

## Message Protocol

### Extension Messages (`chrome.runtime.sendMessage` / `chrome.tabs.sendMessage`)

| Message `type` | Direction | Purpose |
| --- | --- | --- |
| `GET_TAB_STATE` | Content / Popup → Background | Fetch host enabled flag, speed, settings, and aggregated media counts |
| `SET_SPEED` | Content / Popup → Background | Set exact speed (`0.25`–`4.0`), persist for host, broadcast to all matching tabs |
| `ADJUST_SPEED` | Content / Popup → Background | Add/subtract `delta` to host speed, clamp, persist, and broadcast |
| `TOGGLE_RESET_SPEED` | Content / Popup → Background | Toggle between `1.0x` and `settings.lastCustomSpeed` |
| `TOGGLE_HOST` | Popup → Background | Enable or disable controller on the current host (resets media to `1.0x` on disable) |
| `UPDATE_SETTINGS` | Popup → Background | Patch global preferences (`lockSpeed`, `showOverlay`, `keyboardShortcuts`, `preservesPitch`, `step`) |
| `REPORT_MEDIA` | Content (any frame) → Background | Report `{ videoCount, audioCount, activeRate }` for `sender.frameId` |
| `TRIGGER_SCAN` | Popup → Background | Broadcast `RESCAN_MEDIA` to all frames and return updated tab state |
| `APPLY_STATE` | Background → All Frames | Push updated `{ enabled, speed, settings }` to every frame in the tab |
| `MEDIA_TOTALS_UPDATED` | Background → Top Frame (`frameId: 0`) | Update top-frame overlay with combined video/audio counts across iframes |
| `RESCAN_MEDIA` | Background → All Frames | Trigger immediate DOM/Shadow DOM media rescan and report |

### Same-Window World Events (`window.dispatchEvent`)

| Event Name | Direction | Payload (JSON string in `detail`) |
| --- | --- | --- |
| `vsc:ready` | `page-hook.js` → `content.js` | Signals MAIN hook is installed; triggers initial config push |
| `vsc:cmd` | `content.js` → `page-hook.js` | `{ type: "CONFIG", enabled, speed, lockSpeed, preservesPitch }` or `{ type: "SCAN" }` |
| `vsc:report` | `page-hook.js` → `content.js` | `{ videoCount, audioCount, activeRate }` |

## Privacy & Safety Invariants
- **100% Local**: Makes zero external network requests and collects no telemetry or browsing history.
- **Non-Intrusive**: Overlay and keyboard shortcuts remain inactive on pages without detected media, and `playbackRate` locking activates only when a non-`1x` speed is set.
- **Strict MV3 CSP**: No `eval()`, no `new Function()`, no remote scripts, no inline scripts in `popup.html`.
