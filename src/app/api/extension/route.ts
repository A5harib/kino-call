import { NextResponse } from "next/server";
import JSZip from "jszip";

const MANIFEST_JSON = JSON.stringify(
  {
    manifest_version: 3,
    name: "Kino Tab Remote Bridge",
    version: "1.0.0",
    description:
      "Lets Kino video calls remotely play, pause, seek, and sync volume on shared Netflix, YouTube, Prime Video, and streaming tabs.",
    permissions: ["tabs", "scripting"],
    host_permissions: ["<all_urls>"],
    background: {
      service_worker: "background.js",
    },
    content_scripts: [
      {
        matches: ["<all_urls>"],
        js: ["content-kino.js"],
        run_at: "document_idle",
      },
      {
        matches: ["<all_urls>"],
        js: ["content-media.js"],
        all_frames: true,
        run_at: "document_idle",
      },
    ],
  },
  null,
  2
);

const BACKGROUND_JS = `// Kino Tab Remote Bridge - Service Worker
let lastMediaTabId = null;
const kinoTabIds = new Set();

const STREAMING_HOSTS = [
  "netflix.com",
  "youtube.com",
  "youtu.be",
  "primevideo.com",
  "amazon.com",
  "disneyplus.com",
  "hulu.com",
  "max.com",
  "hbomax.com",
  "crunchyroll.com",
  "twitch.tv",
  "vimeo.com",
  "plex.tv",
  "hotstar.com",
  "apple.com"
];

function scoreTab(tab) {
  let score = 0;
  if (tab.audible) score += 50;
  if (tab.id === lastMediaTabId) score += 30;
  const url = (tab.url || "").toLowerCase();
  if (STREAMING_HOSTS.some((h) => url.includes(h))) score += 25;
  return score;
}

async function findTargetMediaTab(senderTabId) {
  const tabs = await chrome.tabs.query({});
  const candidates = tabs.filter(
    (t) =>
      t.id &&
      t.id !== senderTabId &&
      !kinoTabIds.has(t.id) &&
      t.url &&
      (t.url.startsWith("http://") || t.url.startsWith("https://"))
  );
  candidates.sort((a, b) => scoreTab(b) - scoreTab(a));
  return candidates[0] || null;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === "KINO_REGISTER_APP" && sender.tab && sender.tab.id) {
    kinoTabIds.add(sender.tab.id);
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === "KINO_MEDIA_EVENT" && sender.tab && sender.tab.id) {
    if (lastMediaTabId !== null && sender.tab.id !== lastMediaTabId) {
      return;
    }
    lastMediaTabId = sender.tab.id;
    const payload = {
      type: "KINO_TAB_STATE",
      state: {
        ...msg.state,
        tabId: sender.tab.id,
        title: sender.tab.title || msg.state.title || "",
      },
    };
    for (const kinoId of kinoTabIds) {
      chrome.tabs.sendMessage(kinoId, payload).catch(() => {
        kinoTabIds.delete(kinoId);
      });
    }
    return;
  }

  if (msg.type === "KINO_TAB_CMD") {
    const senderTabId = sender.tab ? sender.tab.id : null;
    findTargetMediaTab(senderTabId).then((target) => {
      if (!target || !target.id) {
        sendResponse({ ok: false, error: "No streaming tab found" });
        return;
      }
      lastMediaTabId = target.id;
      chrome.tabs
        .sendMessage(target.id, {
          type: "KINO_EXEC_MEDIA",
          action: msg.action,
          value: msg.value,
        })
        .then((res) => {
          sendResponse({
            ok: true,
            state: res
              ? { ...res, title: target.title || res.title || "", tabId: target.id }
              : null,
          });
        })
        .catch(() => {
          sendResponse({ ok: false, error: "Could not reach media tab" });
        });
    });
    return true;
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  kinoTabIds.delete(tabId);
  if (lastMediaTabId === tabId) lastMediaTabId = null;
});
`;

const CONTENT_KINO_JS = `// Bridge between the Kino web page and extension service worker
(function () {
  function isKinoPage() {
    return document.documentElement && document.documentElement.dataset.kinoApp === "true";
  }

  function announceReady() {
    if (!isKinoPage()) return;
    chrome.runtime.sendMessage({ type: "KINO_REGISTER_APP" }).catch(() => {});
    window.postMessage({ type: "KINO_BRIDGE_READY", version: "1.0.0" }, "*");
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || typeof event.data !== "object") return;
    if (!isKinoPage()) return;

    if (event.data.type === "KINO_BRIDGE_PING") {
      announceReady();
      return;
    }

    if (event.data.type === "KINO_TAB_CMD") {
      chrome.runtime
        .sendMessage({
          type: "KINO_TAB_CMD",
          action: event.data.action,
          value: event.data.value,
        })
        .then((res) => {
          window.postMessage(
            {
              type: "KINO_TAB_CMD_RESULT",
              requestId: event.data.requestId,
              ...(res || { ok: false }),
            },
            "*"
          );
        })
        .catch(() => {});
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "KINO_TAB_STATE" && isKinoPage()) {
      window.postMessage(msg, "*");
    }
  });

  // Check immediately and observe dataset flag
  announceReady();
  const observer = new MutationObserver(() => {
    if (isKinoPage()) {
      announceReady();
      observer.disconnect();
    }
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-kino-app"],
  });
})();
`;

const CONTENT_MEDIA_JS = `// Runs on streaming tabs (Netflix, YouTube, Prime, Disney+, etc.)
(function () {
  if (document.documentElement && document.documentElement.dataset.kinoApp === "true") {
    return;
  }

  function findPrimaryVideo() {
    const videos = Array.from(document.querySelectorAll("video"));
    if (videos.length === 0) return null;
    videos.sort((a, b) => {
      const aPlaying = !a.paused && a.readyState >= 2 ? 1 : 0;
      const bPlaying = !b.paused && b.readyState >= 2 ? 1 : 0;
      if (aPlaying !== bPlaying) return bPlaying - aPlaying;
      const aArea = a.clientWidth * a.clientHeight;
      const bArea = b.clientWidth * b.clientHeight;
      return bArea - aArea;
    });
    return videos[0] || null;
  }

  function readState(video) {
    return {
      playing: !video.paused && !video.ended,
      currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      volume: video.volume,
      muted: video.muted,
      playbackRate: video.playbackRate || 1,
      title: document.title || "",
      hostname: location.hostname,
    };
  }

  let hookedVideo = null;
  let lastPush = 0;

  function pushState(video, force) {
    const now = Date.now();
    if (!force && now - lastPush < 750) return;
    lastPush = now;
    chrome.runtime
      .sendMessage({ type: "KINO_MEDIA_EVENT", state: readState(video) })
      .catch(() => {});
  }

  function ensureHooks() {
    const v = findPrimaryVideo();
    if (!v || v === hookedVideo) return;
    hookedVideo = v;
    ["play", "pause", "seeked", "volumechange", "ratechange"].forEach((ev) => {
      v.addEventListener(ev, () => pushState(v, true));
    });
    v.addEventListener("timeupdate", () => pushState(v, false));
  }

  setInterval(ensureHooks, 2000);
  ensureHooks();

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== "KINO_EXEC_MEDIA") return;
    const video = findPrimaryVideo();
    if (!video) {
      sendResponse(null);
      return;
    }

    try {
      switch (msg.action) {
        case "play":
          video.play().catch(() => {});
          break;
        case "pause":
          video.pause();
          break;
        case "toggle":
          if (video.paused) video.play().catch(() => {});
          else video.pause();
          break;
        case "seek":
          if (typeof msg.value === "number" && Number.isFinite(msg.value)) {
            video.currentTime = Math.max(0, msg.value);
          }
          break;
        case "seekDelta":
          if (typeof msg.value === "number" && Number.isFinite(msg.value)) {
            video.currentTime = Math.max(0, video.currentTime + msg.value);
          }
          break;
        case "volume":
          if (typeof msg.value === "number" && Number.isFinite(msg.value)) {
            video.volume = Math.max(0, Math.min(1, msg.value));
            if (video.volume > 0 && video.muted) video.muted = false;
          }
          break;
        case "mute":
          video.muted = Boolean(msg.value);
          break;
        case "getState":
          break;
      }
      const state = readState(video);
      pushState(video, true);
      sendResponse(state);
    } catch {
      sendResponse(null);
    }
  });
})();
`;

const README_TXT = `Kino Tab Remote Bridge (Chrome / Edge / Brave)
==============================================

Install in 15 seconds:
1. Unzip this folder anywhere on your computer.
2. Open chrome://extensions (or edge://extensions) in your browser.
3. Turn on "Developer mode" in the top-right corner.
4. Click "Load unpacked" and pick the unzipped folder.
5. Return to your Kino room and click "Share Tab" on Netflix, YouTube, Prime Video, or Disney+.

Kino will automatically connect to the bridge so anyone in the call can play, pause, seek, and sync subtitles with exact tab timecodes.
`;

export async function GET() {
  const zip = new JSZip();
  zip.file("manifest.json", MANIFEST_JSON);
  zip.file("background.js", BACKGROUND_JS);
  zip.file("content-kino.js", CONTENT_KINO_JS);
  zip.file("content-media.js", CONTENT_MEDIA_JS);
  zip.file("README.txt", README_TXT);

  const bytes = await zip.generateAsync({ type: "uint8array" });

  return new NextResponse(Buffer.from(bytes), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="kino-tab-bridge-extension.zip"',
      "Cache-Control": "no-store",
    },
  });
}
