(function initContentScript() {
  if (window.__vscContentInstalled) return;
  window.__vscContentInstalled = true;

  const {
    DEFAULT_SPEED,
    DEFAULT_SETTINGS,
    OVERLAY_PRESETS,
    clampSpeed,
    formatSpeed
  } = window.VideoSpeedShared;

  const CMD_EVENT = "vsc:cmd";
  const REPORT_EVENT = "vsc:report";
  const READY_EVENT = "vsc:ready";

  const isTopFrame = (() => {
    try {
      return window === window.top;
    } catch {
      return false;
    }
  })();

  let currentState = {
    host: null,
    enabled: false,
    speed: DEFAULT_SPEED,
    settings: { ...DEFAULT_SETTINGS },
    totalVideos: 0,
    totalAudios: 0,
    frameCount: 0
  };

  let lastReportedKey = "";
  let localMediaCount = 0;
  let scanTimer = null;
  let periodicTimer = null;
  let mutationObserver = null;
  let overlayHiddenForSession = false;
  let overlayRoot = null;
  let overlayShadow = null;
  let overlayTrayOpen = false;
  let toastEl = null;
  let toastTimeout = null;

  function safeSendMessage(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(response || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  function pushConfigToPageHook() {
    window.dispatchEvent(
      new CustomEvent(CMD_EVENT, {
        detail: JSON.stringify({
          type: "CONFIG",
          enabled: currentState.enabled,
          speed: currentState.speed,
          lockSpeed: currentState.settings.lockSpeed,
          preservesPitch: currentState.settings.preservesPitch
        })
      })
    );
  }

  function requestPageHookScan() {
    window.dispatchEvent(
      new CustomEvent(CMD_EVENT, {
        detail: JSON.stringify({ type: "SCAN" })
      })
    );
  }

  function collectDirectMedia(root, results, visited) {
    if (!root || visited.has(root)) return;
    visited.add(root);
    try {
      const nodes = root.querySelectorAll("video, audio");
      for (let i = 0; i < nodes.length; i++) results.add(nodes[i]);
      const all = root.querySelectorAll("*");
      for (let i = 0; i < all.length; i++) {
        if (all[i] && all[i].shadowRoot) {
          collectDirectMedia(all[i].shadowRoot, results, visited);
        }
      }
    } catch {
      // Ignore DOM access errors
    }
  }

  // Fallback enforcement directly in isolated world in case page-hook is unavailable.
  function applyDirectlyToAccessibleMedia(forceReset) {
    if (!document) return { videoCount: 0, audioCount: 0, activeRate: null };
    const found = new Set();
    collectDirectMedia(document, found, new Set());
    let videoCount = 0;
    let audioCount = 0;
    let activeRate = null;

    for (const media of found) {
      const tag = (media.tagName || "").toUpperCase();
      if (tag === "VIDEO") videoCount++;
      else if (tag === "AUDIO") audioCount++;

      try {
        if (currentState.enabled) {
          const pitch = currentState.settings.preservesPitch;
          if ("preservesPitch" in media) media.preservesPitch = pitch;
          if ("webkitPreservesPitch" in media) media.webkitPreservesPitch = pitch;
          if (Math.abs(media.defaultPlaybackRate - currentState.speed) > 0.001) {
            media.defaultPlaybackRate = currentState.speed;
          }
          if (Math.abs(media.playbackRate - currentState.speed) > 0.001) {
            media.playbackRate = currentState.speed;
          }
        } else if (forceReset) {
          if (Math.abs(media.defaultPlaybackRate - 1.0) > 0.001) {
            media.defaultPlaybackRate = 1.0;
          }
          if (Math.abs(media.playbackRate - 1.0) > 0.001) {
            media.playbackRate = 1.0;
          }
        }
        if (activeRate === null) {
          activeRate = media.playbackRate;
        }
      } catch {
        // Ignore restricted media elements
      }
    }

    return { videoCount, audioCount, activeRate };
  }

  function reportMediaCounts(videoCount, audioCount, activeRate) {
    localMediaCount = (videoCount || 0) + (audioCount || 0);
    const key = `${videoCount}:${audioCount}:${activeRate ?? "null"}`;
    if (key === lastReportedKey) return;
    lastReportedKey = key;
    safeSendMessage({
      type: "REPORT_MEDIA",
      videoCount,
      audioCount,
      activeRate
    });
  }

  function applyCurrentState(wasEnabled) {
    pushConfigToPageHook();
    const direct = applyDirectlyToAccessibleMedia(wasEnabled && !currentState.enabled);
    if (direct.videoCount > 0 || direct.audioCount > 0) {
      reportMediaCounts(direct.videoCount, direct.audioCount, direct.activeRate);
    }
    syncLifecycleWatchers();
    if (isTopFrame) {
      syncOverlay();
    }
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      if (!currentState.enabled) return;
      requestPageHookScan();
      const direct = applyDirectlyToAccessibleMedia(false);
      if (direct.videoCount > 0 || direct.audioCount > 0) {
        reportMediaCounts(direct.videoCount, direct.audioCount, direct.activeRate);
      }
    }, 150);
  }

  function syncLifecycleWatchers() {
    if (currentState.enabled) {
      if (!mutationObserver && document.documentElement) {
        mutationObserver = new MutationObserver((mutations) => {
          for (let i = 0; i < mutations.length; i++) {
            if (mutations[i].addedNodes && mutations[i].addedNodes.length > 0) {
              scheduleScan();
              return;
            }
          }
        });
        mutationObserver.observe(document.documentElement, {
          childList: true,
          subtree: true
        });
      }
      if (!periodicTimer) {
        periodicTimer = setInterval(() => {
          if (currentState.enabled && !document.hidden) {
            requestPageHookScan();
          }
        }, 2000);
      }
    } else {
      if (mutationObserver) {
        mutationObserver.disconnect();
        mutationObserver = null;
      }
      if (periodicTimer) {
        clearInterval(periodicTimer);
        periodicTimer = null;
      }
    }
  }

  function showToast(text) {
    const container =
      (document.fullscreenElement &&
        document.fullscreenElement.tagName !== "VIDEO" &&
        document.fullscreenElement.tagName !== "IFRAME" &&
        document.fullscreenElement) ||
      document.body ||
      document.documentElement;
    if (!container) return;

    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.setAttribute("data-vsc-toast", "true");
      Object.assign(toastEl.style, {
        position: "fixed",
        top: "24px",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: "2147483647",
        padding: "8px 16px",
        borderRadius: "999px",
        background: "rgba(15, 23, 42, 0.9)",
        color: "#f8fafc",
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
        fontSize: "15px",
        fontWeight: "600",
        letterSpacing: "0.02em",
        boxShadow: "0 8px 24px rgba(0, 0, 0, 0.35)",
        border: "1px solid rgba(148, 163, 184, 0.25)",
        pointerEvents: "none",
        transition: "opacity 180ms ease",
        opacity: "0"
      });
    }

    if (toastEl.parentNode !== container) {
      container.appendChild(toastEl);
    }
    toastEl.textContent = `Speed: ${text}`;
    toastEl.style.opacity = "1";

    if (toastTimeout) clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
      if (toastEl) toastEl.style.opacity = "0";
    }, 1100);
  }

  function isEditableTarget(event) {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
    for (const node of path) {
      if (!node || node.nodeType !== 1) continue;
      const tag = (node.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      if (node.isContentEditable) return true;
    }
    return false;
  }

  function handleKeydown(event) {
    if (!currentState.enabled || !currentState.settings.keyboardShortcuts) return;
    if (
      localMediaCount === 0 &&
      currentState.totalVideos === 0 &&
      currentState.totalAudios === 0
    ) {
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isEditableTarget(event)) return;

    const key = event.key;
    const lower = typeof key === "string" ? key.toLowerCase() : "";
    const step = currentState.settings.step || 0.25;

    if (key === "]" || lower === "d") {
      event.preventDefault();
      safeSendMessage({ type: "ADJUST_SPEED", delta: step }).then((res) => {
        if (res && res.ok && res.state) {
          showToast(formatSpeed(res.state.speed));
        }
      });
    } else if (key === "[" || lower === "s") {
      event.preventDefault();
      safeSendMessage({ type: "ADJUST_SPEED", delta: -step }).then((res) => {
        if (res && res.ok && res.state) {
          showToast(formatSpeed(res.state.speed));
        }
      });
    } else if (key === "\\" || lower === "r") {
      event.preventDefault();
      safeSendMessage({ type: "TOGGLE_RESET_SPEED" }).then((res) => {
        if (res && res.ok && res.state) {
          showToast(formatSpeed(res.state.speed));
        }
      });
    }
  }

  // ---- Top-frame Floating Overlay UI (Shadow DOM isolated) ----

  function shouldShowOverlay() {
    if (!isTopFrame) return false;
    if (!currentState.enabled) return false;
    if (!currentState.settings.showOverlay) return false;
    if (overlayHiddenForSession) return false;
    return currentState.totalVideos > 0 || currentState.totalAudios > 0;
  }

  function getOverlayParent() {
    const fs = document.fullscreenElement;
    if (fs && fs.tagName !== "VIDEO" && fs.tagName !== "AUDIO" && fs.tagName !== "IFRAME") {
      return fs;
    }
    return document.body || document.documentElement;
  }

  function createOverlay() {
    if (overlayRoot) return;
    const parent = getOverlayParent();
    if (!parent) return;

    overlayRoot = document.createElement("div");
    overlayRoot.id = "vsc-overlay-host";
    Object.assign(overlayRoot.style, {
      position: "fixed",
      bottom: "20px",
      right: "20px",
      zIndex: "2147483647",
      margin: "0",
      padding: "0",
      pointerEvents: "auto"
    });

    overlayShadow = overlayRoot.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      .wrap {
        position: relative;
        user-select: none;
        opacity: 0.55;
        transition: opacity 160ms ease, transform 160ms ease;
      }
      .wrap:hover, .wrap.open, .wrap.dragging {
        opacity: 0.98;
      }
      .pill {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 4px 6px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.92);
        border: 1px solid rgba(148, 163, 184, 0.3);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
        color: #f8fafc;
        backdrop-filter: blur(8px);
      }
      .grip {
        cursor: grab;
        padding: 2px 4px;
        color: #94a3b8;
        font-size: 12px;
        line-height: 1;
        display: inline-flex;
        align-items: center;
      }
      .grip:active {
        cursor: grabbing;
      }
      button {
        appearance: none;
        border: none;
        background: transparent;
        color: #f8fafc;
        cursor: pointer;
        font-family: inherit;
        font-size: 13px;
        font-weight: 600;
        border-radius: 999px;
        padding: 4px 8px;
        line-height: 1;
        transition: background 120ms ease, color 120ms ease;
      }
      button:hover {
        background: rgba(99, 102, 241, 0.35);
      }
      button:active {
        transform: scale(0.96);
      }
      .btn-step {
        width: 24px;
        height: 24px;
        padding: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 15px;
      }
      .btn-speed {
        min-width: 48px;
        text-align: center;
        padding: 5px 8px;
        color: #e0e7ff;
      }
      .btn-speed.boosted {
        background: rgba(79, 70, 229, 0.45);
        color: #ffffff;
      }
      .tray {
        display: none;
        position: absolute;
        right: 0;
        bottom: calc(100% + 8px);
        background: rgba(15, 23, 42, 0.96);
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: 12px;
        padding: 8px;
        box-shadow: 0 12px 28px rgba(0, 0, 0, 0.42);
        min-width: 210px;
      }
      .wrap.open .tray {
        display: block;
      }
      .tray.below {
        bottom: auto;
        top: calc(100% + 8px);
      }
      .tray-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 6px;
        padding: 0 2px;
        font-size: 11px;
        color: #94a3b8;
      }
      .tray-hide {
        font-size: 11px;
        color: #94a3b8;
        padding: 2px 6px;
      }
      .tray-hide:hover {
        color: #fca5a5;
        background: rgba(239, 68, 68, 0.2);
      }
      .presets {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 4px;
      }
      .preset {
        padding: 6px 4px;
        border-radius: 8px;
        font-size: 12px;
        background: rgba(30, 41, 59, 0.9);
        color: #e2e8f0;
      }
      .preset.active {
        background: #4f46e5;
        color: #ffffff;
      }
      .hint {
        margin-top: 6px;
        padding-top: 6px;
        border-top: 1px solid rgba(148, 163, 184, 0.16);
        font-size: 10px;
        color: #94a3b8;
        text-align: center;
      }
    `;

    const wrap = document.createElement("div");
    wrap.className = "wrap";

    const tray = document.createElement("div");
    tray.className = "tray";

    const trayHeader = document.createElement("div");
    trayHeader.className = "tray-header";
    const statusSpan = document.createElement("span");
    statusSpan.className = "status-label";
    statusSpan.textContent = "Playback speed";
    const hideBtn = document.createElement("button");
    hideBtn.className = "tray-hide";
    hideBtn.type = "button";
    hideBtn.textContent = "Hide";
    hideBtn.title = "Hide overlay for this page load (re-enable in extension popup)";
    hideBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      overlayHiddenForSession = true;
      overlayTrayOpen = false;
      syncOverlay();
    });
    trayHeader.append(statusSpan, hideBtn);

    const presetsGrid = document.createElement("div");
    presetsGrid.className = "presets";
    for (const preset of OVERLAY_PRESETS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "preset";
      btn.dataset.speed = String(preset);
      btn.textContent = formatSpeed(preset);
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        safeSendMessage({ type: "SET_SPEED", speed: preset });
      });
      presetsGrid.appendChild(btn);
    }

    const hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent = "Keys: [ / ] or S / D • R reset";

    tray.append(trayHeader, presetsGrid, hint);

    const pill = document.createElement("div");
    pill.className = "pill";

    const grip = document.createElement("span");
    grip.className = "grip";
    grip.title = "Drag to move";
    grip.textContent = "⋮⋮";

    const decBtn = document.createElement("button");
    decBtn.type = "button";
    decBtn.className = "btn-step";
    decBtn.textContent = "−";
    decBtn.title = "Decrease speed";
    decBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      safeSendMessage({
        type: "ADJUST_SPEED",
        delta: -(currentState.settings.step || 0.25)
      });
    });

    const speedBtn = document.createElement("button");
    speedBtn.type = "button";
    speedBtn.className = "btn-speed";
    speedBtn.textContent = formatSpeed(currentState.speed);
    speedBtn.title = "Click for speed presets";
    speedBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      overlayTrayOpen = !overlayTrayOpen;
      updateOverlayVisuals();
    });

    const incBtn = document.createElement("button");
    incBtn.type = "button";
    incBtn.className = "btn-step";
    incBtn.textContent = "+";
    incBtn.title = "Increase speed";
    incBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      safeSendMessage({
        type: "ADJUST_SPEED",
        delta: currentState.settings.step || 0.25
      });
    });

    pill.append(grip, decBtn, speedBtn, incBtn);
    wrap.append(tray, pill);
    overlayShadow.append(style, wrap);

    // Drag support on grip
    let dragActive = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    grip.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const rect = overlayRoot.getBoundingClientRect();
      dragActive = true;
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      overlayRoot.style.right = "auto";
      overlayRoot.style.bottom = "auto";
      overlayRoot.style.left = `${origLeft}px`;
      overlayRoot.style.top = `${origTop}px`;
      wrap.classList.add("dragging");
      grip.setPointerCapture(e.pointerId);
    });

    grip.addEventListener("pointermove", (e) => {
      if (!dragActive) return;
      const rect = overlayRoot.getBoundingClientRect();
      const nextLeft = Math.min(
        Math.max(8, origLeft + (e.clientX - startX)),
        Math.max(8, window.innerWidth - rect.width - 8)
      );
      const nextTop = Math.min(
        Math.max(8, origTop + (e.clientY - startY)),
        Math.max(8, window.innerHeight - rect.height - 8)
      );
      overlayRoot.style.left = `${nextLeft}px`;
      overlayRoot.style.top = `${nextTop}px`;
    });

    const endDrag = (e) => {
      if (!dragActive) return;
      dragActive = false;
      wrap.classList.remove("dragging");
      try {
        grip.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      updateOverlayVisuals();
    };
    grip.addEventListener("pointerup", endDrag);
    grip.addEventListener("pointercancel", endDrag);

    // Close tray when clicking outside
    document.addEventListener("click", (e) => {
      if (!overlayTrayOpen || !overlayRoot) return;
      const path = typeof e.composedPath === "function" ? e.composedPath() : [];
      if (!path.includes(overlayRoot)) {
        overlayTrayOpen = false;
        updateOverlayVisuals();
      }
    });

    parent.appendChild(overlayRoot);
  }

  function updateOverlayVisuals() {
    if (!overlayShadow || !overlayRoot) return;
    const wrap = overlayShadow.querySelector(".wrap");
    const speedBtn = overlayShadow.querySelector(".btn-speed");
    const tray = overlayShadow.querySelector(".tray");
    const statusLabel = overlayShadow.querySelector(".status-label");
    const presets = overlayShadow.querySelectorAll(".preset");

    if (speedBtn) {
      speedBtn.textContent = formatSpeed(currentState.speed);
      speedBtn.classList.toggle("boosted", currentState.speed !== 1);
    }
    if (wrap) {
      wrap.classList.toggle("open", overlayTrayOpen);
    }
    if (tray) {
      const rect = overlayRoot.getBoundingClientRect();
      tray.classList.toggle("below", rect.top < 150);
    }
    if (statusLabel) {
      const count = currentState.totalVideos;
      statusLabel.textContent =
        count > 0 ? `${count} video${count === 1 ? "" : "s"} active` : "Ready for video";
    }
    for (const btn of presets) {
      const val = clampSpeed(btn.dataset.speed);
      btn.classList.toggle("active", Math.abs(val - currentState.speed) < 0.001);
    }
  }

  function syncOverlay() {
    if (!isTopFrame) return;
    if (!shouldShowOverlay()) {
      if (overlayRoot && overlayRoot.parentNode) {
        overlayRoot.parentNode.removeChild(overlayRoot);
      }
      return;
    }

    if (!document.body && !document.documentElement) return;
    createOverlay();
    const desiredParent = getOverlayParent();
    if (overlayRoot && desiredParent && overlayRoot.parentNode !== desiredParent) {
      desiredParent.appendChild(overlayRoot);
    }
    updateOverlayVisuals();
  }

  // ---- Event Wiring ----

  window.addEventListener(REPORT_EVENT, (event) => {
    let report;
    try {
      report = typeof event.detail === "string" ? JSON.parse(event.detail) : event.detail;
    } catch {
      return;
    }
    if (!report || typeof report !== "object") return;
    reportMediaCounts(
      Number(report.videoCount) || 0,
      Number(report.audioCount) || 0,
      typeof report.activeRate === "number" ? report.activeRate : null
    );
  });

  window.addEventListener(READY_EVENT, () => {
    pushConfigToPageHook();
  });

  const mediaEvents = [
    "play",
    "playing",
    "loadedmetadata",
    "loadeddata",
    "canplay",
    "durationchange",
    "ratechange"
  ];
  for (const evtName of mediaEvents) {
    document.addEventListener(
      evtName,
      (e) => {
        if (!currentState.enabled) return;
        const target = e.target;
        if (target && (target.tagName === "VIDEO" || target.tagName === "AUDIO")) {
          if (
            Math.abs(target.playbackRate - currentState.speed) > 0.001 ||
            Math.abs(target.defaultPlaybackRate - currentState.speed) > 0.001
          ) {
            try {
              target.defaultPlaybackRate = currentState.speed;
              target.playbackRate = currentState.speed;
            } catch {
              // Ignore
            }
            pushConfigToPageHook();
          } else if (evtName !== "ratechange") {
            scheduleScan();
          }
        }
      },
      true
    );
  }

  document.addEventListener("keydown", handleKeydown, true);

  document.addEventListener("fullscreenchange", () => {
    if (isTopFrame) {
      syncOverlay();
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string") return false;

    if (message.type === "APPLY_STATE" && message.state) {
      const wasEnabled = currentState.enabled;
      const overlayToggledOn =
        !currentState.settings.showOverlay && message.state.settings.showOverlay;
      currentState = { ...currentState, ...message.state };
      if (overlayToggledOn) {
        overlayHiddenForSession = false;
      }
      applyCurrentState(wasEnabled);
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === "MEDIA_TOTALS_UPDATED" && message.totals) {
      currentState.totalVideos = message.totals.totalVideos || 0;
      currentState.totalAudios = message.totals.totalAudios || 0;
      currentState.frameCount = message.totals.frameCount || 0;
      if (isTopFrame) {
        syncOverlay();
      }
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === "RESCAN_MEDIA") {
      lastReportedKey = "";
      pushConfigToPageHook();
      requestPageHookScan();
      const direct = applyDirectlyToAccessibleMedia(false);
      reportMediaCounts(direct.videoCount, direct.audioCount, direct.activeRate);
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  async function bootstrap() {
    const res = await safeSendMessage({ type: "GET_TAB_STATE" });
    if (res && res.ok && res.state) {
      currentState = { ...currentState, ...res.state };
      applyCurrentState(false);
    }
  }

  bootstrap();

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        if (currentState.enabled) {
          applyCurrentState(false);
          requestPageHookScan();
        }
      },
      { once: true }
    );
  }
})();
