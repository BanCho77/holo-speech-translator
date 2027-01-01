// HOLO Speech Translator settings popup.

const DEFAULTS = {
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
   showOverlay: true,
   diarize: true,
   tinyasrModel: "", // Model TinyASR yang dipilih untuk diunduh (kosong = belum ada)
};

const SPEECH_LANGUAGES = [
   "en-US",
   "en-GB",
   "id-ID",
   "ms-MY",
   "ja-JP",
   "ko-KR",
   "zh-CN",
   "zh-TW",
   "es-ES",
   "fr-FR",
   "de-DE",
   "it-IT",
   "pt-BR",
   "ru-RU",
   "ar-SA",
   "hi-IN",
   "th-TH",
   "vi-VN",
   "tr-TR",
   "nl-NL",
   "pl-PL",
   "uk-UA",
   "sv-SE",
   "da-DK",
   "nb-NO",
   "fi-FI",
   "cs-CZ",
   "el-GR",
   "he-IL",
   "hu-HU",
   "ro-RO",
   "sk-SK",
   "bg-BG",
   "hr-HR",
   "ca-ES",
   "fil-PH",
   "ta-IN",
   "te-IN",
   "bn-IN",
   "ur-PK",
   "fa-IR",
   "sr-RS",
   "sl-SI",
   "lt-LT",
   "lv-LV",
   "et-EE",
];

const TARGET_LANGUAGES = [
   "id",
   "en",
   "ms",
   "ja",
   "ko",
   "zh-CN",
   "zh-TW",
   "es",
   "fr",
   "de",
   "it",
   "pt",
   "ru",
   "ar",
   "hi",
   "th",
   "vi",
   "tr",
   "nl",
   "pl",
   "uk",
   "sv",
   "da",
   "no",
   "fi",
   "cs",
   "el",
   "he",
   "hu",
   "ro",
   "sk",
   "bg",
   "hr",
   "ca",
   "fil",
   "fa",
   "ur",
   "bn",
   "ta",
   "te",
];

const $ = (id) => document.getElementById(id);

let settings = { ...DEFAULTS };
let currentTab = null;
let engineState = null;
let pollTimer = null;
let saveTimer = null;
let pendingPatch = {};
let pendingRestart = false;
let uiLanguage = "en";

/* ------------------------------------------------------------------ */
/* Util                                                                */
/* ------------------------------------------------------------------ */

function fillSelect(select, codes, selected, emptyLabel = "") {
   select.innerHTML = "";
   for (const code of codes) {
      const option = document.createElement("option");
      option.value = code;
      option.textContent = code
         ? ExtensionI18n.languageLabel(code)
         : emptyLabel;
      if (code === selected) option.selected = true;
      select.appendChild(option);
   }
}

function toast(text, ms = 2600) {
   const el = $("toast");
   el.textContent = text;
   el.hidden = false;
   clearTimeout(toast.timer);
   toast.timer = setTimeout(() => {
      el.hidden = true;
   }, ms);
}

function debounceSave(patch, restartIfRunning = false) {
   pendingPatch = { ...pendingPatch, ...patch };
   pendingRestart = pendingRestart || restartIfRunning;
   clearTimeout(saveTimer);
   saveTimer = setTimeout(async () => {
      const payload = pendingPatch;
      const shouldRestart = pendingRestart;
      pendingPatch = {};
      pendingRestart = false;
      settings = { ...settings, ...payload };
      try {
         await chrome.storage.sync.set(payload);
      } catch {}
      if (shouldRestart && engineState) {
         try {
            await chrome.runtime.sendMessage({ type: "bg:restart" });
         } catch {}
      }
   }, 140);
}

/* ------------------------------------------------------------------ */
/* Status                                                              */
/* ------------------------------------------------------------------ */

function isSupportedTab(tab) {
   return Boolean(tab && /^https?:/i.test(tab.url || ""));
}

function setChip(kind, text) {
   $("statusDot").className = "status-dot " + (kind || "idle");
   $("statusText").textContent = text;
}

function renderEngineState() {
   const state = engineState;

   if (!state) {
      setChip("", uiText("readyStatus"));
      $("statusSub").textContent = isSupportedTab(currentTab)
         ? uiText("ready")
         : uiText("unsupportedTab");
      $("ctaLabel").textContent = uiText("start");
      $("ctaIcon").textContent = "▶";
      $("btnToggle").classList.remove("running");
      return;
   }

   const kind = state.statusKind || "rec";
   const chipLabel = kind === "rec" ? uiText("activeStatus") : kind === "err" ? uiText("issueStatus") : kind === "warn" ? uiText("warningStatus") : uiText("readyStatus");
   setChip(kind, chipLabel);
   $("statusSub").textContent = state.statusSub || state.statusTitle || "";
   $("statusSub").classList.toggle("err", kind === "err");

   if (state.active) {
      $("ctaLabel").textContent = uiText("stop");
      $("btnToggle").classList.add("running");
   } else {
      $("ctaLabel").textContent = uiText("restart");
      $("btnToggle").classList.remove("running");
   }
}

async function refreshStatus() {
   let state = null;
   try {
      const res = await chrome.runtime.sendMessage({ type: "engine:status" });
      if (res?.ok) state = res.state;
   } catch {
      state = null;
   }
   engineState = state;
   renderEngineState();
}

/* ------------------------------------------------------------------ */
/* Actions                                                            */
/* ------------------------------------------------------------------ */

async function openSidePanel() {
   if (!isSupportedTab(currentTab)) {
      toast(uiText("openVideoFirst"));
      return false;
   }
   if (!chrome.sidePanel?.open) {
      toast(uiText("panelNeedsChrome"));
      return false;
   }

   const btn = $("btnPanel");
   btn.disabled = true;
   const tabId = currentTab?.id;

   // 1) Start listening first (fire-and-forget). The background opens the
   //    engine window in side-panel mode (minimized), without stealing focus.
   if (tabId != null) {
      chrome.runtime.sendMessage({ type: "bg:start", tabId, panelOnly: true }).catch(() => {});
   }

   // 2) Open the side panel from the popup (valid user gesture).
   try {
      if (tabId != null) {
         await chrome.sidePanel.open({ tabId });
      } else {
         const win = await chrome.windows.getCurrent();
         await chrome.sidePanel.open({ windowId: win.id });
      }
   } catch (err) {
      toast(uiText("panelOpenFailed") + (err.message || err));
      btn.disabled = false;
      return false;
   }

   try { window.close(); } catch {}
   btn.disabled = false;
   return true;
}

async function startEngine() {
   if (!isSupportedTab(currentTab)) {
      toast(uiText("openVideoFirst"));
      return;
   }
   const btn = $("btnToggle");
   btn.disabled = true;
   try {
      const res = await chrome.runtime.sendMessage({ type: "bg:start", tabId: currentTab.id });
      if (!res?.ok) throw new Error(res?.error || uiText("startFailed"));
      await new Promise((resolve) => setTimeout(resolve, 350));
      await refreshStatus();
   } catch (err) {
      toast(err.message || uiText("startFailed"));
   } finally {
      btn.disabled = false;
   }
}

async function stopEngine() {
   const btn = $("btnToggle");
   btn.disabled = true;
   try {
      await chrome.runtime.sendMessage({ type: "bg:stop" });
      engineState = null;
      renderEngineState();
   } catch {
      toast(uiText("stopFailed"));
   }
   btn.disabled = false;
}

async function onToggle() {
   if (engineState) {
      if (engineState.active) await stopEngine();
      else {
         // Session exists but the engine stopped (e.g. error) — restart it.
         await stopEngine();
         await startEngine();
      }
   } else {
      await startEngine();
   }
}

/* ------------------------------------------------------------------ */
/* Translation engines (optional API keys)                              */
/* ------------------------------------------------------------------ */

const ENGINE_BOXES = {
   gemini: "boxGemini",
   groq: "boxGroq",
   cloudflare: "boxCloudflare",
   deepl: "boxDeepl",
   deepgram: "boxDeepgram",
   groq_whisper: "boxGroqWhisper",
};

let aiKeys = {};
let aiModels = {};

function engineSelects() {
   return [$("engineHome"), $("engineAi")].filter(Boolean);
}

function sttSelects() {
   return [$("sttEngineHome"), $("sttEngineAi")].filter(Boolean);
}

/* ------------------------------------------------------------------ */
/* TinyASR lokal: pilih model + unduh manual (tidak ada auto-download) */
/* ------------------------------------------------------------------ */

const TINYASR_DOWNLOAD_KEY = "tinyasrDownload";
const TINYASR_STALE_MS = 60000; // progres tidak bergerak selama ini = dianggap terputus

let lastTinyAsrDownload = null; // state { file, status, phase, got, total, error, at } dari background
let tinyAsrInFlight = ""; // file yang sedang dikirim dari popup ini ke background
const tinyAsrCache = new Map(); // file -> true/false (sudah tersimpan di Cache Storage)

function tinyAsrCatalog() {
   return globalThis.TinyAsrCatalog || null;
}

function tinyAsrModelSelects() {
   return [$("tinyAsrModelHome"), $("tinyAsrModelAi")].filter(Boolean);
}

function tinyAsrDownloadButtons() {
   return [$("btnTinyAsrDownloadHome"), $("btnTinyAsrDownloadAi")].filter(Boolean);
}

function currentTinyAsrModel() {
   const select = $("tinyAsrModelAi") || $("tinyAsrModelHome");
   return select ? select.value || "" : "";
}

function setTinyAsrModel(value) {
   for (const select of tinyAsrModelSelects()) select.value = value;
}

function tinyAsrModelName(file) {
   return tinyAsrCatalog()?.getModel?.(file)?.name || file || "";
}

function tinyAsrFormat(template, vars = {}) {
   return String(template || "").replace(/\{(\w+)\}/g, (_, key) =>
      vars[key] != null ? String(vars[key]) : ""
   );
}

// Isi dropdown model di Home & AI. Daftar model diambil dari katalog bersama;
// memilih opsi di sini tidak memicu unduhan apa pun.
function fillTinyAsrModelSelects() {
   const C = tinyAsrCatalog();
   if (!C) return;
   const locale = uiLanguage === "id" ? "id" : uiLanguage === "ja" ? "ja" : "en";
   const models = [...C.MODELS].sort((a, b) => a.name.localeCompare(b.name, locale));
   for (const select of tinyAsrModelSelects()) {
      select.innerHTML = "";
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = uiText("tinyAsrModelPlaceholder");
      select.appendChild(placeholder);
      for (const model of models) {
         const option = document.createElement("option");
         option.value = model.file;
         option.textContent = `${model.name} · ±${model.mb.toFixed(1)} MB`;
         select.appendChild(option);
      }
   }
   const selected = settings.tinyasrModel || "";
   setTinyAsrModel(C.getModel(selected) ? selected : "");
}

function isTinyAsrJobStale(state) {
   return Boolean(state) && state.status === "downloading" && Date.now() - Number(state.at || 0) > TINYASR_STALE_MS;
}

function tinyAsrDownloadActive(file, state) {
   return Boolean(state) && state.status === "downloading" && state.file === file && !isTinyAsrJobStale(state);
}

function tinyAsrProgressText(state) {
   const got = (Math.max(0, Number(state.got) || 0) / 1e6).toFixed(1);
   const total = (Math.max(0, Number(state.total) || 0) / 1e6).toFixed(1);
   if (state.phase === "runtime") {
      return tinyAsrFormat(uiText("tinyAsrPhaseRuntime"), { got, total });
   }
   if (state.phase === "vad") {
      return tinyAsrFormat(uiText("tinyAsrPhaseVad"), { got, total });
   }
   const pct = Number(total) > 0 ? Math.min(100, Math.round((Number(got) / Number(total)) * 100)) : null;
   return tinyAsrFormat(uiText("tinyAsrPhaseModel"), {
      model: tinyAsrModelName(state.file),
      got,
      total,
      pct: pct != null ? ` (${pct}%)` : "",
   });
}

async function probeTinyAsrCache(file) {
   const C = tinyAsrCatalog();
   if (!C || !file) return;
   const check = async () => {
      const [hasModel, hasRelaxed, hasPlain, hasVad] = await Promise.all([
         C.cacheHas(C.modelUrl(file)),
         C.cacheHas(C.cacheKeyFor(C.RUNTIME.relaxed)),
         C.cacheHas(C.cacheKeyFor(C.RUNTIME.plain)),
         C.cacheHas(C.cacheKeyFor(C.RUNTIME.vad)),
      ]);
      return hasModel && (hasRelaxed || hasPlain) && hasVad;
   };
   let ok = await check();
   // Hindari race dengan unduhan yang baru saja selesai saat pemeriksaan berjalan.
   if (!ok && lastTinyAsrDownload?.file === file && lastTinyAsrDownload?.status === "done") {
      ok = await check();
   }
   tinyAsrCache.set(file, ok);
   renderTinyAsrStatus();
}

function syncTinyAsrUI() {
   const C = tinyAsrCatalog();
   const homeStt = $("sttEngineHome")?.value || "chrome";
   const aiStt = $("sttEngineAi")?.value || "chrome";

   for (const [prefix, stt] of [
      ["Home", homeStt],
      ["Ai", aiStt],
   ]) {
      const visible = stt === "tinyasr";
      const row = $("tinyAsrModelRow" + prefix);
      const box = $("tinyAsrBox" + prefix);
      if (row) row.hidden = !visible;
      if (box) box.hidden = !visible;
   }
   if (!C) return;

   // Pastikan opsi sudah terisi sebelum loadEngineConfig selesai.
   const sample = $("tinyAsrModelHome");
   if (sample && !sample.options.length) fillTinyAsrModelSelects();
   renderTinyAsrStatus();
}

function renderTinyAsrStatus() {
   const C = tinyAsrCatalog();
   const file = currentTinyAsrModel();
   const model = C && file ? C.getModel(file) : null;
   const buttons = tinyAsrDownloadButtons();
   const statusNodes = [$("tinyAsrStatusHome"), $("tinyAsrStatusAi")].filter(Boolean);
   const warnNodes = [$("tinyAsrWarnHome"), $("tinyAsrWarnAi")].filter(Boolean);

   const setStatus = (text, kind = "") => {
      for (const el of statusNodes) {
         el.textContent = text;
         el.className = "note tinyasr-status" + (kind ? " " + kind : "");
      }
   };
   const setWarn = (text) => {
      for (const el of warnNodes) {
         el.textContent = text || "";
         el.hidden = !text;
      }
   };
   const setButtons = (label, disabled) => {
      for (const btn of buttons) {
         btn.textContent = label;
         btn.disabled = disabled;
      }
   };

   if (!C || !model) {
      setWarn("");
      setStatus(uiText("tinyAsrStatusNone"));
      setButtons(uiText("tinyAsrDownload"), true);
      return;
   }

   // Peringatan bila model tidak cocok dengan bahasa ucapan yang dipilih.
   // resolveForModel memeriksa dukungan bahasa pada model terpilih (termasuk
   // model multi-bahasa), bukan sekadar mencocokkan satu model default.
   const supported = C.resolveLanguage(settings.speechLang);
   const resolved = C.resolveForModel(settings.speechLang, model.file);
   if (!supported) {
      setWarn(
         tinyAsrFormat(uiText("tinyAsrUnsupportedLang"), {
            lang: ExtensionI18n.languageLabel(settings.speechLang),
         })
      );
   } else if (!resolved) {
      setWarn(
         tinyAsrFormat(uiText("tinyAsrMismatch"), {
            model: model.name,
            lang: ExtensionI18n.languageLabel(settings.speechLang),
         })
      );
   } else {
      setWarn("");
   }

   const dl = lastTinyAsrDownload;
   // Status cache selalu berasal dari pemeriksaan Cache Storage (atau unduhan
   // yang baru selesai di sesi ini), bukan sekadar riwayat "done" lama.
   const cached = tinyAsrCache.get(file) === true;
   const activeSame = tinyAsrDownloadActive(file, dl);
   const activeOther = Boolean(dl) && dl.status === "downloading" && dl.file !== file && !isTinyAsrJobStale(dl);

   if (tinyAsrInFlight === file && !activeSame) {
      setStatus(uiText("tinyAsrPreparingDownload"), "warn");
      setButtons(uiText("tinyAsrDownloading"), true);
      return;
   }
   if (activeSame) {
      setStatus(tinyAsrProgressText(dl), "warn");
      setButtons(uiText("tinyAsrDownloading"), true);
      return;
   }
   if (tinyAsrInFlight || activeOther) {
      const busyFile = tinyAsrInFlight || dl.file;
      setStatus(tinyAsrFormat(uiText("tinyAsrDownloadBusy"), { model: tinyAsrModelName(busyFile) }), "warn");
      setButtons(uiText("tinyAsrDownload"), true);
      return;
   }
   if (cached) {
      setStatus(uiText("tinyAsrStatusCached"), "ok");
      setButtons(uiText("tinyAsrDownload"), true);
      return;
   }
   if (dl && dl.file === file && dl.status === "error") {
      setStatus(tinyAsrFormat(uiText("tinyAsrDownloadFailed"), { error: dl.error || "?" }), "err");
      setButtons(uiText("tinyAsrDownload"), false);
      return;
   }
   if (dl && dl.file === file && dl.status === "downloading" && isTinyAsrJobStale(dl)) {
      setStatus(uiText("tinyAsrDownloadInterrupted"), "err");
      setButtons(uiText("tinyAsrDownload"), false);
      return;
   }
   setStatus(uiText("tinyAsrStatusNotCached"));
   setButtons(uiText("tinyAsrDownload"), false);
}

async function downloadTinyAsrModel() {
   const file = currentTinyAsrModel();
   if (!file) {
      toast(uiText("tinyAsrSelectFirst"));
      return;
   }
   if (tinyAsrInFlight) return;

   // Simpan pilihan lebih dulu supaya halaman engine memakai model yang sama.
   settings.tinyasrModel = file;
   setTinyAsrModel(file);
   tinyAsrInFlight = file;
   renderTinyAsrStatus();
   try {
      await chrome.storage.sync.set({ tinyasrModel: file });
   } catch {}

   try {
      const res = await chrome.runtime.sendMessage({ type: "bg:tinyasrDownload", file });
      const st = res?.state || null;
      if (res?.ok) {
         if (st) lastTinyAsrDownload = st;
         tinyAsrCache.set(file, true);
      } else if (st && st.file === file && st.status === "error") {
         // Kegagalan unduhan file ini (sudah dicatat background).
         lastTinyAsrDownload = st;
      } else if (st && st.status === "downloading" && st.file !== file && !isTinyAsrJobStale(st)) {
         // Unduhan lain masih berjalan: pertahankan statusnya; render akan
         // menampilkan pesan sibuk untuk file yang baru diminta.
         lastTinyAsrDownload = st;
      } else {
         // Mis. service worker tidak menjawab atau status tidak dikenal.
         lastTinyAsrDownload = {
            file,
            status: "error",
            phase: "done",
            error: res?.error || "?",
            at: Date.now(),
         };
      }
   } catch (err) {
      lastTinyAsrDownload = {
         file,
         status: "error",
         phase: "done",
         error: err?.message || String(err),
         at: Date.now(),
      };
      try {
         await chrome.storage.local.set({ [TINYASR_DOWNLOAD_KEY]: lastTinyAsrDownload });
      } catch {}
   } finally {
      tinyAsrInFlight = "";
      renderTinyAsrStatus();
   }
}

async function loadTinyAsrState() {
   try {
      const stored = await chrome.storage.local.get({ [TINYASR_DOWNLOAD_KEY]: null });
      lastTinyAsrDownload = stored[TINYASR_DOWNLOAD_KEY] || null;
   } catch {
      lastTinyAsrDownload = null;
   }
   const file = currentTinyAsrModel() || settings.tinyasrModel || "";
   if (file) await probeTinyAsrCache(file);
   renderTinyAsrStatus();
}

// Progres unduhan dari background (tetap berjalan walau popup ditutup).
chrome.storage.onChanged.addListener((changes, area) => {
   if (area !== "local" || !changes[TINYASR_DOWNLOAD_KEY]) return;
   lastTinyAsrDownload = changes[TINYASR_DOWNLOAD_KEY].newValue || null;
   if (lastTinyAsrDownload?.file && lastTinyAsrDownload.status === "done") {
      tinyAsrCache.set(lastTinyAsrDownload.file, true);
   }
   renderTinyAsrStatus();
});

/* ------------------------------------------------------------------ */
/* Versi terpasang, tombol Update, & tombol dukungan Ko-fi            */
/* ------------------------------------------------------------------ */
// Label versi memakai versi ekstensi yang terpasang (manifest). Tombol
// Update langsung membuka halaman update di situs HOLO; tidak ada
// pemeriksaan GitHub API maupun permintaan jaringan dari popup.
// Tombol Ko-fi membuka halaman donasi resmi di tab baru. Skrip widget
// pihak ketiga tidak dimuat karena diblokir CSP ekstensi Manifest V3.

const UPDATE_PAGE_URL = "https://holoexten.pages.dev/extensions/holo-speech-translator";
const KOFI_PAGE_URL = "https://ko-fi.com/Z4H12DH7LI";

function installedVersion() {
   try {
      return chrome.runtime.getManifest().version || "";
   } catch {
      return "";
   }
}

function formatVersionLabel(version) {
   const value = String(version || "").trim();
   if (!value) return "";
   return /^v/i.test(value) ? "v" + value.slice(1) : "v" + value;
}

function renderVersionLabel() {
   const versionEl = $("appVersion");
   if (!versionEl) return;
   const label = formatVersionLabel(installedVersion());
   if (!label) return;
   versionEl.textContent = label;
   versionEl.title = tinyAsrFormat(uiText("versionInstalledTitle"), { version: label });
}

async function openUpdatePage() {
   try {
      await chrome.tabs.create({ url: UPDATE_PAGE_URL });
   } catch {
      toast(uiText("updateOpenFailed"), 3600);
   }
}

async function openKofiPage() {
   try {
      await chrome.tabs.create({ url: KOFI_PAGE_URL });
   } catch {
      toast(uiText("kofiOpenFailed"), 3600);
   }
}

// Selected values are synced to both dropdowns (Home & AI), so both
// always represent the engine actually in use.
function currentEngine() {
   return ($("engineAi") && $("engineAi").value) || ($("engineHome") && $("engineHome").value) || "auto";
}

function currentSttEngine() {
   return ($("sttEngineAi") && $("sttEngineAi").value) || ($("sttEngineHome") && $("sttEngineHome").value) || "chrome";
}

// Both dropdowns (Home & AI) are always filled with the same value.
function setEngine(value) {
   for (const el of engineSelects()) el.value = value;
}

function setSttEngine(value) {
   for (const el of sttSelects()) el.value = value;
}

// The visible key fields follow the selection on the AI page (to manage/enter keys).
function syncEngineBoxes() {
   const aiEng = $("engineAi");
   const aiStt = $("sttEngineAi");
   const engine = aiEng ? aiEng.value : "auto";
   const stt = aiStt ? aiStt.value : "chrome";

   for (const [name, boxId] of Object.entries(ENGINE_BOXES)) {
      if (["gemini", "groq", "cloudflare", "deepl"].includes(name)) {
         $(boxId).hidden = name !== engine;
      } else if (["deepgram", "groq_whisper"].includes(name)) {
         $(boxId).hidden = name !== stt;
      }
   }

   // TinyASR runs fully locally and has no speaker diarization or API key.
   const diarizeEl = $("chkDiarize");
   if (diarizeEl) diarizeEl.disabled = stt === "tinyasr";
   const diarizeNote = $("diarizeNote");
   if (diarizeNote) {
      const key = stt === "tinyasr" ? "diarizeNoteTinyAsr" : "diarizeNote";
      diarizeNote.setAttribute("data-i18n", key);
      diarizeNote.textContent = uiText(key);
   }

   // Pemilih model TinyASR + tombol unduh manual hanya terlihat saat TinyASR dipilih.
   syncTinyAsrUI();
}

function fillEngineFields() {
   $("keyGemini").value = aiKeys.gemini || "";
   $("keyGroq").value = aiKeys.groq || "";
   $("cfAccount").value = aiKeys.cloudflareAccount || "";
   $("cfToken").value = aiKeys.cloudflareToken || "";
   $("keyDeepl").value = aiKeys.deepl || "";
   
   $("keyDeepgram").value = aiKeys.deepgram || "";
   $("keyGroqWhisper").value = aiKeys.groq_whisper || "";
}

async function saveTranslationKeys() {
   const engine = currentEngine();
   const keys = { ...aiKeys };
   const models = { ...aiModels };

   if (engine === "gemini") {
      keys.gemini = $("keyGemini").value.trim();
   } else if (engine === "groq") {
      keys.groq = $("keyGroq").value.trim();
   } else if (engine === "cloudflare") {
      keys.cloudflareAccount = $("cfAccount").value.trim();
      keys.cloudflareToken = $("cfToken").value.trim();
   } else if (engine === "deepl") {
      keys.deepl = $("keyDeepl").value.trim();
   }

   aiKeys = keys;
   aiModels = models;
   try {
      await chrome.storage.local.set({ aiKeys, aiModels });
      await chrome.storage.sync.set({ engine });
   } catch {}
   return engine;
}

async function saveSttKeys() {
   const stt = currentSttEngine();
   const keys = { ...aiKeys };

   keys.deepgram = $("keyDeepgram").value.trim();
   keys.groq_whisper = $("keyGroqWhisper").value.trim();

   aiKeys = keys;
   try {
      await chrome.storage.local.set({ aiKeys });
      await chrome.storage.sync.set({ sttEngine: stt });
      // The engine page listens for storage changes and reloads STT.
   } catch {}
   return stt;
}

async function refreshEngineStatus(message, kind = "") {
   const el = $("engineStatus");
   if (message) {
      el.className = "mini " + kind;
      el.textContent = message;
      return;
   }

   const engine = currentEngine();
   if (engine === "auto") {
      el.className = "mini";
      el.textContent = uiText("engineNoKey");
      return;
   }

   let info = null;
   try {
      const res = await chrome.runtime.sendMessage({ type: "bg:engineInfo" });
      if (res?.ok) info = res;
   } catch {}

   const item = info?.engines?.find((entry) => entry.name === engine);
   if (!item) {
      el.className = "mini";
      el.textContent = uiText("keyStatus");
      return;
   }
   if (!item.ready) {
      el.className = "mini err";
      el.textContent = uiText("engineIncomplete");
      return;
   }
   if (item.cooldownUntil > Date.now()) {
      el.className = "mini err";
      el.textContent =
         uiText("engineLimited") + (item.lastError ? " " + item.lastError : "");
      return;
   }
   el.className = "mini ok";
   el.textContent = uiText("engineReady");
}

async function loadEngineConfig() {
   let engine = "auto";
   try {
      const sync = await chrome.storage.sync.get({ engine: "auto" });
      engine = sync.engine || "auto";
   } catch {}
   let stt = "chrome";
   try {
      const sync = await chrome.storage.sync.get({ sttEngine: "chrome" });
      stt = sync.sttEngine || "chrome";
   } catch {}
   try {
      const local = await chrome.storage.local.get({ aiKeys: {}, aiModels: {} });
      aiKeys = local.aiKeys && typeof local.aiKeys === "object" ? local.aiKeys : {};
      aiModels = local.aiModels && typeof local.aiModels === "object" ? local.aiModels : {};
   } catch {}
   setEngine(engine);
   setSttEngine(stt);
   fillEngineFields();
   syncEngineBoxes();
   await refreshEngineStatus();
}

function initEngineUI() {
   // ---- Home & AI dropdowns are synced; both store the active selection ----
   const engHome = $("engineHome");
   if (engHome) {
      engHome.addEventListener("change", async () => {
         setEngine(engHome.value);
         syncEngineBoxes();
         try {
            await chrome.storage.sync.set({ engine: engHome.value });
         } catch {}
         await refreshEngineStatus();
      });
   }

   const sttHome = $("sttEngineHome");
   if (sttHome) {
      sttHome.addEventListener("change", async () => {
         setSttEngine(sttHome.value);
         syncEngineBoxes();
         try {
            await chrome.storage.sync.set({ sttEngine: sttHome.value });
         } catch {}
      });
   }

   const engAi = $("engineAi");
   if (engAi) {
      engAi.addEventListener("change", async () => {
         setEngine(engAi.value);
         syncEngineBoxes();
         try {
            await chrome.storage.sync.set({ engine: engAi.value });
         } catch {}
         await refreshEngineStatus();
      });
   }

   const sttAi = $("sttEngineAi");
   if (sttAi) {
      sttAi.addEventListener("change", async () => {
         setSttEngine(sttAi.value);
         syncEngineBoxes();
         try {
            await chrome.storage.sync.set({ sttEngine: sttAi.value });
         } catch {}
      });
   }

   // ---- TinyASR: memilih model TIDAK mengunduh; unduhan hanya lewat tombol ----
   for (const select of tinyAsrModelSelects()) {
      select.addEventListener("change", () => {
         const value = select.value || "";
         setTinyAsrModel(value);
         settings.tinyasrModel = value;
         debounceSave({ tinyasrModel: value });
         renderTinyAsrStatus();
         if (value) void probeTinyAsrCache(value);
         else renderTinyAsrStatus();
      });
   }
   for (const btn of tinyAsrDownloadButtons()) {
      btn.addEventListener("click", () => {
         void downloadTinyAsrModel();
      });
   }

$("btnSaveKey").addEventListener("click", async () => {
      const engine = await saveTranslationKeys();
      if (engine === "auto") {
         toast(uiText("googleNoKey"));
         return;
      }
      toast(uiText("keySaved"));
      await refreshEngineStatus(uiText("keySaved"), "ok");
   });

   $("btnSaveSttKey").addEventListener("click", async () => {
      await saveSttKeys();
      toast(uiText("sttKeySaved"));
      await refreshEngineStatus(uiText("sttKeySaved"), "ok");
   });

   // ----- Delete key icon (small ✕) -----
   const makeClearKey = (inputId, buttonSuffix, storageKeys) => {
      const btn = $("btnClear" + buttonSuffix);
      if (!btn) return;
      btn.addEventListener("click", async () => {
         const input = $(inputId);
         if (input) input.value = "";
         try {
            const keys = { ...(aiKeys || {}) };
            for (const k of storageKeys) delete keys[k];
            aiKeys = keys;
            await chrome.storage.local.set({ aiKeys });
            void refreshEngineStatus();
            toast("✕");
         } catch {}
      });
   };

   makeClearKey("keyGemini", "Gemini", ["gemini"]);
   makeClearKey("keyGroq", "Groq", ["groq"]);
   makeClearKey("keyDeepl", "Deepl", ["deepl"]);
   makeClearKey("keyDeepgram", "Deepgram", ["deepgram"]);
   makeClearKey("keyGroqWhisper", "GroqWhisper", ["groq_whisper"]);
   // Cloudflare: delete both (Account ID + Token)
   {
      const btn = $("btnClearCloudflare");
      if (btn) {
         btn.addEventListener("click", async () => {
            $("cfAccount").value = "";
            $("cfToken").value = "";
            const keys = { ...(aiKeys || {}) };
            delete keys.cloudflareAccount;
            delete keys.cloudflareToken;
            aiKeys = keys;
            await chrome.storage.local.set({ aiKeys });
            void refreshEngineStatus();
            toast("✕");
         });
      }
   }

   $("btnTestStt").addEventListener("click", async () => {
      const provider = currentSttEngine();
      const key =
         provider === "deepgram"
            ? $("keyDeepgram").value.trim()
            : provider === "groq_whisper"
              ? $("keyGroqWhisper").value.trim()
              : "";

      const btn = $("btnTestStt");
      btn.disabled = true;
      const label =
         provider === "deepgram"
            ? uiText("sttDeepgram")
            : provider === "groq_whisper"
              ? uiText("sttGroqWhisper")
              : provider === "tinyasr"
                ? uiText("sttTinyAsr")
                : uiText("sttChrome");
      await refreshEngineStatus(uiText("testingStt") + " " + label + "…");
      try {
         if (provider === "tinyasr") {
            await refreshEngineStatus(uiText("tinyAsrTestNote"), "ok");
            return;
         }
         const res = await chrome.runtime.sendMessage({ type: "bg:testStt", provider, key });
         if (!res?.ok) throw new Error(res?.error || "gagal");
         await refreshEngineStatus(uiText("sttReady") + " " + label + ": " + (res.text || "OK"), "ok");
      } catch (err) {
         await refreshEngineStatus(uiText("sttFailed") + " " + label + ": " + (err.message || err), "err");
      } finally {
         btn.disabled = false;
      }
   });

   $("btnTestEngine").addEventListener("click", async () => {
      const engine = currentEngine();
      if (engine === "auto") {
         await refreshEngineStatus(uiText("selectEngine"), "err");
         return;
      }
      const btn = $("btnTestEngine");
      const label = (engineSelects()[0]?.selectedOptions[0]?.textContent) || engine;
      btn.disabled = true;
      await refreshEngineStatus(uiText("testing") + " " + label + "…");
      try {
         const res = await chrome.runtime.sendMessage({
            type: "bg:testEngine",
            engine,
            keys: aiKeys,
         });
         if (!res?.ok) throw new Error(res?.error || "gagal");
         await refreshEngineStatus(uiText("testResult") + " (" + label + "): “" + (res.text || "OK") + "”", "ok");
         toast(uiText("testSuccess"));
      } catch (err) {
         await refreshEngineStatus(uiText("testFailed") + " " + (err.message || err), "err");
      } finally {
         btn.disabled = false;
      }
   });
}

/* ------------------------------------------------------------------ */
/* Initialization                                                     */
/* ------------------------------------------------------------------ */

function refreshLanguageSelects() {
   fillSelect($("speechLang"), SPEECH_LANGUAGES, settings.speechLang);
   fillSelect($("targetLang"), TARGET_LANGUAGES, settings.targetLang);

   const secondary = $("secondaryLang");
   if (secondary) {
      fillSelect(
         secondary,
         ["", ...TARGET_LANGUAGES],
         settings.secondaryLang || "",
         uiText("secondOff")
      );
   }
}

function applySettingsToUI() {
   refreshLanguageSelects();

   $("showTranscript").checked = settings.showTranscript !== false;
   $("showTranslation").checked = settings.showTranslation !== false;
   $("outline").checked = settings.outline !== false;
   $("tts").checked = Boolean(settings.tts);
   $("showOverlay").checked = settings.showOverlay !== false;

   $("fontSize").value = settings.fontSize;
   $("fontSizeValue").textContent = settings.fontSize + " px";
   $("bgOpacity").value = settings.bgOpacity;
   $("bgOpacityValue").textContent = Math.round(settings.bgOpacity * 100) + "%";
   $("sentencePause").value = settings.sentencePauseMs;
   $("sentencePauseValue").textContent = settings.sentencePauseMs + " ms";
   $("maxWords").value = String(settings.maxWords);
   $("segmentPreset").value = settings.segmentPreset || "auto";

   const diarizeEl = $("chkDiarize");
   if (diarizeEl) diarizeEl.checked = settings.diarize !== false;

   for (const button of document.querySelectorAll("#positionSeg button")) {
      button.classList.toggle("active", button.dataset.pos === settings.position);
   }

   $("secondaryEnabled").checked = Boolean(settings.secondaryEnabled);
   $("mixedLanguageEnabled").checked = Boolean(settings.mixedLanguageEnabled);
   $("secondaryLang").disabled = !settings.secondaryEnabled;
}

async function init() {
   await ExtensionI18n.load();
   uiLanguage = ExtensionI18n.lang;

   try {
      settings = { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
   } catch {}

   applySettingsToUI();
   initEngineUI();

   $("chkDiarize")?.addEventListener("change", () => {
      settings.diarize = $("chkDiarize").checked;
      debounceSave({ diarize: settings.diarize }, true);
   });

   try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      currentTab = tabs[0] || null;
   } catch {
      currentTab = null;
   }

   applyUiLanguage(uiLanguage);

   $("btnToggle").addEventListener("click", onToggle);
   $("btnPanel").addEventListener("click", () => {
      void openSidePanel();
   });

   $("speechLang").addEventListener("change", () => {
      settings.speechLang = $("speechLang").value;
      debounceSave({ speechLang: settings.speechLang }, true);
      renderTinyAsrStatus();
   });

   $("targetLang").addEventListener("change", () => {
      settings.targetLang = $("targetLang").value;
      debounceSave({ targetLang: settings.targetLang }, true);
   });

   $("secondaryLang").addEventListener("change", () => {
      settings.secondaryLang = $("secondaryLang").value;
      debounceSave({ secondaryLang: settings.secondaryLang });
   });

   $("secondaryEnabled").addEventListener("change", () => {
      settings.secondaryEnabled = $("secondaryEnabled").checked;
      $("secondaryLang").disabled = !settings.secondaryEnabled;
      if (!settings.secondaryEnabled) settings.secondaryLang = "";
      debounceSave({
         secondaryEnabled: settings.secondaryEnabled,
         secondaryLang: settings.secondaryLang,
      });
   });

   $("mixedLanguageEnabled").addEventListener("change", () => {
      settings.mixedLanguageEnabled = $("mixedLanguageEnabled").checked;
      debounceSave({ mixedLanguageEnabled: settings.mixedLanguageEnabled });
   });

   for (const [id, key] of [
      ["showTranscript", "showTranscript"],
      ["showTranslation", "showTranslation"],
      ["outline", "outline"],
      ["tts", "tts"],
   ]) {
      $(id).addEventListener("change", () => {
         settings[key] = $(id).checked;
         debounceSave({ [key]: settings[key] });
      });
   }

   $("fontSize").addEventListener("input", () => {
      const value = Number($("fontSize").value);
      $("fontSizeValue").textContent = value + " px";
      settings.fontSize = value;
      debounceSave({ fontSize: value });
   });

   $("bgOpacity").addEventListener("input", () => {
      const value = Number($("bgOpacity").value);
      $("bgOpacityValue").textContent = Math.round(value * 100) + "%";
      settings.bgOpacity = value;
      debounceSave({ bgOpacity: value });
   });

   $("sentencePause").addEventListener("input", () => {
      const value = Number($("sentencePause").value);
      $("sentencePauseValue").textContent = value + " ms";
      settings.sentencePauseMs = value;
      debounceSave({ sentencePauseMs: value });
   });

   $("maxWords").addEventListener("change", () => {
      const value = Number($("maxWords").value);
      settings.maxWords = value;
      debounceSave({ maxWords: value });
   });

   $("positionSeg").addEventListener("click", async (event) => {
      const button = event.target.closest("button[data-pos]");
      if (!button) return;
      const pos = button.dataset.pos;
      settings.position = pos;
      for (const item of document.querySelectorAll("#positionSeg button")) {
         item.classList.toggle("active", item === button);
      }
      // Manual drag on the overlay is reset when selecting a fixed position.
      try {
         await chrome.storage.local.remove("stPos");
      } catch {}
      debounceSave({ position: pos });
   });

   $("btnResetPos").addEventListener("click", async () => {
      try {
         await chrome.storage.local.remove("stPos");
      } catch {}
      toast(uiText("positionReset"));
   });

   $("showOverlay").addEventListener("change", async () => {
      settings.showOverlay = $("showOverlay").checked;
      debounceSave({ showOverlay: settings.showOverlay });
      if (currentTab?.id != null) {
         try {
            await chrome.tabs.sendMessage(currentTab.id, {
               type: settings.showOverlay ? "st:show" : "st:hide",
            });
         } catch {}
      }
   });

   $("btnUpdate")?.addEventListener("click", () => {
      void openUpdatePage();
   });

   $("btnKofi")?.addEventListener("click", () => {
      void openKofiPage();
   });

   $("btnHelp").addEventListener("click", async () => {
      try {
         await chrome.tabs.create({ url: chrome.runtime.getURL("help/help.html") });
      } catch {}
   });

   window.PopupShell?.setup();
   await loadEngineConfig();
   await loadTinyAsrState();
   await refreshStatus();
   pollTimer = setInterval(refreshStatus, 900);
}

window.addEventListener("unload", () => clearInterval(pollTimer));

function uiText(key) {
   return ExtensionI18n.t(key);
}

function applyUiLanguage(lang) {
   const next = ExtensionI18n.setLang(lang);
   uiLanguage = next;
   window.uiLanguage = next;

   document.documentElement.lang = next;
   document.title = uiText("documentTitle");
   ExtensionI18n.applyToElements(document);

   const languageSelect = $("uiLanguage");
   if (languageSelect) languageSelect.value = next;

   refreshLanguageSelects();
   fillTinyAsrModelSelects();
   renderVersionLabel();
   renderEngineState();

   const helpButton = $("btnHelp");
   if (helpButton) helpButton.setAttribute("aria-label", uiText("help"));

   try { syncEngineBoxes(); } catch {}
   try { refreshEngineStatus(); } catch {}
}

chrome.storage.onChanged.addListener((changes, area) => {
   if (area !== "local" || !changes.uiLanguage) return;
   const next = ExtensionI18n.normalize(changes.uiLanguage.newValue);
   if (next !== uiLanguage) applyUiLanguage(next);
});

init();
