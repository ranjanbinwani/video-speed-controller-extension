(function installPageHook() {
  if (window.__vscPageHookInstalled) return;
  window.__vscPageHookInstalled = true;

  const CMD_EVENT = "vsc:cmd";
  const REPORT_EVENT = "vsc:report";
  const READY_EVENT = "vsc:ready";

  const state = {
    enabled: false,
    speed: 1.0,
    lockSpeed: true,
    preservesPitch: true
  };

  let internalWrite = false;
  const closedShadowRefs = [];
  const seenMediaRefs = [];
  const hasWeakRef = typeof WeakRef === "function";

  const origPlaybackRateDesc = Object.getOwnPropertyDescriptor(
    HTMLMediaElement.prototype,
    "playbackRate"
  );
  const origDefaultPlaybackRateDesc = Object.getOwnPropertyDescriptor(
    HTMLMediaElement.prototype,
    "defaultPlaybackRate"
  );
  const origPlay = HTMLMediaElement.prototype.play;
  const origAttachShadow = Element.prototype.attachShadow;

  function clamp(val) {
    const num = Number(val);
    if (!Number.isFinite(num)) return 1.0;
    return Math.round(Math.min(4.0, Math.max(0.25, num)) * 100) / 100;
  }

  function trackRef(list, obj) {
    if (!obj || !hasWeakRef) return;
    for (let i = list.length - 1; i >= 0; i--) {
      const existing = list[i].deref();
      if (!existing) {
        list.splice(i, 1);
      } else if (existing === obj) {
        return;
      }
    }
    list.push(new WeakRef(obj));
  }

  function setNativeRate(media, rate, preservesPitch) {
    if (!media) return;
    internalWrite = true;
    try {
      if (typeof preservesPitch === "boolean") {
        try {
          if ("preservesPitch" in media) media.preservesPitch = preservesPitch;
          if ("webkitPreservesPitch" in media) media.webkitPreservesPitch = preservesPitch;
          if ("mozPreservesPitch" in media) media.mozPreservesPitch = preservesPitch;
        } catch {
          // Ignore read-only pitch flags
        }
      }
      if (origDefaultPlaybackRateDesc && origDefaultPlaybackRateDesc.set) {
        origDefaultPlaybackRateDesc.set.call(media, rate);
      } else {
        media.defaultPlaybackRate = rate;
      }
      if (origPlaybackRateDesc && origPlaybackRateDesc.set) {
        origPlaybackRateDesc.set.call(media, rate);
      } else {
        media.playbackRate = rate;
      }
    } catch {
      // Ignore detached or restricted media elements
    } finally {
      internalWrite = false;
    }
  }

  function getNativeRate(media) {
    try {
      if (origPlaybackRateDesc && origPlaybackRateDesc.get) {
        return origPlaybackRateDesc.get.call(media);
      }
      return media.playbackRate;
    } catch {
      return 1.0;
    }
  }

  // Capture closed Shadow DOM roots without changing native behavior.
  if (typeof origAttachShadow === "function") {
    try {
      Element.prototype.attachShadow = function patchedAttachShadow(init) {
        const root = origAttachShadow.apply(this, arguments);
        if (init && init.mode === "closed") {
          trackRef(closedShadowRefs, root);
        }
        return root;
      };
    } catch {
      // Prototype may be non-writable in rare environments
    }
  }

  // Track every media element that attempts to play and enforce speed immediately.
  if (typeof origPlay === "function") {
    try {
      HTMLMediaElement.prototype.play = function patchedPlay() {
        trackRef(seenMediaRefs, this);
        if (state.enabled) {
          setNativeRate(this, state.speed, state.preservesPitch);
        }
        return origPlay.apply(this, arguments);
      };
    } catch {
      // Ignore if non-configurable
    }
  }

  // Guard playbackRate against player scripts resetting it back to 1x when locked.
  if (origPlaybackRateDesc && origPlaybackRateDesc.configurable) {
    try {
      Object.defineProperty(HTMLMediaElement.prototype, "playbackRate", {
        configurable: true,
        enumerable: origPlaybackRateDesc.enumerable,
        get() {
          return origPlaybackRateDesc.get.call(this);
        },
        set(value) {
          trackRef(seenMediaRefs, this);
          if (state.enabled && state.lockSpeed && state.speed !== 1.0 && !internalWrite) {
            setNativeRate(this, state.speed, state.preservesPitch);
            return;
          }
          origPlaybackRateDesc.set.call(this, value);
        }
      });
    } catch {
      // Ignore if environment disallows redefinition
    }
  }

  if (origDefaultPlaybackRateDesc && origDefaultPlaybackRateDesc.configurable) {
    try {
      Object.defineProperty(HTMLMediaElement.prototype, "defaultPlaybackRate", {
        configurable: true,
        enumerable: origDefaultPlaybackRateDesc.enumerable,
        get() {
          return origDefaultPlaybackRateDesc.get.call(this);
        },
        set(value) {
          trackRef(seenMediaRefs, this);
          if (state.enabled && state.lockSpeed && state.speed !== 1.0 && !internalWrite) {
            origDefaultPlaybackRateDesc.set.call(this, state.speed);
            return;
          }
          origDefaultPlaybackRateDesc.set.call(this, value);
        }
      });
    } catch {
      // Ignore if environment disallows redefinition
    }
  }

  function collectMediaFromRoot(root, results, visitedRoots) {
    if (!root || visitedRoots.has(root)) return;
    visitedRoots.add(root);

    let mediaNodes;
    try {
      mediaNodes = root.querySelectorAll("video, audio");
    } catch {
      mediaNodes = [];
    }
    for (let i = 0; i < mediaNodes.length; i++) {
      results.add(mediaNodes[i]);
    }

    let allElements;
    try {
      allElements = root.querySelectorAll("*");
    } catch {
      allElements = [];
    }
    for (let i = 0; i < allElements.length; i++) {
      const el = allElements[i];
      if (el && el.shadowRoot) {
        collectMediaFromRoot(el.shadowRoot, results, visitedRoots);
      }
    }
  }

  function getAllMediaElements() {
    const results = new Set();
    const visitedRoots = new Set();

    collectMediaFromRoot(document, results, visitedRoots);

    for (let i = closedShadowRefs.length - 1; i >= 0; i--) {
      const shadow = closedShadowRefs[i].deref();
      if (!shadow) {
        closedShadowRefs.splice(i, 1);
      } else {
        collectMediaFromRoot(shadow, results, visitedRoots);
      }
    }

    for (let i = seenMediaRefs.length - 1; i >= 0; i--) {
      const media = seenMediaRefs[i].deref();
      if (!media) {
        seenMediaRefs.splice(i, 1);
      } else {
        results.add(media);
      }
    }

    return Array.from(results);
  }

  function applyAndReport(forceReset) {
    const mediaList = getAllMediaElements();
    let videoCount = 0;
    let audioCount = 0;
    let activeRate = null;

    for (let i = 0; i < mediaList.length; i++) {
      const media = mediaList[i];
      const tag = (media.tagName || "").toUpperCase();
      if (tag === "VIDEO") videoCount++;
      else if (tag === "AUDIO") audioCount++;

      if (state.enabled) {
        setNativeRate(media, state.speed, state.preservesPitch);
      } else if (forceReset) {
        setNativeRate(media, 1.0, true);
      }

      if (activeRate === null) {
        activeRate = getNativeRate(media);
      }
    }

    window.dispatchEvent(
      new CustomEvent(REPORT_EVENT, {
        detail: JSON.stringify({
          videoCount,
          audioCount,
          activeRate
        })
      })
    );
  }

  window.addEventListener(CMD_EVENT, (event) => {
    let payload;
    try {
      payload = typeof event.detail === "string" ? JSON.parse(event.detail) : event.detail;
    } catch {
      return;
    }
    if (!payload || typeof payload !== "object") return;

    if (payload.type === "CONFIG") {
      const wasEnabled = state.enabled;
      state.enabled = Boolean(payload.enabled);
      state.speed = clamp(payload.speed);
      state.lockSpeed = Boolean(payload.lockSpeed);
      state.preservesPitch = payload.preservesPitch !== false;
      applyAndReport(wasEnabled && !state.enabled);
    } else if (payload.type === "SCAN") {
      applyAndReport(false);
    }
  });

  window.dispatchEvent(new CustomEvent(READY_EVENT));
})();
