(function initShared(root) {
  const MIN_SPEED = 0.25;
  const MAX_SPEED = 4.0;
  const DEFAULT_SPEED = 1.0;
  const SPEED_PRESETS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
  const OVERLAY_PRESETS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];

  const DEFAULT_SETTINGS = {
    step: 0.25,
    lockSpeed: true,
    showOverlay: true,
    keyboardShortcuts: true,
    preservesPitch: true,
    lastCustomSpeed: 1.5
  };

  function clampSpeed(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return DEFAULT_SPEED;
    const clamped = Math.min(MAX_SPEED, Math.max(MIN_SPEED, num));
    return Math.round(clamped * 100) / 100;
  }

  function formatSpeed(speed) {
    const clean = clampSpeed(speed);
    const text = Number.isInteger(clean)
      ? String(clean)
      : String(clean).replace(/0+$/, "").replace(/\.$/, "");
    return `${text}x`;
  }

  function formatBadge(speed) {
    const clean = clampSpeed(speed);
    if (clean === 1) return "";
    const numStr = Number.isInteger(clean)
      ? String(clean)
      : String(clean).replace(/0+$/, "").replace(/\.$/, "");
    return numStr.length <= 3 ? `${numStr}x` : numStr.slice(0, 4);
  }

  function extractHost(url) {
    if (!url || typeof url !== "string") return null;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return null;
      }
      return parsed.hostname.toLowerCase();
    } catch {
      return null;
    }
  }

  function mergeSettings(raw) {
    const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
    const stepNum = Number(merged.step);
    merged.step = [0.1, 0.25, 0.5].includes(stepNum) ? stepNum : DEFAULT_SETTINGS.step;
    merged.lockSpeed = Boolean(merged.lockSpeed);
    merged.showOverlay = Boolean(merged.showOverlay);
    merged.keyboardShortcuts = Boolean(merged.keyboardShortcuts);
    merged.preservesPitch = Boolean(merged.preservesPitch);
    const lastCustom = clampSpeed(merged.lastCustomSpeed);
    merged.lastCustomSpeed = lastCustom === 1 ? DEFAULT_SETTINGS.lastCustomSpeed : lastCustom;
    return merged;
  }

  const api = {
    MIN_SPEED,
    MAX_SPEED,
    DEFAULT_SPEED,
    SPEED_PRESETS,
    OVERLAY_PRESETS,
    DEFAULT_SETTINGS,
    clampSpeed,
    formatSpeed,
    formatBadge,
    extractHost,
    mergeSettings
  };

  root.VideoSpeedShared = api;
})(typeof globalThis !== "undefined" ? globalThis : self);
