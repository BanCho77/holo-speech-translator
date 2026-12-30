// HOLO Speech Translator — "engine" page.
// Menangkap audio tab (chrome.tabCapture), lalu menjalankan pengenalan suara
// Chrome dengan MediaStreamTrack (SpeechRecognition.start(track), Chrome 135+).
// Hasil transkrip + terjemahan dikirim ke overlay di tab video.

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

// ID jendela ini, dipakai supaya sinyal "berhenti" dari jendela lama tidak
// menghapus sesi baru saat restart.
let myWindowId = null;
chrome.windows
   .getCurrent()
   .then((win) => {
      myWindowId = win?.id ?? null;
   })
   .catch(() => {});

// Bahasa ditampilkan lewat ExtensionI18n.languageLabel() dari i18n/common.js.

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
   sttEngine: "chrome", // Tambahkan ini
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
// Default: HARD SPLIT (blok baru). "Final sentence" = opsi melanjutkan ke
// kalimat yang sama, off by default.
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

// Teks segmen yang sedang tampil = kalimat yang belum di-flush + interim.
// Terjemahan selalu dibuat dari teks yang sama agar subtitle tidak selisih.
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

// Peringatkan sekali saja bila Chrome menahan pemutaran audio tab.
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

// Kirim baris ke background untuk riwayat panel samping.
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
   // Tampilkan juga di panel samping supaya kesalahan tidak "hilang" saat
   // jendela Engine diminimalkan.
   logToBackground({ type: "bg:sttStatus", provider: "Engine", level: "error", message: text });
}

/* ------------------------------------------------------------------ */
/* Mulai                                                               */
/* ------------------------------------------------------------------ */

let aiKeys = {};

async function loadSettings() {
   try {
      const res = await chrome.runtime.sendMessage({ type: "bg:getSettings" });
      if (res?.ok && res.settings) settings = { ...DEFAULTS, ...res.settings };
   } catch {
      /* pakai default */
   }
   try {
      const local = await chrome.storage.local.get({ finalSentence: false, aiKeys: {} });
      finalSentence = local.finalSentence === true;
      aiKeys = local.aiKeys || {};
      
      // Tambahan: ambil sttEngine langsung dari storage jika pesan background gagal/lambat
      const sync = await chrome.storage.sync.get({ sttEngine: "chrome" });
      settings.sttEngine = sync.sttEngine;
   } catch {}
}

window.onAiSttResult = ({ transcript, isFinal, words }) => {
   lastEventAt = Date.now();
   const chunk = clean(transcript);
   if (!chunk) return;

   // Ambil speaker terakhir dari `words` (Deepgram mengirim `speaker: 0/1/2…`).
   const lastSpeaker = lastWordSpeaker(words);
   if (lastSpeaker != null) {
      currentSpeaker = lastSpeaker;
      speakerActive.set(currentSpeaker, true);
      speakerSeen = true;
   } else if (usingAiStt() && settings.diarize && !speakerSeen && !diarizeNoticeShown) {
      // Pembicara belum terdeteksi (Deepgram membutuhkan ~2-3 detik audio awal
      // untuk membedakan karakter pembicara). Laporkan ke sub-status.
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

// Ambil `speaker` (0-based) dari kata terakhir yang valid. Deepgram kadang
// mengirim `speaker` sebagai angka, kadang sebagai string ("0"), jadi keduanya
// ditangani.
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

// Mengikuti pembicara terakhir (digunakan oleh flushSentenceBuffer & publishFinal).
let currentSpeaker = null;
let speakerActive = new Map();
let speakerSeen = false;
let diarizeNoticeShown = false;

// True bila pengguna memilih mesin STT cloud (mis. Deepgram), bukan Chrome.
function usingAiStt() {
   return Boolean(settings.sttEngine && settings.sttEngine !== "chrome");
}

function sttProviderLabel() {
   return ENGINE_LABELS[settings.sttEngine] || settings.sttEngine || "STT";
}

// Laporkan status/kesalahan STT ke jendela engine DAN panel samping.
// Tidak ada fallback diam-diam ke Chrome: kalau Deepgram gagal, kita tampilkan
// penyebab sebenarnya supaya bisa diuji.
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
         // Sengaja TIDAK memanggil startRecognition(): cloud STT tidak boleh
         // diam-diam jatuh ke Chrome; tampilkan penyebab sebenarnya.
         if (!running || stopping || runToken !== sttRunToken) return;
         reportSttStatus("error", err?.message || String(err));
      });
}

// Mulai ulang jalur STT yang sedang aktif (Chrome atau cloud). Selalu hentikan
// modul cloud lebih dulu agar tidak ada WebSocket/audio lama yang tertinggal
// saat berganti mesin, lalu abaikan callback dari percobaan yang sudah basi.
async function restartStt() {
   if (!running || stopping) return;
   const token = ++sttRunToken;
   try {
      await window.AiSttModule?.stop?.();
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

   // Chrome mematikan suara tab saat ditangkap; mainkan kembali lewat AudioContext.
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
   
   // Beri jeda sangat singkat agar stream audio tab stabil 
   // sebelum dikirim ke AI Cloud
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

      // Track audio mati (tab pindah/tutup) — hentikan dengan pesan jelas.
      if (!track || track.readyState !== "live") {
         showFatal(ET("tabStoppedTitle"), ET("tabStoppedText"));
         stop();
         return;
      }

      // Jalur cloud (Deepgram) punya watchdog sendiri di dalam modul; jangan
      // menyentuh SpeechRecognition Chrome saat mesin AI dipilih.
      if (usingAiStt()) return;

      // Pengenalan berhenti tanpa sempat memulai ulang — paksa mulai.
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
/* Pengenalan suara                                                    */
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
      // Chrome 135+: kenali audio dari track (bukan mikrofon). Pakai clone
      // supaya bila sesi pengenalan berakhir, track asli tetap hidup.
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

// Lepaskan instance lama tanpa memicu onend/onresult yang tertinggal.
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

      // Chrome kadang mengembalikan beberapa kalimat sekaligus dalam satu hasil final.
      // Pecah berdasarkan tanda baca agar setiap kalimat dapat diterjemahkan terpisah.
      const parts = sentenceParts(chunk);

      for (const part of parts.length ? parts : [chunk]) {
         finals.push(part);
         // Simpan konteks secukupnya supaya baris tidak tumbuh tanpa batas.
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
      // Pihak pengenal suara mengirim teks sementara saat pembicara masih berbicara.
      // Jadwalkan ulang jeda dari aktivitas terakhir agar pause tidak dipotong terlalu cepat.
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
/* Tampilan + terjemahan                                               */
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
   // Jangan biarkan antrean menumpuk saat mesin AI lambat.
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
/* Berhenti                                                            */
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

   // Hentikan modul AI STT jika berjalan
   if (window.AiSttModule) {
      await window.AiSttModule.stop();
   }

   // Kirim sisa kalimat sebelum semua timer dan pengenal dihentikan.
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
/* Kontrol jendela                                                     */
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

// Autoplay: pastikan AudioContext hidup setelah interaksi pertama.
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
/* Komunikasi dengan popup/background                                  */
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

// Pengaturan berubah saat sesi berjalan (mis. bahasa): mulai ulang pengenalan.
chrome.storage.onChanged.addListener((changes, area) => {
   if (area !== "sync") return;
   let langChanged = false;
   let sttChanged = false;
   for (const [key, change] of Object.entries(changes)) {
      if (key in settings) {
         if ((key === "speechLang" || key === "targetLang") && settings[key] !== change.newValue) {
            langChanged = true;
         }
         if (key === "sttEngine" && settings[key] !== change.newValue) {
            sttChanged = true;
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
   }
});

// Kunci STT yang disimpan/dihapus dari popup langsung dipakai ulang saat sesi aktif.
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

// Perubahan bahasa antarmuka pengguna (UI Language) — langsung terapkan tanpa memulai ulang.
chrome.storage.onChanged.addListener((changes, area) => {
   if (area !== "local" || !changes.uiLanguage) return;
   ExtensionI18n.lang = changes.uiLanguage.newValue === "id" ? "id" : "en";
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

// Pisah manual: kunci teks yang sedang tampil menjadi satu segmen final,
// lalu terjemahkan lewat antrean yang sama dengan kalimat otomatis.
// Mode "Final sentence" mempertahankan blok aktif dan tidak memulai ulang STT.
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
      // Teks yang sudah tampil menjadi awal lanjutan kalimat yang sama.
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
