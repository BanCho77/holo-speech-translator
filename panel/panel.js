// Panel samping HOLO Speech Translator — riwayat subtitle dua bahasa.
// Mesin pendengaran berjalan di window engine terpisah; panel menampilkan riwayat.

const $ = (id) => document.getElementById(id);

const listEl = $("list");
const emptyEl = $("empty");
const statusTextEl = $("statusText");
const statusDotEl = $("statusDot");
const playToggleEl = $("btnPlayToggle");
const sttBannerEl = $("sttBanner");
const sttBannerTitleEl = $("sttBannerTitle");
const sttBannerTextEl = $("sttBannerText");

let state = { entries: [], draft: null, active: false, stt: null };
let port = null;
let retryTimer = null;
let lastKey = "";
let starting = false;

// Terapkan tema gelap/terang yang disinkronkan dengan popup.
function applyTheme(theme) {
   document.documentElement.dataset.theme = theme === "light" ? "light" : "dark";
}

function connect() {
   clearTimeout(retryTimer);
   try {
      port = chrome.runtime.connect({ name: "panel" });
   } catch {
      port = null;
      retryTimer = setTimeout(connect, 900);
      return;
   }

   port.onMessage.addListener((msg) => {
      if (msg?.type === "panel:state") applyState(msg);
      if (msg?.type === "panel:close") {
         try {
            window.close();
         } catch {}
      }
   });

   port.onDisconnect.addListener(() => {
      // Service worker bisa tidur — sambung ulang dan ambil riwayat terakhir.
      port = null;
      retryTimer = setTimeout(connect, 700);
      void pullState();
   });

   try {
      port.postMessage({ type: "hello" });
   } catch {}
}

async function pullState() {
   try {
      const res = await chrome.runtime.sendMessage({ type: "bg:logState" });
      if (res?.ok) {
         applyState({
            entries: res.entries,
            draft: res.draft,
            active: res.active,
            stt: res.stt,
         });
      }
   } catch {}
}

function applyState(next) {
   if (!next) return;
   state = {
      entries: Array.isArray(next.entries) ? next.entries : [],
      draft: next.draft || null,
      active: Boolean(next.active),
      stt: next.stt || null,
   };
   render();
}

function renderSttBanner() {
   if (!sttBannerEl) return;
   const stt = state.stt;
   if (!stt || !stt.message) {
      sttBannerEl.hidden = true;
      return;
   }
   sttBannerEl.hidden = false;
   sttBannerEl.className = "stt-banner " + (stt.level || "info");
   sttBannerTitleEl.textContent = stt.provider || "STT";
   sttBannerTextEl.textContent = stt.message;
}

function render() {
   const nearTop = listEl.scrollTop < 70;
   const newest = state.entries[state.entries.length - 1];
   const fingerprint =
      state.entries.length +
      "|" +
      (newest?.id || "") +
      "|" +
      (newest?.dst || "") +
      "|" +
      (newest?.speaker ?? "") +
      "|" +
      (state.draft ? state.draft.src + "\u0000" + (state.draft.dst || "") : "") +
      "|" +
      (state.stt ? state.stt.level + "\u0000" + state.stt.message : "");

   renderSttBanner();

   // Hindari menulis ulang DOM untuk pembaruan yang sama.
   if (fingerprint !== lastKey) {
      lastKey = fingerprint;
      const fragment = document.createDocumentFragment();

      // Teks yang sedang dikenali selalu paling atas.
      if (state.draft) fragment.appendChild(entryNode(state.draft, true));

      // Riwayat urut terbalik: kalimat terbaru muncul lebih dulu.
      for (let i = state.entries.length - 1; i >= 0; i -= 1) {
         fragment.appendChild(entryNode(state.entries[i], false));
      }

      listEl.textContent = "";
      listEl.appendChild(emptyEl);
      listEl.appendChild(fragment);
      emptyEl.hidden = state.entries.length > 0 || Boolean(state.draft);

      // Jika pengguna sedang melihat bagian atas, tampilkan baris baru secara otomatis.
      if (nearTop) listEl.scrollTop = 0;
   }

   statusDotEl.className = "dot " + (state.active ? "rec" : state.entries.length ? "err" : "idle");
   statusTextEl.textContent = state.active
      ? ExtensionI18n.t("listening")
      : state.entries.length
        ? ExtensionI18n.t("sessionEnded")
        : ExtensionI18n.t("waitingSession");

   if (playToggleEl) {
      playToggleEl.classList.toggle("active", state.active);
      playToggleEl.textContent = ExtensionI18n.t(state.active ? "stop" : "start");
      playToggleEl.setAttribute("aria-pressed", state.active ? "true" : "false");
      playToggleEl.disabled = starting;
   }
}

function entryNode(item, draft) {
   const el = document.createElement("article");
   el.className = "entry" + (draft ? " draft" : "");

   if (item.speaker != null) {
      const spk = document.createElement("strong");
      const spkId = Number(item.speaker) || 0;
      spk.className = "speaker-label speaker-" + (spkId % 6);
      spk.textContent = "Speaker " + (spkId + 1);
      el.className += " has-speaker speaker-border-" + (spkId % 6);
      el.appendChild(spk);
   }

   const dst = document.createElement("p");
   dst.className = "dst";
   dst.textContent = item.dst || "";
   dst.hidden = !item.dst;
   if (item.dst) el.appendChild(dst);

   const src = document.createElement("p");
   src.className = "src";
   src.textContent = item.src || "";
   if (item.src) el.appendChild(src);

   const secondary = document.createElement("p");
   secondary.className = "secondary";
   secondary.textContent = item.secondaryDst || "";
   secondary.hidden = !item.secondaryDst;
   if (item.secondaryDst) el.appendChild(secondary);

   return el;
}

/* ------------------------------------------------------------------ */
/* Aksi                                                               */
/* ------------------------------------------------------------------ */

$("btnClear").addEventListener("click", async () => {
   state = { entries: [], draft: null, active: state.active, stt: state.stt };
   lastKey = "";
   render();
   if (port) {
      try {
         port.postMessage({ type: "clear" });
         return;
      } catch {}
   }
   try {
      await chrome.runtime.sendMessage({ type: "bg:logClear" });
   } catch {}
});

$("btnCopy").addEventListener("click", async () => {
   const text = state.entries
      .map((entry) => {
         const original = (entry.src || "").trim();
         const translated = (entry.dst || "").trim();
         const secondary = (entry.secondaryDst || "").trim();
         const lines = [translated, secondary, original].filter(Boolean);
         return lines.join("\n");
      })
      .filter(Boolean)
      .join("\n\n");

   if (!text) return;
   try {
      await navigator.clipboard.writeText(text);
      const btn = $("btnCopy");
      const label = btn.textContent;
      btn.textContent = ExtensionI18n.t("copied");
      setTimeout(() => {
         btn.textContent = label;
      }, 1200);
   } catch {}
});

$("btnSplit").addEventListener("click", async () => {
   try {
      await chrome.runtime.sendMessage({ type: "engine:split" });
   } catch {}
});

// "Final sentence": saat ON, Split melanjutkan ke kalimat yang sama (tidak
// meng-hard-reset). Off secara default = hard split (blok baru).
const finalSentenceEl = $("checkFinalSentence");
if (finalSentenceEl) {
   chrome.storage.local.get({ finalSentence: false }, (stored) => {
      finalSentenceEl.checked = Boolean(stored.finalSentence);
   });
   finalSentenceEl.addEventListener("change", () => {
      const enabled = finalSentenceEl.checked;
      chrome.storage.local.set({ finalSentence: enabled });
      try {
         chrome.runtime.sendMessage({ type: "engine:setFinalSentence", enabled }).catch(() => {});
      } catch {}
   });
}

// Tombol mulai/berhenti di header panel samping.
if (playToggleEl) {
   playToggleEl.addEventListener("click", async () => {
      if (starting) return;
      if (state.active) {
         try {
            await chrome.runtime.sendMessage({ type: "bg:stop" });
         } catch {}
         state.active = false;
         render();
         return;
      }
      starting = true;
      playToggleEl.disabled = true;
      try {
         // Mulai mendengarkan di tab video aktif (mode panel-samping saja).
         const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
         const tab = tabs && tabs[0];
         if (!tab || !/^https?:/i.test(tab.url || "")) {
            // Cari tab dengan audio; fallback ke tab aktif.
            const all = await chrome.tabs.query({});
            const videoTab = all.find((t) => /^https?:/i.test(t.url || ""));
            if (!videoTab) {
               render();
               return;
            }
            await chrome.runtime.sendMessage({ type: "bg:start", tabId: videoTab.id, panelOnly: true });
         } else {
            await chrome.runtime.sendMessage({ type: "bg:start", tabId: tab.id, panelOnly: true });
         }
         await new Promise((resolve) => setTimeout(resolve, 400));
      } catch {}
      starting = false;
      void pullState();
   });
}

/* ------------------------------------------------------------------ */
/* Boot                                                               */
/* ------------------------------------------------------------------ */

connect();
void pullState();
chrome.storage.local.get({ popupTheme: "dark" }, (stored) => {
   applyTheme(stored.popupTheme);
});

// Fallback bila port sempat terputus saat service worker bangun.
document.addEventListener("visibilitychange", () => {
   if (!document.hidden) void pullState();
});

// Jaga koneksi saat panel lama tidak aktif (SW dapat tidur).
setInterval(() => {
   if (!port) connect();
   else {
      try {
         port.postMessage({ type: "hello" });
      } catch {}
   }
}, 20000);

/* ------------------------------------------------------------------ */
/* i18n                                                               */
/* ------------------------------------------------------------------ */

async function initPanelI18n() {
   await ExtensionI18n.load();
   ExtensionI18n.applyToElements();
   render();
}

initPanelI18n();

chrome.storage.onChanged.addListener((changes, area) => {
   if (area === "local" && changes.popupTheme) {
      applyTheme(changes.popupTheme.newValue);
   }
   if (area === "local" && changes.uiLanguage) {
      ExtensionI18n.setLang(changes.uiLanguage.newValue);
      ExtensionI18n.applyToElements();
      render();
   }
});