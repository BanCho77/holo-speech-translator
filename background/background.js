// HOLO Speech Translator — background service worker.
// Responsibilities:
//  - Store settings.
//  - Open/close the "listener window" that captures tab audio and runs
//    SpeechRecognition (see listener.js).
//  - Act as a translation proxy (Google Translate) to avoid CORS issues.
//  - Relay keyboard commands and session status.

const DEFAULTS = {
   engine: "auto",
   speechLang: "ja-JP",
   targetLang: "id",
   secondaryLang: "",
   secondaryEnabled: false,
   mixedLanguageEnabled: false,
   showTranscript: true,
   showTranslation: true,
   outline: true,
   fontSize: 30,
   bgOpacity: 0.55,
   position: "bottom",
   tts: false,
   ttsRate: 1,
   playback: true,
   sentencePauseMs: 700,
   maxWords: 0,
   segmentPreset: "auto",
   panelOnly: false,
   showOverlay: true,
   sttEngine: "chrome",
   tinyasrModel: "", // Bahasa/model TinyASR yang dipilih pengguna untuk diunduh manual
   diarize: true,
};

const SESSION_KEY = "stSession"; // { tabId, windowId }

// Background error messages follow the selected interface language.
function BT(key) {
   return globalThis.ExtensionI18n?.t(key) ?? key;
}

/* ------------------------------------------------------------------ */
/* Settings                                                          */
/* ------------------------------------------------------------------ */

// Ensure clicking the extension icon ALWAYS opens popup.html, not the side panel.
if (chrome.sidePanel?.setPanelBehavior) {
   chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
}
chrome.action?.setPopup({ popup: "popup/popup.html" });

chrome.runtime.onInstalled.addListener(async () => {
   try {
      const stored = await chrome.storage.sync.get(null);
      const patch = {};
      for (const [key, value] of Object.entries(DEFAULTS)) {
         if (!(key in stored)) patch[key] = value;
      }
      if (Object.keys(patch).length) await chrome.storage.sync.set(patch);
   } catch (err) {
      console.warn("onInstalled:", err);
   }
});

/* ------------------------------------------------------------------ */
/* Session                                                                */
/* ------------------------------------------------------------------ */

async function getSession() {
   const stored = await chrome.storage.session.get(SESSION_KEY);
   return stored[SESSION_KEY] || null;
}

async function setSession(session) {
   if (session) {
      await chrome.storage.session.set({ [SESSION_KEY]: session });
   } else {
      await chrome.storage.session.remove(SESSION_KEY);
   }
}

async function hideOverlay(tabId) {
   if (tabId == null) return;
   try {
      await chrome.tabs.sendMessage(tabId, { type: "st:hide" });
   } catch {
      /* tab closed / not a web page — ignore */
   }
}

// Close the engine window without triggering additional side effects.
async function closeWindow(windowId) {
   if (windowId == null) return;
   try {
      await chrome.windows.remove(windowId);
   } catch {}
}

/* ------------------------------------------------------------------ */
/* History for the side panel                                         */
/* ------------------------------------------------------------------ */

const LOG_KEY = "stLog";
const LOG_LIMIT = 240;
const panelPorts = new Set();

let logState = { entries: [], draft: null, active: false, stt: null };
let logReady = null;
let logTimer = null;

function ensureLog() {
   if (!logReady) {
      logReady = (async () => {
         try {
            const [stored, session] = await Promise.all([
               chrome.storage.session.get(LOG_KEY),
               getSession(),
            ]);
            const saved = stored[LOG_KEY];
            if (saved && Array.isArray(saved.entries)) {
               logState = {
                  entries: saved.entries.slice(-LOG_LIMIT),
                  draft: saved.draft || null,
                  active: Boolean(session),
                  stt: saved.stt || null,
               };
            } else {
               logState.active = Boolean(session);
            }
         } catch {
            /* optional history — ignore */
         }
      })();
   }
   return logReady;
}

function persistLog() {
   clearTimeout(logTimer);
   logTimer = setTimeout(() => {
      try {
         chrome.storage.session.set({
            [LOG_KEY]: {
               entries: logState.entries.slice(-LOG_LIMIT),
               draft: logState.draft,
               active: logState.active,
               stt: logState.stt,
            },
         });
      } catch {}
   }, 250);
}

function panelState() {
   return {
      type: "panel:state",
      entries: logState.entries,
      draft: logState.draft,
      active: logState.active,
      stt: logState.stt,
   };
}

function pushPanel() {
   const state = panelState();
   for (const port of [...panelPorts]) {
      try {
         port.postMessage(state);
      } catch {
         panelPorts.delete(port);
      }
   }
}

async function clearLog() {
   await ensureLog();
   logState.entries = [];
   logState.draft = null;
   persistLog();
   pushPanel();
}

// STT engine status (e.g. Deepgram) is shown as a banner in the side panel.
async function setSttStatus(provider, level, message) {
   await ensureLog();
   logState.stt = {
      provider: provider || "",
      level: level === "error" ? "error" : level === "ok" ? "ok" : "info",
      message: String(message || "").slice(0, 600),
      at: Date.now(),
   };
   persistLog();
   pushPanel();
}

async function setLogActive(active) {
   await ensureLog();
   if (logState.active === active) return;
   logState.active = active;
   if (!active) logState.draft = null;
   persistLog();
   pushPanel();
}

async function addFinalLine(id, src, speaker) {
   if (!id || !src) return;
   await ensureLog();
   const entry = logState.entries.find((item) => item.id === id);
   if (entry) {
      entry.src = src;
      if (speaker != null) entry.speaker = speaker;
   } else {
      logState.entries.push({ id, src, dst: "", engine: "", speaker: speaker ?? null, at: Date.now() });
      if (logState.entries.length > LOG_LIMIT) {
         logState.entries.splice(0, logState.entries.length - LOG_LIMIT);
      }
   }
   logState.draft = null;
   persistLog();
   pushPanel();
}

async function setFinalTranslation(id, src, dst, secondaryDst, engine, speaker) {
   if (!id) return;
   await ensureLog();
   let entry = logState.entries.find((item) => item.id === id);
   if (!entry) {
      entry = { id, src: src || "", dst: "", secondaryDst: "", engine: "", speaker: speaker ?? null, at: Date.now() };
      logState.entries.push(entry);
      if (logState.entries.length > LOG_LIMIT) {
         logState.entries.splice(0, logState.entries.length - LOG_LIMIT);
      }
   }
   if (src) entry.src = src;
   if (speaker != null) entry.speaker = speaker;
   entry.dst = dst || "";
   entry.secondaryDst = secondaryDst || "";
   entry.engine = engine || "";
   persistLog();
   pushPanel();
}

async function setDraftLine(src, dst) {
   await ensureLog();
   logState.draft = src ? { src, dst: dst || "", at: Date.now() } : null;
   persistLog();
   pushPanel();
}

chrome.runtime.onConnect.addListener((port) => {
   if (port.name !== "panel") return;
   panelPorts.add(port);

   ensureLog().then(() => {
      try {
         port.postMessage(panelState());
      } catch {}
   });

   port.onMessage.addListener((msg) => {
      if (msg?.type === "clear") clearLog();
      if (msg?.type === "hello") {
         ensureLog().then(() => {
            try {
               port.postMessage(panelState());
            } catch {}
         });
      }
   });

   port.onDisconnect.addListener(() => {
      panelPorts.delete(port);
   });
});

// Quick Deepgram API key test from the service worker (no WebSocket) so
// the user gets the actual HTTP status.
async function testGroqWhisperKey(key) {
   if (!key) return { ok: false, error: "API key Groq kosong." };
   let res;
   try {
      res = await fetch("https://api.groq.com/openai/v1/models", {
         method: "GET",
         headers: { Authorization: "Bearer " + key },
      });
   } catch (err) {
      return { ok: false, error: "Tidak bisa menghubungi api.groq.com: " + (err?.message || err) };
   }
   const body = await res.text().catch(() => "");
   if (res.status === 401 || res.status === 403) {
      return { ok: false, error: `API key Groq ditolak (HTTP ${res.status}).` };
   }
   if (!res.ok) {
      return { ok: false, error: `Groq membalas HTTP ${res.status}.` };
   }
   return { ok: true, text: "API key Groq valid (Whisper siap)." };
}

async function testDeepgramKey(key) {
   if (!key) return { ok: false, error: "API key Deepgram kosong." };
   let res;
   try {
      res = await fetch("https://api.deepgram.com/v1/auth/token", {
         method: "POST",
         headers: { Authorization: "Token " + key },
      });
   } catch (err) {
      return { ok: false, error: "Tidak bisa menghubungi api.deepgram.com: " + (err?.message || err) };
   }
   const body = await res.text().catch(() => "");
   if (res.status === 401 || res.status === 403) {
      return { ok: false, error: `API key Deepgram ditolak (HTTP ${res.status}).` };
   }
   if (!res.ok) {
      return { ok: false, error: `Endpoint token membalas HTTP ${res.status}.` };
   }
   return { ok: true, text: "API key Deepgram valid." };
}

/* ===== Test translation engine keys ===== */

async function testGoogleTranslate() {
   try {
      const res = await fetch("https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=id&dt=t&q=hello", {
         method: "GET",
      });
      if (!res.ok) return { ok: false, error: "Google Translate HTTP " + res.status };
      return { ok: true, text: "Google Translate siap (tanpa kunci)." };
   } catch (err) {
      return { ok: false, error: "Tidak bisa menghubungi Google Translate: " + (err?.message || err) };
   }
}

async function testGeminiKey(key) {
   if (!key) return { ok: false, error: "API key Gemini kosong." };
   try {
      const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?key=" + encodeURIComponent(key));
      if (res.status === 400 || res.status === 403) return { ok: false, error: "API key Gemini ditolak." };
      if (!res.ok) return { ok: false, error: "Gemini HTTP " + res.status };
      return { ok: true, text: "API key Gemini valid." };
   } catch (err) {
      return { ok: false, error: "Tidak bisa menghubungi Gemini: " + (err?.message || err) };
   }
}

async function testGroqKey(key) {
   if (!key) return { ok: false, error: "API key Groq kosong." };
   try {
      const res = await fetch("https://api.groq.com/openai/v1/models", {
         headers: { Authorization: "Bearer " + key },
      });
      if (res.status === 401 || res.status === 403) return { ok: false, error: "API key Groq ditolak." };
      if (!res.ok) return { ok: false, error: "Groq HTTP " + res.status };
      return { ok: true, text: "API key Groq valid." };
   } catch (err) {
      return { ok: false, error: "Tidak bisa menghubungi Groq: " + (err?.message || err) };
   }
}

async function testCloudflareKey(accountId, token) {
   if (!accountId || !token) return { ok: false, error: "Account ID atau token Cloudflare kosong." };
   try {
      const res = await fetch("https://api.cloudflare.com/client/v4/accounts/" + encodeURIComponent(accountId) + "/ai/run/@cf/meta/llama-3.1-8b-instruct", {
         method: "POST",
         headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
         body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
      });
      if (res.status === 401 || res.status === 403) return { ok: false, error: "Kunci Cloudflare ditolak." };
      if (!res.ok) return { ok: false, error: "Cloudflare HTTP " + res.status };
      return { ok: true, text: "API key Cloudflare valid." };
   } catch (err) {
      return { ok: false, error: "Tidak bisa menghubungi Cloudflare: " + (err?.message || err) };
   }
}

async function testDeepLKey(key) {
   if (!key) return { ok: false, error: "API key DeepL kosong." };
   try {
      const isFree = /:fx$/i.test(key);
      const url = isFree ? "https://api-free.deepl.com/v2/usage" : "https://api.deepl.com/v2/usage";
      const res = await fetch(url, {
         headers: { Authorization: "DeepL-Auth-Key " + key },
      });
      if (res.status === 403) return { ok: false, error: "API key DeepL ditolak." };
      if (!res.ok) return { ok: false, error: "DeepL HTTP " + res.status };
      return { ok: true, text: "API key DeepL valid." };
   } catch (err) {
      return { ok: false, error: "Tidak bisa menghubungi DeepL: " + (err?.message || err) };
   }
}

async function startSession(tabId, panelOnlyOverride) {
   if (tabId == null) throw new Error(BT("errNoTab"));

   await enableSidePanel(tabId);

   const tab = await chrome.tabs.get(tabId).catch(() => null);
   if (!tab) throw new Error(BT("errTabNotFound"));
   if (tab.url && !/^https?:/i.test(tab.url)) {
      throw new Error(BT("errUnsupportedTab"));
   }

   // Release the old session first so windows.onRemoved does not treat the
   // window we close as "stopped by the user".
   const old = await getSession();
   await setSession(null);
   if (old?.windowId != null) {
      await closeWindow(old.windowId);
   }
   if (old?.tabId != null && old.tabId !== tabId) {
      await hideOverlay(old.tabId);
   }

   // Make sure the content script (overlay) is ready in the target tab.
   let overlayReady = false;
   try {
      const ping = await chrome.tabs.sendMessage(tabId, { type: "st:ping" });
      overlayReady = Boolean(ping);
   } catch {}

   if (!overlayReady) {
      try {
         await chrome.scripting.executeScript({
            target: { tabId },
            files: [
               "i18n/common.js",
               "i18n/en/common.js",
               "i18n/id/common.js",
               "i18n/ja/common.js",
               "content/content.js",
            ],
         });
         await new Promise((resolve) => setTimeout(resolve, 120));
         await chrome.tabs.sendMessage(tabId, { type: "st:ping" });
      } catch {}
   }

   const currentSettings = await chrome.storage.sync.get(DEFAULTS);
   const panelOnly = Boolean(panelOnlyOverride ?? currentSettings.panelOnly);

   if (panelOnly) {
      try { await chrome.sidePanel.open({ tabId }); } catch {}
   }

   const url = chrome.runtime.getURL("engine/listener.html") + "?tabId=" + encodeURIComponent(tabId) + "&panelOnly=" + (panelOnly ? "1" : "0");
   const win = await chrome.windows.create({
      url,
      type: "normal",
      width: 440,
      height: 300,
      focused: !panelOnly,
   });

   if (panelOnly) {
      try {
         await chrome.windows.update(win.id, { state: "minimized" });
      } catch {}
   }

   await setSession({ tabId, windowId: win.id, startedAt: Date.now(), panelOnly });
   await clearLog();
   await setLogActive(true);

   await hideOverlay(tabId);
   if (!panelOnly && currentSettings.showOverlay !== false) {
      try { await chrome.tabs.sendMessage(tabId, { type: "st:show" }); } catch {}
   }

   return { ok: true };
}

async function stopSession() {
   const session = await getSession();
   await setSession(null);
   if (session?.windowId != null) {
      // Tell the listener page to release audio/recognition first.
      try {
         await chrome.runtime.sendMessage({ type: "engine:stop" });
      } catch {}
      await closeWindow(session.windowId);
   }
   await hideOverlay(session?.tabId);
   await setLogActive(false);
   return { ok: true };
}

async function closeSidePanel(tabId) {
   if (tabId == null) return;
   for (const port of [...panelPorts]) {
      try {
         port.postMessage({ type: "panel:close" });
      } catch {}
   }
   try {
      await chrome.sidePanel?.setOptions?.({ tabId, enabled: false });
   } catch {}
}

async function enableSidePanel(tabId) {
   if (tabId == null) return;
   try {
      await chrome.sidePanel?.setOptions?.({ tabId, enabled: true, path: "panel/panel.html" });
   } catch {}
}

chrome.windows.onRemoved.addListener(async (windowId) => {
   const session = await getSession();
   if (!session || session.windowId !== windowId) return;
   await setSession(null);
   await hideOverlay(session.tabId);
   await setLogActive(false);
});

/* ------------------------------------------------------------------ */
/* Translation                                                          */
/* ------------------------------------------------------------------ */

const cache = new Map();
const CACHE_LIMIT = 400;

function memo(key, value) {
   if (cache.size >= CACHE_LIMIT) {
      const first = cache.keys().next().value;
      cache.delete(first);
   }
   cache.set(key, value);
}

function decodeEntities(text) {
   return String(text)
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

async function googleGtx(text, target, source) {
   const url =
      "https://translate.googleapis.com/translate_a/single?client=gtx&dj=1&dt=t" +
      "&ie=UTF-8&oe=UTF-8" +
      `&sl=${encodeURIComponent(source || "auto")}` +
      `&tl=${encodeURIComponent(target)}` +
      `&q=${encodeURIComponent(text.slice(0, 4000))}`;
   const res = await fetch(url, { cache: "no-store" });
   if (!res.ok) throw new Error(BT("errGoogleHttp") + res.status);
   const data = await res.json();
   const out = (data.sentences || [])
      .map((s) => s.trans || "")
      .join("")
      .trim();
   return out || null;
}

async function googleDictEx(text, target, source) {
   const url =
      "https://clients5.google.com/translate_a/t?client=dict-chrome-ex" +
      `&sl=${encodeURIComponent(source || "auto")}` +
      `&tl=${encodeURIComponent(target)}` +
      `&q=${encodeURIComponent(text.slice(0, 2000))}`;
   const res = await fetch(url, { cache: "no-store" });
   if (!res.ok) throw new Error(BT("errGoogleAltHttp") + res.status);
   const data = await res.json();
   if (typeof data === "string") return data;
   if (Array.isArray(data)) {
      if (Array.isArray(data[0])) {
         const out = data
            .map((row) => (Array.isArray(row) ? row[0] : row))
            .filter((part) => typeof part === "string")
            .join("")
            .trim();
         return out || null;
      }
      const first = data.find((part) => typeof part === "string");
      return first || null;
   }
   return null;
}

async function myMemory(text, target, source) {
   if (!source || source === "auto") return null; // source language is required
   const url =
      "https://api.mymemory.translated.net/get?q=" +
      encodeURIComponent(text.slice(0, 500)) +
      "&langpair=" +
      encodeURIComponent(source + "|" + target);
   const res = await fetch(url, { cache: "no-store" });
   if (!res.ok) throw new Error(BT("errMyMemoryHttp") + res.status);
   const data = await res.json();
   const out = decodeEntities(data?.responseData?.translatedText || "").trim();
   if (!out || /MYMEMORY WARNING/i.test(out)) return null;
   return out;
}

/* ------------------------------------------------------------------ */
/* AI translation engines (optional, keys stored locally)                */
/* ------------------------------------------------------------------ */

const AI_ENGINES = ["gemini", "groq", "cloudflare", "deepl"];

const ENGINE_NAMES = {
   google: "Google Translate",
   googleDictEx: "Google (cadangan)",
   myMemory: "MyMemory",
   gemini: "Gemini",
   groq: "Groq",
   cloudflare: "Cloudflare AI",
   deepl: "DeepL",
};

const DEFAULT_MODELS = {
   gemini: "gemini-3.5-flash-lite",
   groq: "openai/gpt-oss-20b",
   cloudflare: "@cf/meta/m2m100-1.2b",
};

const LANGUAGE_NAMES = {
   id: "Indonesian",
   en: "English",
   ms: "Malay",
   ja: "Japanese",
   ko: "Korean",
   "zh-CN": "Simplified Chinese",
   "zh-TW": "Traditional Chinese",
   es: "Spanish",
   fr: "French",
   de: "German",
   it: "Italian",
   pt: "Portuguese",
   ru: "Russian",
   ar: "Arabic",
   hi: "Hindi",
   th: "Thai",
   vi: "Vietnamese",
   tr: "Turkish",
   nl: "Dutch",
   pl: "Polish",
   uk: "Ukrainian",
   sv: "Swedish",
   da: "Danish",
   no: "Norwegian",
   fi: "Finnish",
   cs: "Czech",
   el: "Greek",
   he: "Hebrew",
   hu: "Hungarian",
   ro: "Romanian",
   sk: "Slovak",
   bg: "Bulgarian",
   hr: "Croatian",
   ca: "Catalan",
   fil: "Filipino",
   fa: "Persian",
   ur: "Urdu",
   bn: "Bengali",
   ta: "Tamil",
   te: "Telugu",
};

// DeepL uses its own language codes and does not support every language.
const DEEPL_TARGETS = {
   id: "ID",
   en: "EN-US",
   ms: "MS",
   ja: "JA",
   ko: "KO",
   "zh-CN": "ZH-HANS",
   "zh-TW": "ZH-HANT",
   es: "ES",
   fr: "FR",
   de: "DE",
   it: "IT",
   pt: "PT-BR",
   ru: "RU",
   ar: "AR",
   hi: "HI",
   th: "TH",
   vi: "VI",
   tr: "TR",
   nl: "NL",
   pl: "PL",
   uk: "UK",
   sv: "SV",
   da: "DA",
   no: "NB",
   fi: "FI",
   cs: "CS",
   el: "EL",
   he: "HE",
   hu: "HU",
   ro: "RO",
   sk: "SK",
   bg: "BG",
   hr: "HR",
   ca: "CA",
};

const PROVIDER_GAP_MS = { gemini: 4300, groq: 2100, cloudflare: 260, deepl: 160 };
const providerState = new Map();

let lastEngineUsed = "";
let lastEngineAt = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function baseLang(code) {
   return String(code || "").split("-")[0].toLowerCase();
}

let aiConfigCache = null;

chrome.storage.onChanged.addListener((changes, area) => {
   if (area === "sync" && changes.engine) aiConfigCache = null;
   if (area === "local" && (changes.aiKeys || changes.aiModels)) aiConfigCache = null;
});

async function getAIConfig() {
   if (aiConfigCache) return aiConfigCache;
   const [sync, local] = await Promise.all([
      chrome.storage.sync.get({ engine: "auto" }),
      chrome.storage.local.get({ aiKeys: {}, aiModels: {} }),
   ]);
   aiConfigCache = {
      engine: sync.engine || "auto",
      keys: local.aiKeys && typeof local.aiKeys === "object" ? local.aiKeys : {},
      models: local.aiModels && typeof local.aiModels === "object" ? local.aiModels : {},
   };
   return aiConfigCache;
}

function hasKeyFor(engine, keys) {
   const k = keys || {};
   if (engine === "gemini") return Boolean(k.gemini);
   if (engine === "groq") return Boolean(k.groq);
   if (engine === "cloudflare") return Boolean(k.cloudflareAccount && k.cloudflareToken);
   if (engine === "deepl") return Boolean(k.deepl);
   return false;
}

async function readHttpError(label, res) {
   let detail = "";
   try {
      const data = await res.json();
      detail = data?.error?.message || data?.message || data?.errors?.[0]?.message || "";
   } catch {}
   if (!detail) {
      try {
         detail = (await res.text()).slice(0, 160);
      } catch {}
   }
   return new Error(`${label} HTTP ${res.status}${detail ? ": " + detail : ""}`);
}

function tidyModelText(value) {
   let text = String(value || "").trim();
   text = text.replace(/^```[a-z-]*\s*/i, "").replace(/```$/, "").trim();
   if (
      (text.startsWith('"') && text.endsWith('"')) ||
      (text.startsWith("“") && text.endsWith("”")) ||
      (text.startsWith("'") && text.endsWith("'"))
   ) {
      text = text.slice(1, -1).trim();
   }
   text = text.replace(/^(terjemahan|translation|hasil)\s*:\s*/i, "");
   return text.trim();
}

// Extract text from various response shapes (Cloudflare/LLM/DeepL).
function extractText(data) {
   if (!data) return null;
   if (typeof data === "string") return data;
   const root = data.result !== undefined ? data.result : data;
   if (typeof root === "string") return root;
   if (Array.isArray(root.translations) && root.translations.length) {
      const first = root.translations[0];
      if (typeof first === "string") return first;
      if (first && typeof first.translation_text === "string") return first.translation_text;
      if (first && typeof first.text === "string") return first.text;
   }
   if (typeof root.translated_text === "string") return root.translated_text;
   if (typeof root.response === "string") return root.response;
   if (typeof root.text === "string") return root.text;
   if (Array.isArray(root)) {
      const parts = root
         .map((row) => (Array.isArray(row) ? row[0] : row))
         .filter((part) => typeof part === "string");
      if (parts.length) return parts.join("").trim();
   }
   return null;
}

function translationPrompt(text, target, sourceHint, context) {
   const targetName = LANGUAGE_NAMES[target] || target;
   const sourceName = sourceHint ? LANGUAGE_NAMES[sourceHint] || sourceHint : "";
   const origin = sourceName ? ` from ${sourceName}` : "";
   const contextBlock = context
      ? `\nConversation context (for understanding only, do not translate or repeat it): ${context}`
      : "";
   return (
      `Translate this live-stream subtitle${origin} into ${targetName}. ` +
      `Keep the speaker's tone, keep names and numbers, do not add explanations. ` +
      `Reply with the translation only.${contextBlock}\n\nSubtitle: ${text}`
   );
}

async function geminiTranslate(text, target, sourceHint, key, model, context) {
   const url =
      `https://generativelanguage.googleapis.com/v1beta/models/` +
      `${encodeURIComponent(model || DEFAULT_MODELS.gemini)}:generateContent?key=${encodeURIComponent(key)}`;
   const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
         contents: [{ role: "user", parts: [{ text: translationPrompt(text, target, sourceHint, context) }] }],
         generationConfig: { temperature: 0, maxOutputTokens: 400 },
      }),
   });
   if (!res.ok) throw await readHttpError("Gemini", res);
   const data = await res.json();
   const parts = data?.candidates?.[0]?.content?.parts || [];
   const out = parts.map((part) => part?.text || "").join(" ").trim();
   return tidyModelText(out) || null;
}

async function groqTranslate(text, target, sourceHint, key, model, context) {
   const body = {
      model: model || DEFAULT_MODELS.groq,
      temperature: 0,
      max_tokens: 400,
      messages: [
         {
            role: "system",
            content:
               "You translate subtitle lines. Output only the translation, with no quotes and no commentary.",
         },
         { role: "user", content: translationPrompt(text, target, sourceHint, context) },
      ],
   };
   if (/gpt-oss/i.test(body.model)) body.reasoning_effort = "low";

   const post = () =>
      fetch("https://api.groq.com/openai/v1/chat/completions", {
         method: "POST",
         headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${key}`,
         },
         body: JSON.stringify(body),
      });

   let res = await post();
   if (res.status === 400 && body.reasoning_effort) {
      // Some models do not accept the reasoning_effort parameter.
      delete body.reasoning_effort;
      res = await post();
   }
   if (!res.ok) throw await readHttpError("Groq", res);
   const data = await res.json();
   const out = data?.choices?.[0]?.message?.content || "";
   return tidyModelText(out) || null;
}

async function cloudflareTranslate(text, target, sourceHint, accountId, token, model) {
   const url =
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}` +
      `/ai/run/${model || DEFAULT_MODELS.cloudflare}`;
   const res = await fetch(url, {
      method: "POST",
      headers: {
         "Content-Type": "application/json",
         Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
         text,
         source_lang: baseLang(sourceHint) || "en",
         target_lang: baseLang(target),
      }),
   });
   if (!res.ok) throw await readHttpError("Cloudflare", res);
   const data = await res.json();
   const out = extractText(data);
   return tidyModelText(out) || null;
}

async function deeplTranslate(text, target, sourceHint, key) {
   const targetLang = DEEPL_TARGETS[target];
   if (!targetLang) throw new Error(BT("errDeeplTarget") + `"${target}".`);
   const isFree = /:fx$/i.test(key);
   const body = { text: [text], target_lang: targetLang };
   const sourceLang = baseLang(sourceHint).toUpperCase();
   if (sourceLang && sourceLang !== "AUTO") body.source_lang = sourceLang;

   const res = await fetch(isFree ? "https://api-free.deepl.com/v2/translate" : "https://api.deepl.com/v2/translate", {
      method: "POST",
      headers: {
         "Content-Type": "application/json",
         Authorization: `DeepL-Auth-Key ${key}`,
      },
      body: JSON.stringify(body),
   });
   if (!res.ok) throw await readHttpError("DeepL", res);
   const data = await res.json();
   return tidyModelText(data?.translations?.[0]?.text || "") || null;
}

async function runProvider(name, text, target, source, sourceHint, cfg, context) {
   const keys = cfg.keys || {};
   const models = cfg.models || {};

   if (name === "google") return googleGtx(text, target, source);
   if (name === "googleDictEx") return googleDictEx(text, target, source);
   if (name === "myMemory") return myMemory(text, target, sourceHint || source);

   if (name === "gemini") {
      if (!keys.gemini) throw new Error(BT("errGeminiKey"));
      return geminiTranslate(text, target, sourceHint, keys.gemini, models.gemini, context);
   }
   if (name === "groq") {
      if (!keys.groq) throw new Error(BT("errGroqKey"));
      return groqTranslate(text, target, sourceHint, keys.groq, models.groq, context);
   }
   if (name === "cloudflare") {
      if (!keys.cloudflareAccount || !keys.cloudflareToken) {
         throw new Error(BT("errCloudflareKey"));
      }
      return cloudflareTranslate(
         text,
         target,
         sourceHint,
         keys.cloudflareAccount,
         keys.cloudflareToken,
         models.cloudflare
      );
   }
   if (name === "deepl") {
      if (!keys.deepl) throw new Error(BT("errDeeplKey"));
      return deeplTranslate(text, target, sourceHint, keys.deepl);
   }

   throw new Error(BT("errUnknownEngine") + name);
}

function markProviderFailure(name, err) {
   const state = providerState.get(name) || { lastAt: 0, cooldownUntil: 0 };
   const message = String(err?.message || err || "");
   let cooldown = 30_000;
   if (/\b429\b/.test(message)) cooldown = 60_000;
   else if (/\b(401|403)\b/.test(message)) cooldown = 10 * 60_000;
   else if (/kuota|quota|exhausted/i.test(message)) cooldown = 5 * 60_000;
   state.cooldownUntil = Date.now() + cooldown;
   state.lastError = message;
   providerState.set(name, state);
}

async function throttleProvider(name) {
   const gap = PROVIDER_GAP_MS[name] || 0;
   if (!gap) return;
   const state = providerState.get(name) || { lastAt: 0, cooldownUntil: 0 };
   const wait = gap - (Date.now() - state.lastAt);
   if (wait > 0) await sleep(wait);
   state.lastAt = Date.now();
   providerState.set(name, state);
}

async function translateText(text, target, source, sourceHint, options) {
   const input = String(text || "").trim();
   if (!input || !target) return { text: "", translated: false };

   const cfg = await getAIConfig();
   const requested = options?.engine || cfg.engine || "auto";
   const isFinal = Boolean(options?.final);
   const wanted = AI_ENGINES.includes(requested) ? requested : null;

   const context = String(options?.context || "").slice(-600);
   const key = `${requested}\u0000${isFinal ? "final" : "draft"}\u0000${target}\u0000${context}\u0000${input}`;
   if (cache.has(key)) return { text: cache.get(key), engine: "cache", cached: true };

   // Interim previews use fast, quota-free Google; AI engines
   // are only used for final sentences so free quotas are not exhausted.
   const attempts = [];
   if (wanted && (isFinal || options?.forceAI)) attempts.push(wanted);
   attempts.push("google", "googleDictEx", "myMemory");

   let lastError = null;
   for (const name of attempts) {
      if (AI_ENGINES.includes(name)) {
         const state = providerState.get(name);
         if ((state?.cooldownUntil || 0) > Date.now()) {
            lastError = new Error(state?.lastError || `${ENGINE_NAMES[name]} ${BT("errRateLimited")}`);
            continue;
         }
         if (!hasKeyFor(name, cfg.keys)) {
            lastError = new Error(`${ENGINE_NAMES[name]}: ${BT("errEngineKeyMissing")}`);
            continue;
         }
         await throttleProvider(name);
      }

      try {
         const out = await runProvider(name, input, target, source, sourceHint, cfg, context);
         if (out) {
            memo(key, out);
            return { text: out, engine: name };
         }
      } catch (err) {
         lastError = err;
         markProviderFailure(name, err);
      }
   }
   throw lastError || new Error(BT("errTranslationFailed"));
}

/* ------------------------------------------------------------------ */
/* TinyASR lokal: unduh runtime + VAD + model secara manual            */
/* ------------------------------------------------------------------ */
// Hanya berjalan saat pengguna menekan "Unduh model" di popup. Halaman
// engine sendiri tidak pernah memanggil jaringan untuk aset TinyASR.

const TINYASR_DOWNLOAD_KEY = "tinyasrDownload";
let tinyAsrJob = null; // { file, promise }
let tinyAsrWriteChain = Promise.resolve(); // antrean tulis status unduhan ke storage.local

async function getTinyAsrDownload() {
   try {
      const stored = await chrome.storage.local.get({ [TINYASR_DOWNLOAD_KEY]: null });
      return stored[TINYASR_DOWNLOAD_KEY] || null;
   } catch {
      return null;
   }
}

function isValidWasm(buffer) {
   try {
      return Boolean(buffer) && WebAssembly.validate(new Uint8Array(buffer));
   } catch {
      return false;
   }
}

async function runTinyAsrDownload(file) {
   const C = globalThis.TinyAsrCatalog;
   if (!C) throw new Error("Katalog aset TinyASR tidak termuat.");
   const model = C.getModel(file);
   if (!model) throw new Error("Model TinyASR tidak dikenali: " + file);

   let lastWrite = 0;
   let lastState = null;
   const report = (patch, force = false) => {
      const now = Date.now();
      lastState = { file, ...patch, at: now };
      if (!force && now - lastWrite < 400) return tinyAsrWriteChain;
      lastWrite = now;
      const snapshot = { ...lastState };
      tinyAsrWriteChain = tinyAsrWriteChain
         .catch(() => {})
         .then(() => chrome.storage.local.set({ [TINYASR_DOWNLOAD_KEY]: snapshot }))
         .catch(() => {});
      return tinyAsrWriteChain;
   };

   // 1) Runtime WebAssembly: coba relaxed SIMD, lalu build biasa.
   await report({ status: "downloading", phase: "runtime", got: 0, total: 0, error: "" }, true);

   const relaxedKey = C.RUNTIME.relaxed.urls[0];
   const cachedRelaxed = await C.cacheGet(relaxedKey);
   if (!isValidWasm(cachedRelaxed)) {
      let relaxed = null;
      for (const url of C.RUNTIME.relaxed.urls) {
         try {
            const buf = await C.download(url, (got, total) => {
               void report({ status: "downloading", phase: "runtime", got, total, error: "" });
            });
            if (isValidWasm(buf)) {
               relaxed = buf;
               break;
            }
         } catch (err) {
            console.warn("[TinyASR] gagal mengunduh runtime relaxed:", url, err);
         }
      }
      if (relaxed) {
         if (!(await C.cachePut(relaxedKey, relaxed))) {
            throw new Error("Runtime TinyASR gagal disimpan ke cache browser.");
         }
      } else {
         const plainKey = C.RUNTIME.plain.urls[0];
         const cachedPlain = await C.cacheGet(plainKey);
         if (!isValidWasm(cachedPlain)) {
            let plain = null;
            for (const url of C.RUNTIME.plain.urls) {
               try {
                  const buf = await C.download(url, (got, total) => {
                     void report({ status: "downloading", phase: "runtime", got, total, error: "" });
                  });
                  if (isValidWasm(buf)) {
                     plain = buf;
                     break;
                  }
               } catch (err) {
                  console.warn("[TinyASR] gagal mengunduh runtime biasa:", url, err);
               }
            }
            if (!plain) throw new Error("Runtime TinyASR gagal diunduh.");
            if (!(await C.cachePut(plainKey, plain))) {
               throw new Error("Runtime TinyASR gagal disimpan ke cache browser.");
            }
         }
      }
   }

   // 2) VAD Silero.
   await report({ status: "downloading", phase: "vad", got: 0, total: 0, error: "" }, true);
   const vadKey = C.RUNTIME.vad.urls[0];
   let vad = await C.cacheGet(vadKey);
   if (!vad || !vad.byteLength) {
      let lastErr = null;
      for (const url of C.RUNTIME.vad.urls) {
         try {
            vad = await C.download(url, (got, total) => {
               void report({ status: "downloading", phase: "vad", got, total, error: "" });
            });
            break;
         } catch (err) {
            lastErr = err;
            vad = null;
            console.warn("[TinyASR] gagal mengunduh VAD:", url, err);
         }
      }
      if (!vad) throw new Error("VAD Silero gagal diunduh: " + (lastErr?.message || "tidak ada respons"));
      if (!(await C.cachePut(vadKey, vad))) {
         throw new Error("VAD Silero gagal disimpan ke cache browser.");
      }
   }

   // 3) Model bahasa yang dipilih pengguna.
   await report({ status: "downloading", phase: "model", got: 0, total: 0, error: "" }, true);
   const modelKey = C.modelUrl(model.file);
   let modelBuf = await C.cacheGet(modelKey);
   if (!modelBuf || !modelBuf.byteLength) {
      modelBuf = await C.download(modelKey, (got, total) => {
         void report({ status: "downloading", phase: "model", got, total, error: "" });
      });
      if (!modelBuf || !modelBuf.byteLength) throw new Error("Model TinyASR kosong.");
      if (!(await C.cachePut(modelKey, modelBuf))) {
         throw new Error("Model gagal disimpan ke cache browser (ruang penyimpanan mungkin penuh).");
      }
   }

   await report({ status: "done", phase: "done", error: "" }, true);
   return lastState;
}

async function startTinyAsrDownload(file) {
   const C = globalThis.TinyAsrCatalog;
   if (!C) throw new Error("Katalog aset TinyASR tidak termuat.");
   if (!C.getModel(file)) throw new Error("Model TinyASR tidak dikenali: " + file);

   if (tinyAsrJob) {
      if (tinyAsrJob.file === file) return tinyAsrJob.promise;
      const activeName = C.getModel(tinyAsrJob.file)?.name || tinyAsrJob.file;
      throw new Error(String(BT("tinyAsrDownloadBusy")).replace("{model}", activeName));
   }

   const promise = (async () => {
      try {
         return await runTinyAsrDownload(file);
      } catch (err) {
         const state = {
            file,
            status: "error",
            phase: "done",
            got: 0,
            total: 0,
            error: err?.message || String(err),
            at: Date.now(),
         };
         try {
            // Tunggu antrean tulisan progres agar tidak menimpa status error ini.
            await tinyAsrWriteChain.catch(() => {});
            await chrome.storage.local.set({ [TINYASR_DOWNLOAD_KEY]: state });
         } catch {}
         throw err;
      }
   })();

   tinyAsrJob = { file, promise };
   try {
      return await promise;
   } finally {
      if (tinyAsrJob?.promise === promise) tinyAsrJob = null;
   }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
   if (!msg || typeof msg.type !== "string") return false;

   (async () => {
      try { await ExtensionI18n.load(); } catch {}
      switch (msg.type) {
         case "bg:getSettings":
            return { ok: true, settings: await chrome.storage.sync.get(DEFAULTS) };

         case "bg:start":
            await startSession(msg.tabId ?? sender.tab?.id, msg.panelOnly);
            return { ok: true };

         case "bg:stop":
            return await stopSession();

         case "bg:restart": {
            const session = await getSession();
            if (!session) throw new Error(BT("errNoSession"));
            await stopSession();
            await startSession(session.tabId, session.panelOnly === true);
            return { ok: true };
         }

         case "bg:session": {
            const session = await getSession();
            if (!session || session.windowId == null) return { ok: true, active: false };
            // Only the session's source tab may restore the overlay.
            if (sender.tab?.id == null || sender.tab.id !== session.tabId) {
               return { ok: true, active: false };
            }
            try {
               await chrome.windows.get(session.windowId);
               return {
                  ok: true,
                  active: true,
                  tabId: session.tabId,
                  panelOnly: session.panelOnly === true,
               };
            } catch {
               await setSession(null);
               return { ok: true, active: false };
            }
         }

         case "bg:engineInfo": {
            const cfg = await getAIConfig();
            return {
               ok: true,
               engines: AI_ENGINES.map((name) => {
                  const state = providerState.get(name) || {};
                  return {
                     name,
                     ready: hasKeyFor(name, cfg.keys),
                     cooldownUntil: state.cooldownUntil || 0,
                     lastError: state.lastError || "",
                  };
               }),
            };
         }

         case "engine:status": {
            const session = await getSession();
            if (!session) return { ok: true, state: null };
            try {
               const result = await chrome.runtime.sendMessage({ type: "engine:status", windowId: session.windowId });
               if (result?.ok) return result;
            } catch {}
            return {
               ok: true,
               state: { active: true, statusKind: "warn", statusTitle: "Menyiapkan…", statusSub: "Jendela Mesin sedang memulai." },
            };
         }

         case "engine:split":
            try { await chrome.runtime.sendMessage({ type: "engine:split" }); } catch {}
            return { ok: true };

         case "engine:setFinalSentence":
            try { await chrome.runtime.sendMessage({ type: "engine:setFinalSentence", enabled: msg.enabled }); } catch {}
            return { ok: true };

         case "engine:stop":
            return await stopSession();

         case "bg:translate":
            return { ok: true, ...(await translateText(
               msg.text,
               msg.target,
               msg.source,
               msg.sourceHint,
               { engine: msg.engine, final: msg.final, forceAI: msg.forceAI, context: msg.context }
            )) };

         case "bg:logFinal":
            await addFinalLine(msg.id, msg.src, msg.speaker);
            return { ok: true };

         case "bg:logTranslation":
            await setFinalTranslation(msg.id, msg.src, msg.dst, msg.secondaryDst, msg.engine, msg.speaker);
            return { ok: true };

         case "bg:logDraft":
            await setDraftLine(msg.src, msg.dst);
            return { ok: true };

         case "bg:sttStatus":
            await setSttStatus(msg.provider, msg.level, msg.message);
            return { ok: true };

         case "bg:testEngine": {
            const engine = msg.engine || "auto";
            const keys = (msg.keys || {});
            if (engine === "auto" || engine === "google") {
               return await testGoogleTranslate();
            }
            if (engine === "gemini") {
               return await testGeminiKey(String(keys.gemini || "").trim());
            }
            if (engine === "groq") {
               return await testGroqKey(String(keys.groq || "").trim());
            }
            if (engine === "cloudflare") {
               return await testCloudflareKey(String(keys.cloudflareAccount || "").trim(), String(keys.cloudflareToken || "").trim());
            }
            if (engine === "deepl") {
               return await testDeepLKey(String(keys.deepl || "").trim());
            }
            return { ok: false, error: "Mesin terjemahan tidak dikenali: " + engine };
         }

         case "bg:testStt": {
            const provider = msg.provider || "deepgram";
            const k = String(msg.key || "").trim();
            if (provider === "deepgram") {
               return await testDeepgramKey(k);
            }
            if (provider === "groq_whisper") {
               return await testGroqWhisperKey(k);
            }
            if (provider === "tinyasr") {
               // Lokal di halaman engine: tanpa API key. Tidak ada unduhan yang dimulai di sini.
               return {
                  ok: true,
                  text: "TinyASR lokal tidak memerlukan API key. Pilih bahasa model lalu klik Unduh model di popup.",
               };
            }
            return {
               ok: false,
               error: `Uji otomatis untuk ${provider} belum tersedia.`,
            };
         }

         case "bg:tinyasrDownload": {
            // Unduh runtime + VAD + model yang dipilih. Hanya dipicu tombol
            // "Unduh model" pada popup; tidak pernah dipanggil otomatis.
            const file = String(msg.file || "").trim();
            try {
               const state = await startTinyAsrDownload(file);
               return { ok: true, state };
            } catch (err) {
               return { ok: false, error: err?.message || String(err), state: await getTinyAsrDownload() };
            }
         }

         case "bg:tinyasrStatus":
            return { ok: true, state: await getTinyAsrDownload() };

         case "bg:logClear":
            await clearLog();
            return { ok: true };

         case "bg:logState":
            await ensureLog();
            return {
               ok: true,
               entries: logState.entries,
               draft: logState.draft,
               active: logState.active,
               stt: logState.stt,
            };

         case "bg:sessionEnded": {
            const session = await getSession();
            if (!session) return { ok: true };
            if (msg.windowId != null && session.windowId !== msg.windowId) return { ok: true, ignored: true };
            await setSession(null);
            await hideOverlay(session.tabId);
            await setLogActive(false);
            return { ok: true };
         }

         default:
            return { ok: false, error: BT("errUnknownMessage") + msg.type };
      }
   })()
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));

   return true;
});

chrome.commands.onCommand.addListener(async (command, tab) => {
   if (command !== "toggle") return;
   try { await ExtensionI18n.load(); } catch {}
   const session = await getSession();
   if (session) await stopSession();
   else if (tab?.id != null) {
      try { await startSession(tab.id); } catch (err) { console.warn("Gagal mulai:", err); }
   }
});

// Shared i18n dictionaries are loaded relative to this service worker entry.
try {
  importScripts(
    "../assets/tinyasr/tinyasr-catalog.js",
    "../i18n/common.js",
    "../i18n/en/common.js",
    "../i18n/id/common.js",
    "../i18n/ja/common.js"
  );
} catch (err) {
  console.warn("Background i18n import:", err);
}
