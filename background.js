importScripts("shared.js");

const {
  DEFAULT_SPEED,
  clampSpeed,
  formatBadge,
  extractHost,
  mergeSettings
} = self.VideoSpeedShared;

// Per-tab, per-frame media tracking: Map<tabId, Map<frameId, { videoCount, audioCount, activeRate }>>
const tabMedia = new Map();

async function getStorageData() {
  const data = await chrome.storage.local.get(["enabledHosts", "hostSpeeds", "settings"]);
  const enabledHosts = { ...(data.enabledHosts || {}) };
  const hostSpeeds = { ...(data.hostSpeeds || {}) };
  const settings = mergeSettings(data.settings);
  return { enabledHosts, hostSpeeds, settings };
}

async function ensureDefaults() {
  const data = await chrome.storage.local.get(["enabledHosts", "hostSpeeds", "settings"]);
  if (!data.settings) {
    const { enabledHosts, hostSpeeds, settings } = await getStorageData();
    await chrome.storage.local.set({ enabledHosts, hostSpeeds, settings });
  }
}

function isHostEnabled(host, enabledHosts) {
  if (!host) return false;
  if (typeof enabledHosts[host] === "boolean") {
    return enabledHosts[host];
  }
  return true;
}

function getMediaTotals(tabId) {
  const frames = tabMedia.get(tabId);
  if (!frames) {
    return { totalVideos: 0, totalAudios: 0, frameCount: 0, activeRate: null };
  }
  let totalVideos = 0;
  let totalAudios = 0;
  let frameCount = 0;
  let activeRate = null;

  for (const info of frames.values()) {
    if (info.videoCount > 0 || info.audioCount > 0) {
      frameCount++;
      totalVideos += info.videoCount;
      totalAudios += info.audioCount;
      if (activeRate === null && typeof info.activeRate === "number") {
        activeRate = info.activeRate;
      }
    }
  }
  return { totalVideos, totalAudios, frameCount, activeRate };
}

async function buildTabState(tabId, url) {
  const host = extractHost(url);
  const { enabledHosts, hostSpeeds, settings } = await getStorageData();
  const enabled = isHostEnabled(host, enabledHosts);
  const speed = host && typeof hostSpeeds[host] === "number"
    ? clampSpeed(hostSpeeds[host])
    : DEFAULT_SPEED;
  const media = getMediaTotals(tabId);

  return {
    tabId,
    host,
    enabled,
    speed,
    settings,
    ...media
  };
}

async function updateBadge(tabId, state) {
  if (typeof tabId !== "number" || tabId < 0) return;
  try {
    if (!state || !state.enabled) {
      await chrome.action.setBadgeText({ tabId, text: "" });
      return;
    }
    const text = formatBadge(state.speed);
    await chrome.action.setBadgeText({ tabId, text });
    if (text) {
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#4f46e5" });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ tabId, color: "#ffffff" });
      }
    }
  } catch {
    // Tab may have closed
  }
}

async function broadcastToTab(tabId, state) {
  await updateBadge(tabId, state);
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: "APPLY_STATE",
      state
    });
  } catch {
    // Content script may not be active on restricted pages
  }
}

async function broadcastToHost(host) {
  if (!host) return;
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (typeof tab.id === "number" && extractHost(tab.url) === host) {
        const state = await buildTabState(tab.id, tab.url);
        await broadcastToTab(tab.id, state);
      }
    }
  } catch {
    // Ignore query errors
  }
}

async function resolveTargetTab(message, sender) {
  if (sender && sender.tab && typeof sender.tab.id === "number") {
    return sender.tab;
  }
  if (typeof message.tabId === "number") {
    try {
      return await chrome.tabs.get(message.tabId);
    } catch {
      return null;
    }
  }
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return activeTab || null;
}

chrome.runtime.onInstalled.addListener(() => {
  ensureDefaults();
});

chrome.runtime.onStartup.addListener(() => {
  ensureDefaults();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabMedia.delete(tabId);
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status === "loading" && changeInfo.url) {
    tabMedia.delete(tabId);
  }
  if ((changeInfo.status === "complete" || changeInfo.url) && tab && tab.url) {
    const state = await buildTabState(tabId, tab.url);
    await updateBadge(tabId, state);
  }
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab && tab.url) {
      const state = await buildTabState(tabId, tab.url);
      await updateBadge(tabId, state);
    }
  } catch {
    // Ignore
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return false;

  (async () => {
    const tab = await resolveTargetTab(message, sender);
    if (!tab || typeof tab.id !== "number") {
      sendResponse({ ok: false, error: "No active tab found" });
      return;
    }

    const tabId = tab.id;
    const host = extractHost(tab.url);

    switch (message.type) {
      case "GET_TAB_STATE": {
        const state = await buildTabState(tabId, tab.url);
        await updateBadge(tabId, state);
        sendResponse({ ok: true, state });
        return;
      }

      case "SET_SPEED": {
        if (!host) {
          sendResponse({ ok: false, error: "Unsupported page" });
          return;
        }
        const nextSpeed = clampSpeed(message.speed);
        const { enabledHosts, hostSpeeds, settings } = await getStorageData();
        enabledHosts[host] = true;
        hostSpeeds[host] = nextSpeed;
        if (nextSpeed !== 1) {
          settings.lastCustomSpeed = nextSpeed;
        }
        await chrome.storage.local.set({ enabledHosts, hostSpeeds, settings });
        await broadcastToHost(host);
        const state = await buildTabState(tabId, tab.url);
        sendResponse({ ok: true, state });
        return;
      }

      case "ADJUST_SPEED": {
        if (!host) {
          sendResponse({ ok: false, error: "Unsupported page" });
          return;
        }
        const { enabledHosts, hostSpeeds, settings } = await getStorageData();
        const current = typeof hostSpeeds[host] === "number" ? hostSpeeds[host] : DEFAULT_SPEED;
        const delta = Number(message.delta) || 0;
        const nextSpeed = clampSpeed(current + delta);
        enabledHosts[host] = true;
        hostSpeeds[host] = nextSpeed;
        if (nextSpeed !== 1) {
          settings.lastCustomSpeed = nextSpeed;
        }
        await chrome.storage.local.set({ enabledHosts, hostSpeeds, settings });
        await broadcastToHost(host);
        const state = await buildTabState(tabId, tab.url);
        sendResponse({ ok: true, state });
        return;
      }

      case "TOGGLE_RESET_SPEED": {
        if (!host) {
          sendResponse({ ok: false, error: "Unsupported page" });
          return;
        }
        const { enabledHosts, hostSpeeds, settings } = await getStorageData();
        const current = clampSpeed(
          typeof hostSpeeds[host] === "number" ? hostSpeeds[host] : DEFAULT_SPEED
        );
        const nextSpeed = current === 1 ? clampSpeed(settings.lastCustomSpeed || 1.5) : 1.0;
        enabledHosts[host] = true;
        hostSpeeds[host] = nextSpeed;
        await chrome.storage.local.set({ enabledHosts, hostSpeeds, settings });
        await broadcastToHost(host);
        const state = await buildTabState(tabId, tab.url);
        sendResponse({ ok: true, state });
        return;
      }

      case "TOGGLE_HOST": {
        if (!host) {
          sendResponse({ ok: false, error: "Unsupported page" });
          return;
        }
        const { enabledHosts, hostSpeeds, settings } = await getStorageData();
        enabledHosts[host] = Boolean(message.enabled);
        await chrome.storage.local.set({ enabledHosts, hostSpeeds, settings });
        await broadcastToHost(host);
        const state = await buildTabState(tabId, tab.url);
        sendResponse({ ok: true, state });
        return;
      }

      case "UPDATE_SETTINGS": {
        const { enabledHosts, hostSpeeds, settings } = await getStorageData();
        const nextSettings = mergeSettings({ ...settings, ...(message.patch || {}) });
        await chrome.storage.local.set({ enabledHosts, hostSpeeds, settings: nextSettings });
        if (host) {
          await broadcastToHost(host);
        }
        const state = await buildTabState(tabId, tab.url);
        sendResponse({ ok: true, state });
        return;
      }

      case "REPORT_MEDIA": {
        const frameId = typeof sender.frameId === "number" ? sender.frameId : 0;
        if (!tabMedia.has(tabId)) {
          tabMedia.set(tabId, new Map());
        }
        tabMedia.get(tabId).set(frameId, {
          videoCount: Number(message.videoCount) || 0,
          audioCount: Number(message.audioCount) || 0,
          activeRate: typeof message.activeRate === "number" ? message.activeRate : null,
          updatedAt: Date.now()
        });
        const totals = getMediaTotals(tabId);
        // Inform top frame about combined media counts across all frames.
        try {
          await chrome.tabs.sendMessage(
            tabId,
            { type: "MEDIA_TOTALS_UPDATED", totals },
            { frameId: 0 }
          );
        } catch {
          // Top frame may not be ready yet
        }
        sendResponse({ ok: true, totals });
        return;
      }

      case "TRIGGER_SCAN": {
        try {
          await chrome.tabs.sendMessage(tabId, { type: "RESCAN_MEDIA" });
        } catch {
          // Ignore
        }
        // Short pause to let frames reply with updated media counts
        await new Promise((resolve) => setTimeout(resolve, 150));
        const state = await buildTabState(tabId, tab.url);
        sendResponse({ ok: true, state });
        return;
      }

      default:
        sendResponse({ ok: false, error: `Unknown message type: ${message.type}` });
    }
  })();

  return true;
});
