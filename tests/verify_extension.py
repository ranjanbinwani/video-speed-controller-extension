import http.server
import json
import os
import shutil
import socketserver
import struct
import subprocess
import sys
import tempfile
import threading

EXT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def find_chrome_binary():
    env_bin = os.environ.get("CHROME_BIN")
    if env_bin and os.path.isfile(env_bin):
        return env_bin

    candidates = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        shutil.which("google-chrome"),
        shutil.which("chromium"),
        shutil.which("chromium-browser"),
    ]
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    raise FileNotFoundError(
        "No Chrome/Chromium binary found. Set CHROME_BIN to your browser executable."
    )


def check_manifest_and_assets():
    manifest_path = os.path.join(EXT_DIR, "manifest.json")
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    assert manifest["manifest_version"] == 3, "Expected MV3"
    assert manifest["background"]["service_worker"] == "background.js"

    referenced = [
        manifest["background"]["service_worker"],
        manifest["action"]["default_popup"],
    ]
    for icon in manifest["icons"].values():
        referenced.append(icon)
    for icon in manifest["action"]["default_icon"].values():
        referenced.append(icon)
    for cs in manifest["content_scripts"]:
        referenced.extend(cs["js"])

    for rel in set(referenced):
        full = os.path.join(EXT_DIR, rel)
        assert os.path.isfile(full), f"Missing referenced file: {rel}"

    for size in (16, 48, 128):
        icon_path = os.path.join(EXT_DIR, "icons", f"icon{size}.png")
        with open(icon_path, "rb") as f:
            header = f.read(24)
        assert header[:8] == b"\x89PNG\r\n\x1a\n", f"Invalid PNG signature: {icon_path}"
        w, h = struct.unpack("!II", header[16:24])
        assert (w, h) == (size, size), f"Icon {icon_path} expected {size}x{size}, got {w}x{h}"

    print("[PASS] manifest.json, all referenced files, and PNG icons verified")


def run_browser_tests():
    chrome_bin = find_chrome_binary()

    harness_html = r"""<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Extension Test Harness</title></head>
<body>
  <video id="direct-video"></video>
  <div id="open-host"></div>
  <div id="closed-host"></div>
  <input id="text-input" type="text" />
  <pre id="results">PENDING</pre>

  <!-- Load page-hook first (as MAIN world document_start) -->
  <script src="/page-hook.js"></script>
  <script src="/shared.js"></script>
  <script>
    (async function runTests() {
      const results = [];
      function assert(cond, msg) {
        if (!cond) throw new Error("Assertion failed: " + msg);
        results.push("PASS: " + msg);
      }

      try {
        // 1. Test shared.js utilities
        const S = window.VideoSpeedShared;
        assert(S.clampSpeed(1.555) === 1.56, "clampSpeed rounds to 2 decimals");
        assert(S.clampSpeed(10) === 4.0, "clampSpeed clamps upper bound to 4.0");
        assert(S.clampSpeed(0.01) === 0.25, "clampSpeed clamps lower bound to 0.25");
        assert(S.formatSpeed(1) === "1x", "formatSpeed(1) => 1x");
        assert(S.formatSpeed(1.5) === "1.5x", "formatSpeed(1.5) => 1.5x");
        assert(S.formatSpeed(1.75) === "1.75x", "formatSpeed(1.75) => 1.75x");
        assert(S.formatBadge(1) === "", "formatBadge(1) => empty");
        assert(S.formatBadge(1.5) === "1.5x", "formatBadge(1.5) => 1.5x");
        assert(S.formatBadge(1.75) === "1.75", "formatBadge(1.75) => 1.75");
        assert(S.extractHost("https://courses.example.com/module/lesson/play/1") === "courses.example.com", "extractHost parses hostname");
        assert(S.extractHost("chrome://extensions") === null, "extractHost rejects chrome://");

        // 2. Prepare direct, open-shadow, and closed-shadow videos
        const directVideo = document.getElementById("direct-video");

        const openHost = document.getElementById("open-host");
        const openShadow = openHost.attachShadow({ mode: "open" });
        const openVideo = document.createElement("video");
        openShadow.appendChild(openVideo);

        const closedHost = document.getElementById("closed-host");
        const closedShadow = closedHost.attachShadow({ mode: "closed" });
        const closedVideo = document.createElement("video");
        closedShadow.appendChild(closedVideo);

        let lastReport = null;
        window.addEventListener("vsc:report", (e) => {
          lastReport = JSON.parse(e.detail);
        });

        // 3. Activate speed 2.25x with lockSpeed ON via CustomEvent
        window.dispatchEvent(new CustomEvent("vsc:cmd", {
          detail: JSON.stringify({
            type: "CONFIG",
            enabled: true,
            speed: 2.25,
            lockSpeed: true,
            preservesPitch: true
          })
        }));

        assert(directVideo.playbackRate === 2.25, "direct <video> set to 2.25x");
        assert(openVideo.playbackRate === 2.25, "open shadow <video> set to 2.25x");
        assert(closedVideo.playbackRate === 2.25, "closed shadow <video> set to 2.25x");
        assert(lastReport && lastReport.videoCount === 3, "reported 3 videos across DOM + open/closed shadow roots");

        // 4. Hostile site script tries to force playbackRate back to 1.0
        directVideo.playbackRate = 1.0;
        closedVideo.playbackRate = 1.0;
        directVideo.defaultPlaybackRate = 1.0;
        assert(directVideo.playbackRate === 2.25, "lockSpeed blocks site reset on direct <video>");
        assert(closedVideo.playbackRate === 2.25, "lockSpeed blocks site reset on closed shadow <video>");
        assert(directVideo.defaultPlaybackRate === 2.25, "lockSpeed blocks site reset on defaultPlaybackRate");

        // 5. Disable extension and verify clean reset back to 1.0
        window.dispatchEvent(new CustomEvent("vsc:cmd", {
          detail: JSON.stringify({
            type: "CONFIG",
            enabled: false,
            speed: 2.25,
            lockSpeed: true,
            preservesPitch: true
          })
        }));
        assert(directVideo.playbackRate === 1.0, "disabling resets direct <video> to 1.0x");
        assert(closedVideo.playbackRate === 1.0, "disabling resets closed shadow <video> to 1.0x");

        // 6. Test background.js service worker message handlers & cross-frame aggregation
        const bgStore = {};
        const badgeState = {};
        const tabMessages = [];
        const bgListeners = [];
        const mockTab = { id: 42, url: "https://courses.example.com/module/lesson/play/1" };

        const bgChrome = {
          storage: {
            local: {
              async get(keys) {
                const out = {};
                for (const k of keys) out[k] = bgStore[k];
                return out;
              },
              async set(obj) {
                Object.assign(bgStore, obj);
              }
            }
          },
          action: {
            async setBadgeText({ tabId, text }) { badgeState[tabId] = text; },
            async setBadgeBackgroundColor() {},
            async setBadgeTextColor() {}
          },
          tabs: {
            async query() { return [mockTab]; },
            async get(id) { return id === mockTab.id ? mockTab : null; },
            async sendMessage(tabId, msg, opts) { tabMessages.push({ tabId, msg, opts }); },
            onRemoved: { addListener() {} },
            onUpdated: { addListener() {} },
            onActivated: { addListener() {} }
          },
          runtime: {
            onInstalled: { addListener() {} },
            onStartup: { addListener() {} },
            onMessage: {
              addListener(fn) { bgListeners.push(fn); }
            }
          }
        };

        const bgCode = await (await fetch("/background.js")).text();
        const bgRunner = new Function("self", "chrome", "importScripts", bgCode);
        bgRunner({ VideoSpeedShared: S }, bgChrome, () => {});
        assert(bgListeners.length === 1, "background.js registered onMessage listener");

        function callBg(msg, sender) {
          return new Promise((resolve) => {
            bgListeners[0](msg, sender || { tab: mockTab, frameId: 0 }, resolve);
          });
        }

        const initRes = await callBg({ type: "GET_TAB_STATE" }, { tab: mockTab, frameId: 1 });
        assert(initRes.ok && initRes.state.enabled === true && initRes.state.host === "courses.example.com",
          "background enables by default and resolves host for cross-origin child iframe (frameId: 1)");

        const setRes = await callBg({ type: "SET_SPEED", speed: 1.5 });
        assert(setRes.ok && setRes.state.speed === 1.5, "background SET_SPEED persists 1.5x");
        assert(badgeState[42] === "1.5x", "background updates toolbar badge to 1.5x");
        assert(tabMessages.some((m) => m.msg.type === "APPLY_STATE" && m.msg.state.speed === 1.5),
          "background broadcasts APPLY_STATE to all frames");

        const toggleOff = await callBg({ type: "TOGGLE_RESET_SPEED" });
        assert(toggleOff.ok && toggleOff.state.speed === 1.0, "TOGGLE_RESET_SPEED switches to 1x");
        const toggleBack = await callBg({ type: "TOGGLE_RESET_SPEED" });
        assert(toggleBack.ok && toggleBack.state.speed === 1.5, "TOGGLE_RESET_SPEED restores 1.5x");

        await callBg({ type: "REPORT_MEDIA", videoCount: 1, audioCount: 0, activeRate: 1.5 }, { tab: mockTab, frameId: 0 });
        const repRes = await callBg({ type: "REPORT_MEDIA", videoCount: 2, audioCount: 1, activeRate: 1.5 }, { tab: mockTab, frameId: 1 });
        assert(repRes.ok && repRes.totals.totalVideos === 3 && repRes.totals.totalAudios === 1 && repRes.totals.frameCount === 2,
          "background aggregates media across multiple frames");
        assert(tabMessages.some((m) => m.msg.type === "MEDIA_TOTALS_UPDATED" && m.opts && m.opts.frameId === 0),
          "background sends MEDIA_TOTALS_UPDATED to top frame");

        const disableHostRes = await callBg({ type: "TOGGLE_HOST", enabled: false });
        assert(disableHostRes.ok && disableHostRes.state.enabled === false && badgeState[42] === "",
          "TOGGLE_HOST disables site and clears toolbar badge");

        // Re-enable for content.js test
        await callBg({ type: "SET_SPEED", speed: 1.75 });

        // 7. Test content.js integration with mocked chrome.runtime
        let mockState = {
          host: "courses.example.com",
          enabled: true,
          speed: 1.75,
          settings: { ...S.DEFAULT_SETTINGS },
          totalVideos: 3,
          totalAudios: 0,
          frameCount: 1
        };

        window.chrome = {
          runtime: {
            lastError: null,
            sendMessage(msg, cb) {
              if (msg.type === "GET_TAB_STATE") {
                cb && cb({ ok: true, state: { ...mockState } });
              } else if (msg.type === "ADJUST_SPEED") {
                mockState.speed = S.clampSpeed(mockState.speed + msg.delta);
                cb && cb({ ok: true, state: { ...mockState } });
                window.__mockListeners.forEach((fn) => fn({ type: "APPLY_STATE", state: { ...mockState } }, {}, () => {}));
              } else if (msg.type === "SET_SPEED") {
                mockState.speed = S.clampSpeed(msg.speed);
                cb && cb({ ok: true, state: { ...mockState } });
                window.__mockListeners.forEach((fn) => fn({ type: "APPLY_STATE", state: { ...mockState } }, {}, () => {}));
              } else {
                cb && cb({ ok: true, state: { ...mockState } });
              }
            },
            onMessage: {
              addListener(fn) {
                window.__mockListeners = window.__mockListeners || [];
                window.__mockListeners.push(fn);
              }
            }
          }
        };

        await new Promise((resolve, reject) => {
          const s = document.createElement("script");
          s.src = "/content.js";
          s.onload = resolve;
          s.onerror = reject;
          document.head.appendChild(s);
        });

        await new Promise((r) => setTimeout(r, 80));

        assert(directVideo.playbackRate === 1.75, "content.js bootstrap applied 1.75x to direct video");
        assert(closedVideo.playbackRate === 1.75, "content.js bootstrap applied 1.75x to closed shadow video");

        const overlayHost = document.getElementById("vsc-overlay-host");
        assert(Boolean(overlayHost && overlayHost.shadowRoot), "floating Shadow DOM overlay rendered");
        const badgeText = overlayHost.shadowRoot.querySelector(".btn-speed").textContent;
        assert(badgeText === "1.75x", "overlay speed badge shows 1.75x");

        // 8. Test keyboard shortcut ']' increases speed by 0.25x to 2x
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "]", bubbles: true }));
        await new Promise((r) => setTimeout(r, 50));
        assert(directVideo.playbackRate === 2.0, "']' shortcut increased speed to 2x");
        assert(overlayHost.shadowRoot.querySelector(".btn-speed").textContent === "2x", "overlay updated to 2x");

        // 9. Test keyboard shortcut ignored when typing in <input>
        const inputEl = document.getElementById("text-input");
        inputEl.focus();
        inputEl.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));
        await new Promise((r) => setTimeout(r, 50));
        assert(directVideo.playbackRate === 2.0, "shortcut ignored while typing in <input>");

        // 10. Test SPA dynamically added <video>
        const dynamicVideo = document.createElement("video");
        document.body.appendChild(dynamicVideo);
        await new Promise((r) => setTimeout(r, 250));
        assert(dynamicVideo.playbackRate === 2.0, "dynamically inserted SPA <video> auto-received 2x");

        // 11. Test popup.html + popup.js inside a sandboxed iframe with mocked chrome API
        const popupFrame = document.createElement("iframe");
        popupFrame.src = "/popup-test.html";
        document.body.appendChild(popupFrame);
        await new Promise((resolve, reject) => {
          popupFrame.onload = resolve;
          popupFrame.onerror = reject;
        });
        await new Promise((r) => setTimeout(r, 100));
        const pdoc = popupFrame.contentDocument;
        assert(pdoc.getElementById("hostLabel").textContent === "courses.example.com", "popup displays active host");
        assert(pdoc.getElementById("speedValue").textContent === "1.5x", "popup displays initial 1.5x speed");
        assert(pdoc.getElementById("mediaStatus").textContent.includes("2 videos"), "popup displays detected videos");
        const preset2x = Array.from(pdoc.querySelectorAll(".preset-btn")).find((b) => b.dataset.speed === "2");
        assert(Boolean(preset2x), "popup renders 2x preset button");
        preset2x.click();
        await new Promise((r) => setTimeout(r, 50));
        assert(pdoc.getElementById("speedValue").textContent === "2x", "clicking 2x preset updates popup to 2x");

        document.getElementById("results").textContent = "ALL_PASSED\n" + results.join("\n");
      } catch (err) {
        document.getElementById("results").textContent = "FAILED: " + (err && err.stack ? err.stack : String(err));
      }
    })();
  </script>
</body>
</html>
"""

    with open(os.path.join(EXT_DIR, "popup.html"), "r", encoding="utf-8") as f:
        popup_raw = f.read()

    popup_mock_script = """<script>
      (function () {
        let popupState = {
          host: "courses.example.com",
          enabled: true,
          speed: 1.5,
          totalVideos: 2,
          totalAudios: 0,
          frameCount: 2,
          settings: {
            step: 0.25,
            lockSpeed: true,
            showOverlay: true,
            keyboardShortcuts: true,
            preservesPitch: true,
            lastCustomSpeed: 1.5
          }
        };
        window.chrome = {
          tabs: {
            async query() { return [{ id: 99, url: "https://courses.example.com/module/test/play/1" }]; }
          },
          runtime: {
            lastError: null,
            sendMessage(msg, cb) {
              if (msg.type === "SET_SPEED") {
                popupState = { ...popupState, speed: msg.speed };
              }
              cb && cb({ ok: true, state: { ...popupState } });
            }
          }
        };
      })();
    </script>"""
    popup_test_html = popup_raw.replace('<script src="shared.js"></script>', popup_mock_script + '\n    <script src="shared.js"></script>')

    class Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=EXT_DIR, **kwargs)

        def do_GET(self):
            if self.path == "/harness.html":
                body = harness_html.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if self.path == "/popup-test.html":
                body = popup_test_html.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            return super().do_GET()

        def log_message(self, format, *args):
            pass

    server = socketserver.TCPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    profile_dir = tempfile.mkdtemp(prefix="vsc-test-")
    try:
        cmd = [
            chrome_bin,
            "--headless=new",
            "--no-sandbox",
            "--disable-gpu",
            f"--user-data-dir={profile_dir}",
            "--virtual-time-budget=5000",
            "--dump-dom",
            f"http://127.0.0.1:{port}/harness.html",
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        dom = proc.stdout
        start = dom.find('<pre id="results">')
        end = dom.find("</pre>", start)
        if start == -1 or end == -1:
            print("STDOUT:", dom[:2000])
            print("STDERR:", proc.stderr[:2000])
            sys.exit(1)
        output = dom[start + len('<pre id="results">') : end]
        print(output)
        if not output.startswith("ALL_PASSED"):
            sys.exit(1)
    finally:
        server.shutdown()
        server.server_close()
        shutil.rmtree(profile_dir, ignore_errors=True)


if __name__ == "__main__":
    check_manifest_and_assets()
    run_browser_tests()
