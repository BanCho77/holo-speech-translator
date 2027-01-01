// HOLO Speech Translator — "engine" page.
// Captures tab audio (chrome.tabCapture), then runs Chrome speech recognition
// with a MediaStreamTrack (SpeechRecognition.start(track), Chrome 135+).
// Transcript + translation results are sent to the overlay in the video tab.

const $ = (id) => document.getElementById(id);

const view = {
   dot: $("dot"),
   title: $("statusTitle"),
   sub: $("statusSub"),
   src: $("src"),
   dst: $("dst"),
   langPair: $("langPair"),
   clock: $("clock"),
   fatal: $("fatal"),
   fatalTitle: $("fatalTitle"),
   fatalText: $("fatalText"),
};

const params = new URLSearchParams(location.search);
const targetTabId = Number(params.get("tabId"));
const panelOnlyMode = params.get("panelOnly") === "1";

// Window ID of this window, so a "stop" signal from the old window does not
// clear the new session during a restart.
let myWindowId = null;
chrome.windows
   .getCurrent()
   .then((win) => {
      myWindowId = win?.id ?? null;
   })
   .catch(() => {});

// Languages are shown via ExtensionI18n.languageLabel() from i18n/common.js.

const DEFAULTS = {
   speechLang: "ja-JP",
   targetLang: "id",
   secondaryLang: "",
   secondaryEnabled: false,
   mixedLanguageEnabled: false,
   showTranscript: true,
   showTranslation: true,
   tts: false,
   playback: true,
   sentencePauseMs: 700,
   maxWords: 0,
   segmentPreset: "auto",
   sttEngine: "chrome", // Added
   tinyasrModel: "", // Model TinyASR yang dipilih & diunduh manual dari popup
   diarize: true,
};

let settings = { ...DEFAULTS };

let stream = null;
let track = null;
let audioCtx = null;
let gainNode = null;

let recognition = null;
let running = false;
let stopping = false;
let restartTimer = null;
let watchdogTimer = null;
let clockTimer = null;

let finals = [];
let interim = "";
let lastText = "";
let translation = "";
let secondaryTranslation = "";
let lastSegmentId = "";
let draftVersion = 0;
let pendingDraft = null;
let finalQueue = [];
let sentenceBuffer = [];
let sentenceTimer = null;
let translating = false;
let lastTranslateAt = 0;
let lastEngine = "";
let segCounter = 0;
let recTrack = null;
// Default: HARD SPLIT (new block). "Final sentence" = option to continue into
// the same sentence, off by default.
let finalSentence = false;

const ENGINE_LABELS = {
   chrome: "Chrome STT",
   google: "Google",
   googleDictEx: "Google",
   myMemory: "MyMemory",
   gemini: "Gemini",
   groq: "Groq",
   cloudflare: "Cloudflare",
   deepl: "DeepL",
   deepgram: "Deepgram",
   groq_whisper: "Groq Whisper",
   tinyasr: "TinyASR (lokal)",
};

let lastEventAt = 0;
let startedAt = 0;
let statusKind = "idle";
let statusTitle = "";
let statusSub = "";
let errorText = "";
let audioBlocked = false;
let restartBackoff = 250;

let recentTranslations = [];
let displaySeq = 0;
let sttRunToken = 0;

/* ------------------------------------------------------------------ */
/* Util                                                                */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function clean(text) {
   return String(text || "")
      .replace(/\s+/g, " ")
      .replace(/^>>\s*/, "")
      .trim();
}

// Text of the segment currently displayed = sentence not yet flushed + interim.
// Translation is always made from the same text so subtitles do not drift.
function activeTranscript() {
   let text = clean([...sentenceBuffer, interim].filter(Boolean).join(" "));
   if (text.length > 260) text = text.slice(text.length - 260);
   return text;
}

function setStatus(kind, title, sub) {
   statusKind = kind;
   statusTitle = title;
   if (sub !== undefined) statusSub = sub;
   view.dot.className = "dot " + kind;
   view.title.textContent = title;
   view.sub.textContent = statusSub;
}

function setSub(sub) {
   statusSub = sub;
   view.sub.textContent = sub;
}

// Warn once if Chrome blocks playback of tab audio.
function refreshAudioHint() {
   const blocked = Boolean(running && audioCtx && audioCtx.state !== "running");
   if (blocked === audioBlocked) return;
   audioBlocked = blocked;
   if (blocked) {
      setSub(ET("audioHeld"));
   } else if (running) {
      setStatus("rec", ET("listening"), ET("audioActive") + " • " + languagePairLabel());
   }
}

function sendToOverlay(msg) {
   if (!Number.isFinite(targetTabId)) return;
   try {
      chrome.tabs.sendMessage(targetTabId, msg).catch(() => {});
   } catch {}
}

// Send the line to the background for the side panel history.
function logToBackground(msg) {
   try {
      chrome.runtime.sendMessage(msg).catch(() => {});
   } catch {}
}

function makeSegmentId() {
   segCounter = (segCounter + 1) % 1000000;
   return Date.now().toString(36) + "-" + segCounter.toString(36);
}

function snapshot() {
   return {
      active: running,
      tabId: targetTabId,
      statusKind,
      statusTitle,
      statusSub,
      transcript: activeTranscript() || lastText,
      translation,
      speechLang: settings.speechLang,
      targetLang: settings.targetLang,
      startedAt,
      error: errorText,
      sttEngine: settings.sttEngine,
      diarize: settings.diarize,
   };
}

function showFatal(title, text, canGrant = false) {
   errorText = text;
   view.fatal.hidden = false;
   view.fatalTitle.textContent = title;
   view.fatalText.textContent = text;
   $("btnGrant").hidden = !canGrant;
   setStatus("err", title, text);
   // Also show it in the side panel so errors are not "lost" while
   // the Engine window is minimized.
   logToBackground({ type: "bg:sttStatus", provider: "Engine", level: "error", message: text });
}

/* ------------------------------------------------------------------ */
/* Start                                                               */
/* ------------------------------------------------------------------ */

let aiKeys = {};

async function loadSettings() {
   try {
      const res = await chrome.runtime.sendMessage({ type: "bg:getSettings" });
      if (res?.ok && res.settings) settings = { ...DEFAULTS, ...res.settings };
   } catch {
      /* use default */
   }
   try {
      const local = await chrome.storage.local.get({ finalSentence: false, aiKeys: {} });
      finalSentence = local.finalSentence === true;
      aiKeys = local.aiKeys || {};
      
      // Fallback: read STT settings directly from storage if the background message fails/is slow
      const sync = await chrome.storage.sync.get({ sttEngine: "chrome", tinyasrModel: "" });
      settings.sttEngine = sync.sttEngine;
      settings.tinyasrModel = sync.tinyasrModel || "";
   } catch {}
}

window.onAiSttResult = ({ transcript, isFinal, words }) => {
   lastEventAt = Date.now();
   const chunk = clean(transcript);
   if (!chunk) return;

   // Get the last speaker from `words` (Deepgram sends `speaker: 0/1/2…`).
   const diarization = engineSupportsDiarization();
   const lastSpeaker = diarization ? lastWordSpeaker(words) : null;
   if (lastSpeaker != null) {
      currentSpeaker = lastSpeaker;
      speakerActive.set(currentSpeaker, true);
      speakerSeen = true;
   } else if (!diarization) {
      // TinyASR/Groq Whisper send no speaker labels. Clear any label left over
      // from a previous Deepgram session so it is not reused by mistake.
      currentSpeaker = null;
   } else if (!speakerSeen && !diarizeNoticeShown) {
      // Speaker not detected yet (Deepgram needs ~2-3 seconds of initial audio
      // to distinguish speakers). Report it to the sub-status.
      diarizeNoticeShown = true;
      setSub(sttProviderLabel() + " aktif · mendeteksi pembicara…");
   }

   if (isFinal) {
      finals.push(chunk);
      while (finals.length > 4) finals.shift();
      interim = "";
      draftVersion += 1;
      translation = "";
      secondaryTranslation = "";
      sentenceBuffer.push(chunk);
      pendingDraft = null;
      const text = activeTranscript();
      lastText = text;
      view.src.textContent = text;
      view.dst.textContent = "…";
      view.dst.classList.add("pending");
      sendToOverlay({
         type: "st:result",
         transcript: text,
         translation: "",
         isFinal: true,
         pending: true,
         speaker: currentSpeaker,
      });

      const bufferedText = clean(sentenceBuffer.join(" "));
      const maxWords = Number(settings.maxWords) || 0;
      if (/[,.!?;:，。！？；：、]$/u.test(chunk) || (maxWords > 0 && wordCount(bufferedText) >= maxWords)) {
         flushSentenceBuffer();
      } else {
         scheduleSentenceFlush();
      }
   } else {
      interim = chunk;
      publishDraft(chunk, currentSpeaker);
   }
};

// Get `speaker` (0-based) from the last valid word. Deepgram sometimes
// sends `speaker` as a number, sometimes as a string ("0"), so both are
// handled.
function lastWordSpeaker(words) {
   if (!Array.isArray(words) || !words.length) return null;
   for (let i = words.length - 1; i >= 0; i -= 1) {
      const w = words[i];
      if (!w || !w.word || !w.word.trim()) continue;
      const sp = w.speaker;
      const num = typeof sp === "string" ? Number.parseInt(sp, 10) : sp;
      if (typeof num === "number" && Number.isFinite(num)) return num;
   }
   return null;
}

// Follow the last speaker (used by flushSentenceBuffer & publishFinal).
let currentSpeaker = null;
let speakerActive = new Map();
let speakerSeen = false;
let diarizeNoticeShown = false;

// True when the user selected a non-Chrome STT engine (cloud or local TinyASR).
function usingAiStt() {
   return Boolean(settings.sttEngine && settings.sttEngine !== "chrome");
}

// Only Deepgram supplies speaker labels. TinyASR and Groq Whisper do not.
function engineSupportsDiarization() {
   return settings.sttEngine === "deepgram" && settings.diarize !== false;
}

function sttProviderLabel() {
   return ENGINE_LABELS[settings.sttEngine] || settings.sttEngine || "STT";
}

// Report STT status/errors to the engine window AND the side panel.
// There is no silent fallback to Chrome: if Deepgram fails, we show the
// actual cause so it can be tested.
function reportSttStatus(level, message, provider = sttProviderLabel()) {
   if (level === "error") {
      errorText = message;
      setStatus("err", "STT gagal — " + provider, message);
   } else {
      setSub(message);
   }
   logToBackground({ type: "bg:sttStatus", provider, level, message });
}

function setupAiSttHandlers() {
   const mod = window.AiSttModule;
   if (!mod) return;

   mod.onResult = (result) => window.onAiSttResult(result);

   mod.onStatus = (info) => {
      if (!running) return;
      lastEventAt = Date.now();
      reportSttStatus("info", info.message, info.provider);
   };

   mod.onError = (err) => {
      if (!running) return;
      reportSttStatus("error", `${err.stage}: ${err.message}`, err.provider);
   };
}

function setupTinyAsrHandlers() {
   const mod = window.TinyAsrModule;
   if (!mod) return;

   mod.onResult = (result) => window.onAiSttResult(result);

   mod.onStatus = (info) => {
      if (!running || stopping) return;
      lastEventAt = Date.now();
      reportSttStatus("info", info.message, info.provider);
   };

   mod.onError = (err) => {
      if (!running || stopping) return;
      reportSttStatus("error", `${err.stage}: ${err.message}`, err.provider);
   };
}

function startStt() {
   if (!running || stopping) return;
   const runToken = ++sttRunToken;

   reportSttStatus("info", "Mesin STT: " + sttProviderLabel() + " — menyiapkan…");

   if (!usingAiStt()) {
      startRecognition();
      return;
   }

   const engine = settings.sttEngine;
   const label = sttProviderLabel();

   if (engine === "tinyasr") {
      if (!window.TinyAsrModule) {
         reportSttStatus("error", "Modul TinyASR tidak termuat (listener/modules/tinyasr-stt.js).");
         return;
      }

      setupTinyAsrHandlers();
      setStatus("rec", "Menyiapkan " + label + "…", "Menyiapkan mesin STT lokal…");

      window.TinyAsrModule.start(stream, {
         language: settings.speechLang,
         modelFile: settings.tinyasrModel,
      })
         .then(() => {
            if (!running || stopping || runToken !== sttRunToken) return;
            errorText = "";
            lastEventAt = Date.now();
            setStatus("rec", ET("listening"), label + " • " + languagePairLabel());
            reportSttStatus("info", `${label} aktif — audio diproses di perangkat.`);
         })
         .catch((err) => {
            if (!running || stopping || runToken !== sttRunToken) return;
            reportSttStatus("error", err?.message || String(err));
         });
      return;
   }

   const key = String(aiKeys[engine] || "").trim();

   if (!key) {
      reportSttStatus(
         "error",
         `API key ${label} belum diisi. Buka popup → halaman AI → bagian Speech-to-Text (STT), tempel key, lalu klik "Save keys".`
      );
      return;
   }

   if (!window.AiSttModule) {
      reportSttStatus("error", "Modul AI STT tidak termuat (listener/modules/ai-stt.js).");
      return;
   }

   setupAiSttHandlers();
   setStatus("rec", "Menghubungkan " + label + "…", "Mengirim audio tab ke " + label);

   window.AiSttModule
      .start(stream, engine, key, {
         language: settings.speechLang,
         diarize: settings.diarize !== false,
      })
      .then(() => {
         if (!running || stopping || runToken !== sttRunToken) return;
         errorText = "";
         lastEventAt = Date.now();
         setStatus("rec", ET("listening"), label + " • " + languagePairLabel());
         reportSttStatus("info", `${label} tersambung dan menerima audio.`);
      })
      .catch((err) => {
         // Deliberately do NOT call startRecognition(): cloud STT must not
         // silently fall back to Chrome; show the actual cause.
         if (!running || stopping || runToken !== sttRunToken) return;
         reportSttStatus("error", err?.message || String(err));
      });
}

// Restart the currently active STT path (Chrome, cloud, or local TinyASR).
// Always stop cloud/local modules first so no old WebSocket/audio lingers when
// switching engines, then ignore callbacks from stale attempts.
async function restartStt() {
   if (!running || stopping) return;
   const token = ++sttRunToken;
   try {
      await window.AiSttModule?.stop?.();
   } catch {}
   try {
      await window.TinyAsrModule?.stop?.();
   } catch {}
   if (!running || stopping || token !== sttRunToken) return;
   startStt();
}

function languagePairLabel() {
   const src = ExtensionI18n.languageLabel(settings.speechLang);
   const dst = ExtensionI18n.languageLabel(settings.targetLang);
   const engine = ENGINE_LABELS[lastEngine] || "";
   return engine ? `${src} → ${dst} · ${engine}` : `${src} → ${dst}`;
}

function getStreamId(tabId) {
   return new Promise((resolve, reject) => {
      try {
         chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
            const err = chrome.runtime.lastError;
            if (err || !streamId) {
               reject(new Error(ET("tabCaptureDenied")));
               return;
            }
            resolve(streamId);
         });
      } catch (err) {
         reject(err);
      }
   });
}

async function start() {
   stopping = false;
   errorText = "";
   running = true;
   audioBlocked = false;
   startedAt = Date.now();

   await loadSettings();
   lastEngine = "";
   view.langPair.textContent = languagePairLabel();

   if (!Number.isFinite(targetTabId) || targetTabId <= 0) {
      throw new Error(ET("unknownTab"));
   }

   const streamId = await getStreamId(targetTabId);

   setStatus("rec", ET("preparingEngine"), ET("connectingAudio"));

   stream = await navigator.mediaDevices.getUserMedia({
      audio: {
         mandatory: {
            chromeMediaSource: "tab",
            chromeMediaSourceId: streamId,
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
         },
      },
      video: false,
   });

   track = stream.getAudioTracks()[0];
   if (!track) throw new Error(ET("audioUnavailable"));
   if (track.readyState !== "live") throw new Error(ET("audioInactive"));

   // Chrome mutes tab audio when captured; play it back through AudioContext.
   audioCtx = new AudioContext({ sampleRate: 48000 });
   gainNode = audioCtx.createGain();
   gainNode.gain.value = settings.playback === false ? 0 : 1;
   audioCtx.createMediaStreamSource(stream).connect(gainNode).connect(audioCtx.destination);
   try {
      await audioCtx.resume();
   } catch {}
   refreshAudioHint();

   track.addEventListener("ended", () => {
      if (stopping) return;
      showFatal(ET("tabStoppedTitle"), ET("tabStoppedText"));
      stop();
   });

   running = true;
   finals = [];
   interim = "";
   translation = "";
   secondaryTranslation = "";
   lastText = "";
   lastSegmentId = "";
   draftVersion += 1;
   finalQueue = [];
   sentenceBuffer = [];
   currentSpeaker = null;
   speakerActive = new Map();
   speakerSeen = false;
   diarizeNoticeShown = false;
   clearTimeout(sentenceTimer);
   sentenceTimer = null;
   pendingDraft = null;
   lastEventAt = Date.now();
   
   // Give a very short delay so the tab audio stream stabilizes
   // before sending it to Cloud AI
   setTimeout(() => {
      startStt();
   }, 200);

   startTimers();

   setStatus("rec", ET("listening"), ET("audioActive") + " • " + languagePairLabel());
   if (panelOnlyMode || settings.showOverlay === false) {
      sendToOverlay({ type: "st:hide" });
      try {
         chrome.windows.getCurrent((win) => {
            if (win?.id != null) chrome.windows.update(win.id, { state: "minimized" });
         });
      } catch {}
   } else {
      sendToOverlay({ type: "st:show" });
   }
}

function startTimers() {
   clearInterval(watchdogTimer);
   clearInterval(clockTimer);

   watchdogTimer = setInterval(() => {
      if (!running || stopping) return;

      // Audio track died (tab switched/closed) — stop with a clear message.
      if (!track || track.readyState !== "live") {
         showFatal(ET("tabStoppedTitle"), ET("tabStoppedText"));
         stop();
         return;
      }

      // The cloud path (Deepgram) has its own watchdog inside the module; do not
      // touch Chrome SpeechRecognition when an AI engine is selected.
      if (usingAiStt()) return;

      // Recognition stopped without restarting — force a start.
      if (!recognition) {
         startRecognition();
         return;
      }

      if (Date.now() - lastEventAt > 20000) {
         setSub(ET("noSpeech"));
         restartRecognition();
      }
   }, 4000);

   clockTimer = setInterval(() => {
      const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
      const ss = String(seconds % 60).padStart(2, "0");
      view.clock.textContent = `${mm}:${ss}`;

      refreshAudioHint();
   }, 1000);
}

/* ------------------------------------------------------------------ */
/* Speech recognition                                              */
/* ------------------------------------------------------------------ */

function startRecognition() {
   if (!running || stopping) return;

   if (!track || track.readyState !== "live") {
      showFatal(ET("tabStoppedTitle"), ET("tabStoppedText"));
      stop();
      return;
   }

   clearTimeout(restartTimer);
   restartTimer = null;

   const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
   if (!SpeechRecognitionCtor) {
      showFatal(ET("recognitionUnavailableTitle"), ET("recognitionUnavailableText"));
      stop();
      return;
   }

   detachRecognition();

   const rec = new SpeechRecognitionCtor();
   rec.lang = settings.speechLang || "ja-JP";
   rec.continuous = true;
   rec.interimResults = true;
   rec.maxAlternatives = 1;

   rec.onstart = () => {
      lastEventAt = Date.now();
      if (running) setStatus("rec", ExtensionI18n.t("listening"), ExtensionI18n.t("speaking") + " • " + languagePairLabel());
   };

   rec.onresult = (event) => {
      if (recognition !== rec) return;
      lastEventAt = Date.now();
      onRecognitionResult(event);
   };

   rec.onerror = (event) => {
      if (recognition !== rec) return;
      lastEventAt = Date.now();
      const code = event.error || "unknown";
      if (code === "no-speech" || code === "aborted") return;

      if (code === "not-allowed" || code === "service-not-allowed") {
         failPermission();
      } else if (code === "network") {
         setSub(ET("networkRecognition"));
         scheduleRestart(1500);
      } else if (code === "audio-capture") {
         setSub(ET("audioUnreadable"));
         scheduleRestart(1200);
      } else {
         setSub(ET("recognitionProblem") + " (" + code + ") — " + ET("retrying"));
      }
   };

   rec.onend = () => {
      if (recognition !== rec) return;
      recognition = null;
      releaseRecTrack();
      if (interim) {
         interim = "";
         draftVersion += 1;
         logToBackground({ type: "bg:logDraft", src: "" });
      }
      if (running && !stopping) scheduleRestart(250);
   };

   recognition = rec;
   try {
      // Chrome 135+: recognize audio from the track (not the microphone). Use a clone
      // so the original track stays alive when the recognition session ends.
      recTrack = track.clone();
      rec.start(recTrack);
   } catch (err) {
      releaseRecTrack();
      setSub(ET("startingRecognition") + ": " + (err?.message || err) + " — " + ET("retrying"));
      scheduleRestart(700);
   }

   lastEventAt = Date.now();
}

function releaseRecTrack() {
   if (!recTrack) return;
   try {
      recTrack.stop();
   } catch {}
   recTrack = null;
}

// Release the old instance without triggering leftover onend/onresult.
function detachRecognition() {
   const rec = recognition;
   recognition = null;
   releaseRecTrack();
   if (!rec) return;
   rec.onstart = null;
   rec.onresult = null;
   rec.onerror = null;
   rec.onend = null;
   try {
      rec.abort();
   } catch {}
}

async function failPermission() {
   running = false;
   stopping = true;
   clearInterval(watchdogTimer);
   clearInterval(clockTimer);
   clearTimeout(restartTimer);
   detachRecognition();
   showFatal(ET("micPermissionTitle"), ET("micPermissionText"), true);
}

function scheduleRestart(delay = 250) {
   clearTimeout(restartTimer);
   restartBackoff = Math.min(4000, Math.max(delay, restartBackoff * 1.35));
   restartTimer = setTimeout(() => {
      if (running && !stopping) startRecognition();
   }, restartBackoff);
}

function restartRecognition() {
   detachRecognition();
   startRecognition();
}

function onRecognitionResult(event) {
   let finalText = "";
   let interimText = "";

   for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      if (!result || !result[0]) continue;
      const piece = result[0].transcript || "";
      if (result.isFinal) finalText += piece;
      else interimText += piece;
   }

   if (finalText) {
      const chunk = clean(finalText);
      if (!chunk) return;

      // Chrome sometimes returns several sentences in one final result.
      // Split by punctuation so each sentence can be translated separately.
      const parts = sentenceParts(chunk);

      for (const part of parts.length ? parts : [chunk]) {
         finals.push(part);
         // Keep just enough context so lines do not grow without bound.
         while (finals.length > 4) finals.shift();
         while (finals.length > 1 && finals.join(" ").length > 260) finals.shift();
         interim = "";
         draftVersion += 1;
         translation = "";
         secondaryTranslation = "";
         sentenceBuffer.push(part);
         pendingDraft = null;
         const text = activeTranscript();
         lastText = text;
         view.src.textContent = text;
         view.dst.textContent = "…";
         view.dst.classList.add("pending");
         sendToOverlay({
            type: "st:result",
            transcript: text,
            translation: "",
            isFinal: true,
            pending: true,
            speaker: currentSpeaker,
         });

         const bufferedText = clean(sentenceBuffer.join(" "));
         const maxWords = Number(settings.maxWords) || 0;
         if (/[,.!?;:，。！？；：、]$/u.test(part) || (maxWords > 0 && wordCount(bufferedText) >= maxWords)) {
            flushSentenceBuffer();
         } else {
            scheduleSentenceFlush();
         }
      }
   } else {
      const draft = clean(interimText);
      if (!draft) {
         if (!interim) return;
         interim = "";
         draftVersion += 1;
         logToBackground({ type: "bg:logDraft", src: "" });
         scheduleSentenceFlush();
         return;
      }

      interim = draft;
      publishDraft(draft);
      // The speech recognizer sends interim text while the speaker is still talking.
      // Reschedule the pause from the latest activity so pauses are not cut too early.
      if (sentenceBuffer.length) scheduleSentenceFlush();
   }
}

function wordCount(text) {
   const lang = (settings.speechLang || "").split("-")[0];
   try {
      const segmenter = new Intl.Segmenter(lang, { granularity: "word" });
      return [...segmenter.segment(text)].filter((part) => part.isWordLike).length;
   } catch {
      return clean(text).split(/\s+/).filter(Boolean).length;
   }
}

function scheduleSentenceFlush() {
   clearTimeout(sentenceTimer);
   const presetDelay = effectiveSentencePause();
   const configured = Number(settings.sentencePauseMs);
   const delay = Number.isFinite(configured)
      ? Math.min(1800, Math.max(presetDelay, configured))
      : presetDelay;
   sentenceTimer = setTimeout(flushSentenceBuffer, delay);
}

function flushSentenceBuffer() {
   clearTimeout(sentenceTimer);
   sentenceTimer = null;
   const text = clean(sentenceBuffer.join(" "));
   sentenceBuffer = [];
   if (!text) return;
   const id = makeSegmentId();
   lastSegmentId = id;
   publishFinal(id, text);
}

/* ------------------------------------------------------------------ */
/* Display + translation                                           */
/* ------------------------------------------------------------------ */

function publishFinal(id, chunk) {
   const transcript = clean(chunk);
   if (!transcript) return;
   lastText = transcript;
   pendingDraft = null;

   displaySeq += 1;
   const seq = displaySeq;
   view.src.textContent = transcript;
   view.dst.textContent = "…";
   view.dst.classList.add("pending");
   sendToOverlay({
      type: "st:result",
      transcript,
      translation: "",
      isFinal: true,
      pending: true,
      speaker: currentSpeaker,
   });
   logToBackground({ type: "bg:logFinal", id, src: transcript, speaker: currentSpeaker });

   if (settings.showTranslation === false) {
      logToBackground({ type: "bg:logTranslation", id, src: transcript, dst: "", engine: "", speaker: currentSpeaker });
      return;
   }
   enqueueFinal({ id, src: transcript, text: transcript, transcript, speaker: currentSpeaker, displaySeq: seq });
}

function publishDraft(draft) {
   interim = draft;
   const transcript = activeTranscript();
   if (!transcript) return;
   lastText = transcript;

   displaySeq += 1;
   const seq = displaySeq;
   view.src.textContent = transcript;
   view.dst.textContent = "…";
   view.dst.classList.add("pending");
   sendToOverlay({
      type: "st:result",
      transcript,
      translation: "",
      isFinal: false,
      pending: true,
   });
   draftVersion += 1;
   logToBackground({ type: "bg:logDraft", src: draft });

   if (settings.showTranslation === false) return;
   enqueueDraft({ text: transcript, transcript, version: draftVersion, displaySeq: seq });
}

function enqueueFinal(job) {
   finalQueue.push(job);
   // Do not let the queue pile up when AI engines are slow.
   if (finalQueue.length > 6) finalQueue.splice(0, finalQueue.length - 6);
   if (!translating) runTranslation();
}

function enqueueDraft(job) {
   pendingDraft = job;
   if (!translating) runTranslation();
}

async function runTranslation() {
   translating = true;
   try {
      while (finalQueue.length || pendingDraft) {
         const job = finalQueue.length ? finalQueue.shift() : pendingDraft;
         if (job === pendingDraft) pendingDraft = null;
         const isFinal = Boolean(job.id);
         const speaker = job.speaker ?? null;

         const minGap = isFinal ? 90 : finalQueue.length ? 40 : 520;
         const wait = minGap - (Date.now() - lastTranslateAt);
         if (wait > 0) await sleep(wait);
         lastTranslateAt = Date.now();

         try {
            let resultEngine = "";
            const mixedBlocks = splitMixedText(job.text);
            let out = "";

            if (isFinal && settings.mixedLanguageEnabled && mixedBlocks.length > 1) {
               const translatedBlocks = [];
               for (const block of mixedBlocks) {
                  if (sameTargetLanguage(block.hint, settings.targetLang)) {
                     translatedBlocks.push(block.text);
                     continue;
                  }
                  const blockRes = await chrome.runtime.sendMessage({
                     type: "bg:translate",
                     text: block.text,
                     target: settings.targetLang,
                     source: block.hint || "auto",
                     sourceHint: block.hint || (settings.speechLang || "").split("-")[0],
                     context: recentContext(),
                     final: true,
                  });
                  if (blockRes?.ok) {
                     translatedBlocks.push(clean(blockRes.text));
                     if (blockRes.engine) resultEngine = blockRes.engine;
                  } else {
                     translatedBlocks.push(block.text);
                  }
               }
               out = translatedBlocks.join(" ").trim();
            } else {
               let mixedSource = "auto";
               if (settings.mixedLanguageEnabled && mixedBlocks.length === 1) {
                  mixedSource = mixedBlocks[0].hint || "auto";
               }

               const res = await chrome.runtime.sendMessage({
                  type: "bg:translate",
                  text: job.text,
                  target: settings.targetLang,
                  source: mixedSource,
                  sourceHint: mixedSource === "auto"
                     ? (settings.speechLang || "").split("-")[0]
                     : mixedSource,
                  context: isFinal ? recentContext() : "",
                  final: isFinal,
               });
               if (!res?.ok) throw new Error(res?.error || "gagal");
               out = clean(res.text || "");
               if (res.engine) resultEngine = res.engine;
            }

            let secondaryOut = "";
            if (isFinal && settings.secondaryEnabled && settings.secondaryLang && settings.secondaryLang !== settings.targetLang) {
               try {
                  const secondaryRes = await chrome.runtime.sendMessage({
                     type: "bg:translate",
                     text: job.text,
                     target: settings.secondaryLang,
                     source: "auto",
                     sourceHint: (settings.speechLang || "").split("-")[0],
                     final: true,
                  });
                  if (secondaryRes?.ok) secondaryOut = clean(secondaryRes.text || "");
               } catch {}
            }

            if (resultEngine && resultEngine !== "cache") {
               lastEngine = resultEngine;
               view.langPair.textContent = languagePairLabel();
            }

            if (isFinal) {
               if (out) recentTranslations.push(out);
               if (recentTranslations.length > 8) recentTranslations.shift();

               const isCurrent = job.displaySeq === displaySeq;
               if (isCurrent) {
                  translation = out;
                  view.dst.textContent = out || "…";
                  view.dst.classList.remove("pending");
                  sendToOverlay({
                     type: "st:result",
                     transcript: job.transcript,
                     translation: out,
                     secondaryTranslation: secondaryOut,
                     isFinal: true,
                     pending: false,
                  });
               }
               logToBackground({
                  type: "bg:logTranslation",
                  id: job.id,
                  src: job.src,
                  dst: out,
                  secondaryDst: secondaryOut,
                  engine: resultEngine,
                  speaker,
               });
            } else if (
               job.version === draftVersion &&
               job.displaySeq === displaySeq &&
               job.text === activeTranscript()
            ) {
               view.dst.textContent = out || "…";
               view.dst.classList.remove("pending");
               sendToOverlay({
                  type: "st:result",
                  transcript: job.transcript,
                  translation: out,
                  isFinal: false,
                  pending: false,
               });
               logToBackground({ type: "bg:logDraft", src: interim, dst: out });
            }
         } catch (err) {
            if (isFinal) {
               if (job.displaySeq === displaySeq) {
                  translation = "";
                  view.dst.textContent = "…";
                  view.dst.classList.remove("pending");
                  sendToOverlay({
                     type: "st:result",
                     transcript: job.transcript,
                     translation: "…",
                     isFinal: true,
                     pending: false,
                  });
               }
               logToBackground({
                  type: "bg:logTranslation",
                  id: job.id,
                  src: job.src,
                  dst: "",
                  engine: "",
                  speaker,
               });
               setSub(ET("translationFailed") + ": " + (err?.message || err));
            }
         }
      }
   } finally {
      translating = false;
   }
}

/* ------------------------------------------------------------------ */
/* Stop                                                                */
/* ------------------------------------------------------------------ */

async function stop() {
   if (stopping) return;
   stopping = true;
   running = false;
   audioBlocked = false;
   sttRunToken += 1;

   clearInterval(watchdogTimer);
   clearInterval(clockTimer);
   clearTimeout(restartTimer);

   // Stop cloud/local STT modules if running
   if (window.AiSttModule) {
      try {
         await window.AiSttModule.stop();
      } catch {}
   }
   if (window.TinyAsrModule) {
      try {
         await window.TinyAsrModule.stop();
      } catch {}
   }

   // Send the remaining sentence before all timers and recognizers are stopped.
   if (sentenceBuffer.length) flushSentenceBuffer();
   clearTimeout(sentenceTimer);
   sentenceTimer = null;

   detachRecognition();
   logToBackground({ type: "bg:logDraft", src: "" });

   try {
      stream?.getTracks().forEach((t) => t.stop());
   } catch {}
   stream = null;
   track = null;

   try {
      await audioCtx?.close();
   } catch {}
   audioCtx = null;
   gainNode = null;

   sendToOverlay({ type: "st:hide" });
   try {
      await chrome.runtime.sendMessage({ type: "bg:sessionEnded", windowId: myWindowId });
   } catch {}
}

/* ------------------------------------------------------------------ */
/* Window control                                                  */
/* ------------------------------------------------------------------ */

const btnStop = $("btnStop");
const btnMin = $("btnMin");
const btnRetry = $("btnRetry");

btnStop.addEventListener("click", async () => {
   btnStop.disabled = true;
   btnStop.textContent = uiLanguageStopText();
   await stop();
   window.close();
});

btnMin.addEventListener("click", () => {
   try {
      chrome.windows.getCurrent((win) => {
         if (win?.id != null) chrome.windows.update(win.id, { state: "minimized" });
      });
   } catch {}
});

btnRetry.addEventListener("click", () => location.reload());

$("btnGrant").addEventListener("click", async () => {
   const btn = $("btnGrant");
   btn.disabled = true;
   btn.textContent = ET("micRequesting");
   try {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      mic.getTracks().forEach((t) => t.stop());
      location.reload();
   } catch {
      btn.disabled = false;
      btn.textContent = ET("grant");
      view.fatalText.textContent = ET("micDenied");
   }
});

// Autoplay: make sure AudioContext is alive after the first interaction.
document.addEventListener(
   "pointerdown",
   () => {
      audioCtx
         ?.resume?.()
         .then(() => refreshAudioHint())
         .catch(() => {});
   },
   { passive: true }
);

window.addEventListener("beforeunload", () => {
   detachRecognition();
   try {
      stream?.getTracks().forEach((t) => t.stop());
   } catch {}
});

/* ------------------------------------------------------------------ */
/* Communication with popup/background                              */
/* ------------------------------------------------------------------ */

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
   if (msg?.type === "engine:status") {
      sendResponse({ ok: true, state: snapshot() });
      return false;
   }
   if (msg?.type === "engine:stop") {
      stop().then(() => sendResponse({ ok: true }));
      return true;
   }
   if (msg?.type === "engine:playback") {
      if (gainNode) gainNode.gain.value = msg.enabled ? 1 : 0;
      return false;
   }
   if (msg?.type === "engine:split") {
      splitNow();
      sendResponse({ ok: true });
      return false;
   }
   if (msg?.type === "engine:setFinalSentence") {
      finalSentence = Boolean(msg.enabled);
      sendResponse({ ok: true });
      return false;
   }
   return false;
});

// Settings changed while a session is running (e.g. language): restart recognition.
chrome.storage.onChanged.addListener((changes, area) => {
   if (area !== "sync") return;
   let langChanged = false;
   let sttChanged = false;
   let tinyModelChanged = false;
   for (const [key, change] of Object.entries(changes)) {
      if (key in settings) {
         if ((key === "speechLang" || key === "targetLang") && settings[key] !== change.newValue) {
            langChanged = true;
         }
         if (key === "sttEngine" && settings[key] !== change.newValue) {
            sttChanged = true;
         }
         if (key === "tinyasrModel" && settings[key] !== change.newValue) {
            tinyModelChanged = true;
         }
         settings[key] = change.newValue;
      }
   }
   if (settings.playback !== undefined && gainNode) {
      gainNode.gain.value = settings.playback === false ? 0 : 1;
   }
   if (sttChanged && running) {
      setSub("Mengganti mesin STT ke " + sttProviderLabel() + "…");
      void restartStt();
      return;
   }
   if (langChanged && running) {
      lastEngine = "";
      view.langPair.textContent = languagePairLabel();
      setSub(ET("languageChanged"));
      void restartStt();
      return;
   }
   // Memilih model tidak mengunduh apa pun. Bila TinyASR belum benar-benar
   // berjalan (mis. percobaan sebelumnya gagal karena model belum diunduh),
   // coba lagi dengan model yang baru dipilih. Bila sedang berjalan, ganti
   // model hanya jika model baru sudah tersimpan lengkap di cache; selain itu
   // sesi lama tetap berjalan sampai unduhan model baru selesai.
   if (tinyModelChanged && running && settings.sttEngine === "tinyasr") {
      const nextFile = settings.tinyasrModel;
      if (!window.TinyAsrModule?.running) {
         setSub("Model TinyASR dipilih — mencoba memuat ulang…");
         void restartStt();
      } else if (nextFile && globalThis.TinyAsrCatalog) {
         const C = globalThis.TinyAsrCatalog;
         void Promise.all([
            C.cacheHas(C.modelUrl(nextFile)),
            C.cacheHas(C.cacheKeyFor(C.RUNTIME.relaxed)),
            C.cacheHas(C.cacheKeyFor(C.RUNTIME.plain)),
            C.cacheHas(C.cacheKeyFor(C.RUNTIME.vad)),
         ])
            .then(([hasModel, hasRelaxed, hasPlain, hasVad]) => {
               if (!hasModel || !(hasRelaxed || hasPlain) || !hasVad) return;
               if (!running || stopping) return;
               if (settings.sttEngine !== "tinyasr" || settings.tinyasrModel !== nextFile) return;
               if (!window.TinyAsrModule?.running) return;
               setSub("Model TinyASR diganti — memuat ulang…");
               void restartStt();
            })
            .catch(() => {});
      }
   }
});

// Unduhan model TinyASR hanya dimulai dari tombol di popup. Setelah selesai,
// sesi TinyASR yang sudah berjalan langsung dimuat ulang dengan model tersebut.
chrome.storage.onChanged.addListener((changes, area) => {
   if (area !== "local" || !changes.tinyasrDownload) return;
   const state = changes.tinyasrDownload.newValue;
   if (!state || state.status !== "done") return;
   if (!running || stopping || settings.sttEngine !== "tinyasr") return;
   if (state.file !== settings.tinyasrModel) return;
   setSub("Model TinyASR siap — memuat ulang…");
   void restartStt();
});

// STT keys saved/removed from the popup are reused immediately while a session is active.
chrome.storage.onChanged.addListener((changes, area) => {
   if (area !== "local" || !changes.aiKeys) return;
   const before = changes.aiKeys.oldValue || {};
   const next = changes.aiKeys.newValue;
   aiKeys = next && typeof next === "object" ? next : {};
   if (!running || !usingAiStt()) return;
   const engine = settings.sttEngine;
   if (String(before[engine] || "") === String(aiKeys[engine] || "")) return;
   setSub("Memuat ulang pengaturan STT…");
   void restartStt();
});

// Interface language (UI Language) changes — apply immediately without restarting.
chrome.storage.onChanged.addListener((changes, area) => {
   if (area !== "local" || !changes.uiLanguage) return;
   ExtensionI18n.setLang(changes.uiLanguage.newValue);
   ExtensionI18n.applyToElements();
   if (running) setStatus(statusKind, view.title.textContent, statusSub);
});

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

(async () => {
   view.dst.textContent = "—";
   view.src.textContent = "—";
   try {
      await start();
   } catch (err) {
      running = false;
      showFatal(ET("cannotStartTitle"), err?.message || ET("cannotStartText"));
   }
})();

function detectScript(text) {
   const value = String(text || "");
   if (/\p{Script=Hiragana}|\p{Script=Katakana}/u.test(value)) return "ja";
   if (/\p{Script=Hangul}/u.test(value)) return "ko";
   if (/\p{Script=Han}/u.test(value)) return "zh";
   if (/\p{Script=Latin}/u.test(value)) return "latin";
   return "other";
}

function splitMixedText(text) {
   if (!settings.mixedLanguageEnabled) return [{ text: clean(text), hint: "" }];
   const value = clean(text);
   if (!value) return [];

   const blocks = value
      .replace(/([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ0-9'’-]*(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ0-9'’-]*)*)/g,
               "\u0000latin:$1\u0000")
      .split("\u0000")
      .filter(Boolean);

   return blocks.map((block) => {
      if (block.startsWith("latin:")) {
         return { text: block.slice(6).trim(), hint: "en" };
      }
      const script = detectScript(block);
      return { text: block.trim(), hint: script === "latin" ? "en" : script };
   }).filter((block) => block.text);
}

function sameTargetLanguage(hint, target) {
   if (!hint || !target) return false;
   if (hint === "latin") return target === "en";
   if (hint === "en") return target === "en";
   if (hint === "ja") return target === "ja";
   if (hint === "ko") return target === "ko";
   if (hint === "zh") return target === "zh-CN" || target === "zh-TW";
   return false;
}

function effectiveSentencePause() {
   const preset = settings.segmentPreset || "auto";
   const lang = (settings.speechLang || "").toLowerCase();
   const isCjk = lang.startsWith("ja") || lang.startsWith("ko") || lang.startsWith("zh");

   if (preset === "fast") return 300;
   if (preset === "normal") return isCjk ? 650 : 500;
   if (preset === "cjk") return isCjk ? 1050 : 700;

   if (lang.startsWith("ja")) return 700;
   if (lang.startsWith("ko")) return 800;
   if (lang.startsWith("zh")) return 900;
   return 600;
}

function sentenceParts(text) {
   const value = clean(text);
   if (!value) return [];

   const lang = (settings.speechLang || "").toLowerCase();
   if (lang.startsWith("ja")) {
      return value
         .split(/(?<=[。！？.!?\n])/u)
         .map(clean)
         .filter(Boolean);
   }
   if (lang.startsWith("zh")) {
      return value
         .split(/(?<=[。！？.!?；；，、])/u)
         .map(clean)
         .filter(Boolean);
   }
   if (lang.startsWith("ko")) {
      return value
         .split(/(?<=[.!?。！？])/u)
         .map(clean)
         .filter(Boolean);
   }

   return value
      .split(/(?<=[,.!?;:\n])/u)
      .map(clean)
      .filter(Boolean);
}

function recentContext() {
   return recentTranslations.slice(-4).join(" ").slice(-600);
}

// Manual split: turn the text currently displayed into one final segment,
// then translate it through the same queue as automatic sentences.
// "Final sentence" mode keeps the active block and does not restart STT.
function splitNow() {
   if (!running || stopping) return;
   const text = activeTranscript();
   if (!text) return;

   clearTimeout(sentenceTimer);
   sentenceTimer = null;
   pendingDraft = null;
   draftVersion += 1;
   interim = "";
   translation = "";
   secondaryTranslation = "";
   const id = makeSegmentId();
   lastSegmentId = id;

   if (finalSentence) {
      // The text already displayed becomes the start of the same continued sentence.
      finals = [text];
      sentenceBuffer = [text];
      publishFinal(id, text);
      return;
   }

   finals = [];
   sentenceBuffer = [];
   publishFinal(id, text);
   void restartStt();
}

$("btnSplit").addEventListener("click", () => splitNow());

async function initEngineI18n() {
   await ExtensionI18n.load();
   ExtensionI18n.applyToElements();
}

initEngineI18n();

function uiLanguageStopText() {
   return ExtensionI18n.t("stop");
}

function ET(key) {
   return ExtensionI18n.t(key);
}
