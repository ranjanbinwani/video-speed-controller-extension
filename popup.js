(function initPopup() {
  const { SPEED_PRESETS, clampSpeed, formatSpeed } = window.VideoSpeedShared;

  const hostLabel = document.getElementById("hostLabel");
  const siteEnabledToggle = document.getElementById("siteEnabledToggle");
  const unsupportedNotice = document.getElementById("unsupportedNotice");
  const controlsArea = document.getElementById("controlsArea");
  const speedValue = document.getElementById("speedValue");
  const speedSlider = document.getElementById("speedSlider");
  const decBtn = document.getElementById("decBtn");
  const incBtn = document.getElementById("incBtn");
  const resetBtn = document.getElementById("resetBtn");
  const presetsGrid = document.getElementById("presetsGrid");
  const mediaStatus = document.getElementById("mediaStatus");
  const rescanBtn = document.getElementById("rescanBtn");
  const lockSpeedToggle = document.getElementById("lockSpeedToggle");
  const showOverlayToggle = document.getElementById("showOverlayToggle");
  const shortcutsToggle = document.getElementById("shortcutsToggle");
  const pitchToggle = document.getElementById("pitchToggle");
  const stepSelect = document.getElementById("stepSelect");

  let activeTabId = null;
  let currentState = null;

  function sendMessage(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ ...msg, tabId: activeTabId }, (response) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(response || null);
      });
    });
  }

  function buildPresets() {
    presetsGrid.innerHTML = "";
    for (const preset of SPEED_PRESETS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "preset-btn";
      btn.dataset.speed = String(preset);
      btn.textContent = formatSpeed(preset);
      btn.addEventListener("click", async () => {
        const res = await sendMessage({ type: "SET_SPEED", speed: preset });
        if (res && res.ok && res.state) render(res.state);
      });
      presetsGrid.appendChild(btn);
    }
  }

  function render(state) {
    currentState = state;
    if (!state || !state.host) {
      hostLabel.textContent = "Unsupported page";
      siteEnabledToggle.checked = false;
      siteEnabledToggle.disabled = true;
      unsupportedNotice.classList.remove("hidden");
      controlsArea.classList.add("hidden");
      return;
    }

    unsupportedNotice.classList.add("hidden");
    controlsArea.classList.remove("hidden");
    siteEnabledToggle.disabled = false;

    hostLabel.textContent = state.host;
    siteEnabledToggle.checked = Boolean(state.enabled);
    controlsArea.classList.toggle("disabled", !state.enabled);

    const speed = clampSpeed(state.speed);
    speedValue.textContent = formatSpeed(speed);
    speedSlider.value = String(speed);
    resetBtn.textContent = speed === 1 ? `Restore ${formatSpeed(state.settings.lastCustomSpeed)}` : "Reset 1x";

    for (const btn of presetsGrid.querySelectorAll(".preset-btn")) {
      const val = clampSpeed(btn.dataset.speed);
      btn.classList.toggle("active", Math.abs(val - speed) < 0.001);
    }

    const total = (state.totalVideos || 0) + (state.totalAudios || 0);
    if (!state.enabled) {
      mediaStatus.textContent = "Disabled on this site — toggle switch above to enable";
      mediaStatus.classList.remove("detected");
    } else if (total > 0) {
      const parts = [];
      if (state.totalVideos > 0) {
        parts.push(`${state.totalVideos} video${state.totalVideos === 1 ? "" : "s"}`);
      }
      if (state.totalAudios > 0) {
        parts.push(`${state.totalAudios} audio`);
      }
      const frameNote = state.frameCount > 1 ? ` across ${state.frameCount} frames` : "";
      mediaStatus.textContent = `Active on ${parts.join(" + ")}${frameNote}`;
      mediaStatus.classList.add("detected");
    } else {
      mediaStatus.textContent = "Ready — speed will auto-apply as soon as a video plays";
      mediaStatus.classList.remove("detected");
    }

    lockSpeedToggle.checked = Boolean(state.settings.lockSpeed);
    showOverlayToggle.checked = Boolean(state.settings.showOverlay);
    shortcutsToggle.checked = Boolean(state.settings.keyboardShortcuts);
    pitchToggle.checked = Boolean(state.settings.preservesPitch);
    stepSelect.value = String(state.settings.step);
  }

  siteEnabledToggle.addEventListener("change", async () => {
    const res = await sendMessage({
      type: "TOGGLE_HOST",
      enabled: siteEnabledToggle.checked
    });
    if (res && res.ok && res.state) render(res.state);
  });

  decBtn.addEventListener("click", async () => {
    const step = currentState?.settings?.step || 0.25;
    const res = await sendMessage({ type: "ADJUST_SPEED", delta: -step });
    if (res && res.ok && res.state) render(res.state);
  });

  incBtn.addEventListener("click", async () => {
    const step = currentState?.settings?.step || 0.25;
    const res = await sendMessage({ type: "ADJUST_SPEED", delta: step });
    if (res && res.ok && res.state) render(res.state);
  });

  resetBtn.addEventListener("click", async () => {
    const res = await sendMessage({ type: "TOGGLE_RESET_SPEED" });
    if (res && res.ok && res.state) render(res.state);
  });

  speedSlider.addEventListener("input", async () => {
    const val = clampSpeed(speedSlider.value);
    speedValue.textContent = formatSpeed(val);
    const res = await sendMessage({ type: "SET_SPEED", speed: val });
    if (res && res.ok && res.state) render(res.state);
  });

  rescanBtn.addEventListener("click", async () => {
    mediaStatus.textContent = "Scanning all frames…";
    const res = await sendMessage({ type: "TRIGGER_SCAN" });
    if (res && res.ok && res.state) render(res.state);
  });

  async function patchSettings(patch) {
    const res = await sendMessage({ type: "UPDATE_SETTINGS", patch });
    if (res && res.ok && res.state) render(res.state);
  }

  lockSpeedToggle.addEventListener("change", () =>
    patchSettings({ lockSpeed: lockSpeedToggle.checked })
  );
  showOverlayToggle.addEventListener("change", () =>
    patchSettings({ showOverlay: showOverlayToggle.checked })
  );
  shortcutsToggle.addEventListener("change", () =>
    patchSettings({ keyboardShortcuts: shortcutsToggle.checked })
  );
  pitchToggle.addEventListener("change", () =>
    patchSettings({ preservesPitch: pitchToggle.checked })
  );
  stepSelect.addEventListener("change", () =>
    patchSettings({ step: Number(stepSelect.value) })
  );

  async function init() {
    buildPresets();
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTabId = tab && typeof tab.id === "number" ? tab.id : null;
    if (activeTabId === null) {
      render(null);
      return;
    }
    const res = await sendMessage({ type: "GET_TAB_STATE" });
    if (res && res.ok && res.state) {
      render(res.state);
      // Trigger a fresh scan in the background to refresh media count
      const scanRes = await sendMessage({ type: "TRIGGER_SCAN" });
      if (scanRes && scanRes.ok && scanRes.state) {
        render(scanRes.state);
      }
    } else {
      render(null);
    }
  }

  init();
})();
