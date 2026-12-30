// HOLO Speech Translator — content script.
// Shows the subtitle overlay on top of video/streams and receives transcript +
// translation results from the "listener" page (the speech recognition engine).

(() => {
   if (window.__stLiveContentLoaded) return;
   window.__stLiveContentLoaded = true;

   const HOST_ID = "st-live-overlay-host";

   const DEFAULTS = {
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
      segmentPreset: "auto",
      showOverlay: true,
   };

   let settings = { ...DEFAULTS };
   let visible = false;
   let host = null;
   let root = null;
   let els = null;
   let transcript = "";
   let translation = "";
   let secondaryTranslation = "";
   let pending = false;
   let lastSpoken = "";
   let pos = { x: null, y: null };
   let overlayEnabled = true;

   let contentLanguage = "en";

   function CT(key) {
      return ExtensionI18n.t(key);
   }

   /* --------------------------------------------------------------- */
   /* Overlay                                                         */
   /* --------------------------------------------------------------- */

   const STYLE = `
      :host { all: initial; }
      * { box-sizing: border-box; }
      .wrap {
         position: fixed;
         left: 50%;
         transform: translateX(-50%);
         bottom: 7vh;
         width: min(94vw, 1180px);
         pointer-events: none;
         z-index: 2147483647;
         font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
         opacity: 0;
         transition: opacity .25s ease;
      }
      .wrap.on { opacity: 1; }
      .wrap.dragged {
         left: var(--x);
         top: var(--y);
         bottom: auto;
         transform: none;
      }
      .bar {
         display: flex;
         flex-direction: column;
         align-items: center;
         gap: 2px;
         padding: 10px 18px 12px;
         border-radius: 12px;
         background: rgba(0, 0, 0, var(--bg, .55));
         text-align: center;
      }
      .wrap.nobg .bar { background: transparent; }
      .line {
         width: 100%;
         white-space: pre-wrap;
         overflow-wrap: anywhere;
         text-align: center;
         color: #fff;
      }
      .src {
         font-size: calc(var(--fs, 30px) * .68);
         line-height: 1.3;
         color: #c7d2fe;
         opacity: .92;
      }
      .dst {
         font-size: var(--fs, 30px);
         line-height: 1.25;
         font-weight: 650;
         text-shadow: 0 1px 3px rgba(0,0,0,.7);
         transition: opacity .15s ease;
      }
      .dst.pending { opacity: .55; }
      .dst.secondary {
         color: #fde68a;
         font-size: calc(var(--fs, 30px) * .82);
         line-height: 1.25;
         font-weight: 600;
         text-shadow: 0 1px 3px rgba(0,0,0,.75);
      }
      .hidden { display: none; }
      .outline .src,
      .outline .dst {
         text-shadow:
            -1px -1px 0 #000, 1px -1px 0 #000,
            -1px 1px 0 #000, 1px 1px 0 #000,
            0 0 3px rgba(0,0,0,.95), 0 2px 8px rgba(0,0,0,.85);
      }
      .ui {
         position: absolute;
         right: 2px;
         top: -28px;
         display: flex;
         gap: 4px;
         opacity: .22;
         transition: opacity .15s ease;
         pointer-events: auto;
      }
      .ui:hover, .ui:focus-within { opacity: 1; }
      .ui button {
         border: 1px solid rgba(255,255,255,.18);
         background: rgba(15,15,18,.82);
         color: #e5e7eb;
         font: 600 12px/1 inherit;
         padding: 5px 8px;
         border-radius: 7px;
         cursor: pointer;
         min-width: 26px;
      }
      .ui button:hover { background: rgba(45,45,55,.95); }
      .ui button.stop { color: #fda4af; }
      .ui button.grip { cursor: move; letter-spacing: -2px; }
      .pill {
         position: absolute;
         left: 50%;
         top: -32px;
         transform: translateX(-50%);
         background: rgba(15,15,18,.9);
         border: 1px solid rgba(255,255,255,.14);
         color: #d4d4d8;
         font: 500 11px/1.2 inherit;
         padding: 6px 10px;
         border-radius: 999px;
         white-space: nowrap;
         pointer-events: none;
         opacity: 0;
         transition: opacity .2s ease;
      }
      .pill.on { opacity: 1; }
   `;

   function buildOverlay() {
      if (host && host.isConnected) return;

      host = document.getElementById(HOST_ID) || document.createElement("div");
      host.id = HOST_ID;
      host.style.cssText =
         "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;";

      root = host.shadowRoot || host.attachShadow({ mode: "open" });
      root.innerHTML = `
         <style>${STYLE}</style>
         <div class="wrap" id="wrap">
            <div class="pill" id="pill">${CT("listeningOverlay")}</div>
            <div class="ui">
               <button type="button" data-act="fontDown" title="${CT("decreaseText")}">A−</button>
               <button type="button" data-act="fontUp" title="${CT("increaseText")}">A+</button>
               <button type="button" data-act="stop" class="stop" title="${CT("stop")}">■</button>
               <button type="button" data-act="reset" class="grip" title="${CT("dragReset")}">⠿</button>
            </div>
            <div class="bar">
               <div class="line src" id="src"></div>
               <div class="line dst" id="dst">${CT("listening")}</div>
               <div class="line dst secondary hidden" id="dstSecondary"></div>
            </div>
         </div>
      `;

      els = {
         wrap: root.getElementById("wrap"),
         src: root.getElementById("src"),
         dst: root.getElementById("dst"),
         dstSecondary: root.getElementById("dstSecondary"),
         pill: root.getElementById("pill"),
      };

      root.querySelector(".ui").addEventListener("click", (event) => {
         const btn = event.target.closest("button");
         if (!btn) return;
         const act = btn.dataset.act;
         if (act === "stop") {
            chrome.runtime.sendMessage({ type: "bg:stop" }).catch(() => {});
            return;
         }
         if (act === "reset") {
            resetPosition();
            return;
         }
         const next =
            act === "fontUp"
               ? Math.min(64, (settings.fontSize || 30) + 2)
               : Math.max(14, (settings.fontSize || 30) - 2);
         chrome.storage.sync.set({ fontSize: next }).catch(() => {});
      });

      setupDrag(root.querySelector(".grip"));

      attachHost();
   }

   function attachHost() {
      if (!host) return;
      const fs = document.fullscreenElement;
      // A fullscreen <video> cannot contain child elements, so use the root.
      const parent =
         fs && fs !== host && fs instanceof HTMLElement && !(fs instanceof HTMLVideoElement)
            ? fs
            : document.documentElement;

      if (host.parentNode === parent) return;
      try {
         parent.appendChild(host);
      } catch {
         try {
            document.documentElement.appendChild(host);
         } catch {}
      }
   }

   function togglePill(text) {
      if (!els) return;
      els.pill.textContent = text;
      els.pill.classList.add("on");
      clearTimeout(togglePill.timer);
      togglePill.timer = setTimeout(() => els.pill.classList.remove("on"), 1800);
   }

   let dragState = null;

   function setupDrag(handle) {
      handle.addEventListener("pointerdown", (event) => {
         const rect = els.wrap.getBoundingClientRect();
         dragState = {
            startX: event.clientX,
            startY: event.clientY,
            left: rect.left,
            top: rect.top,
         };
         handle.setPointerCapture(event.pointerId);
         event.preventDefault();
      });

      handle.addEventListener("pointermove", (event) => {
         if (!dragState) return;
         const x = dragState.left + (event.clientX - dragState.startX);
         const y = dragState.top + (event.clientY - dragState.startY);
         applyPos(x, y);
      });

      const finish = async (event) => {
         if (!dragState) return;
         const x = dragState.left + (event.clientX - dragState.startX);
         const y = dragState.top + (event.clientY - dragState.startY);
         dragState = null;
         const rect = els.wrap.getBoundingClientRect();
         pos = {
            x: clamp(x, 0, Math.max(0, window.innerWidth - rect.width)),
            y: clamp(y, 0, Math.max(0, window.innerHeight - rect.height)),
         };
         applyPos(pos.x, pos.y);
         try {
            await chrome.storage.local.set({ stPos: pos });
         } catch {}
      };

      handle.addEventListener("pointerup", finish);
      handle.addEventListener("pointercancel", finish);
      handle.addEventListener("dblclick", () => resetPosition());
   }

   function clamp(value, min, max) {
      return Math.min(max, Math.max(min, value));
   }

   function applyPos(x, y) {
      els.wrap.classList.add("dragged");
      els.wrap.style.transform = "none";
      els.wrap.style.setProperty("--x", x + "px");
      els.wrap.style.setProperty("--y", y + "px");
   }

   async function resetPosition() {
      pos = { x: null, y: null };
      try {
         await chrome.storage.local.remove("stPos");
      } catch {}
      applySettings();
      togglePill(CT("positionReset"));
   }

   /* --------------------------------------------------------------- */
   /* Display settings                                                */
   /* --------------------------------------------------------------- */

   function applySettings() {
      if (!els) return;
      const wrap = els.wrap;
      wrap.style.setProperty("--fs", (settings.fontSize || 30) + "px");
      wrap.style.setProperty("--bg", String(settings.bgOpacity ?? 0.55));
      wrap.classList.toggle("outline", settings.outline !== false);
      wrap.classList.toggle("nobg", (settings.bgOpacity ?? 0.55) <= 0.01);

      wrap.classList.remove("pos-bottom", "pos-top", "pos-middle", "dragged");
      wrap.style.removeProperty("--x");
      wrap.style.removeProperty("--y");
      wrap.style.top = "";
      wrap.style.bottom = "";
      wrap.style.transform = "";

      if (pos.x != null && pos.y != null) {
         applyPos(pos.x, pos.y);
      } else if (settings.position === "top") {
         wrap.style.top = "9vh";
         wrap.style.bottom = "auto";
      } else if (settings.position === "middle") {
         wrap.style.top = "50%";
         wrap.style.bottom = "auto";
         wrap.style.transform = "translate(-50%, -50%)";
      } else {
         wrap.style.bottom = "7vh";
         wrap.style.top = "auto";
      }

      render();
   }

   function render() {
      if (!els) return;
      const showSrc = settings.showTranscript !== false && Boolean(transcript);
      const showDst =
         settings.showTranslation !== false && Boolean(translation || pending || transcript);

      els.src.textContent = transcript;
      els.dst.textContent = translation || (transcript ? "…" : CT("listening"));
      els.src.classList.toggle("hidden", !showSrc);
      els.dst.classList.toggle("hidden", !showDst);
      els.dst.classList.toggle("pending", pending);

      els.dstSecondary.textContent = secondaryTranslation;
      els.dstSecondary.classList.toggle("hidden", !secondaryTranslation);
   }

   function showOverlay(show, announce = false) {
      buildOverlay();
      visible = show;
      if (!els) return;
      els.wrap.classList.toggle("on", show);
      if (show) {
         attachHost();
         if (announce) togglePill(CT("listeningOverlay"));
      }
   }

   /* --------------------------------------------------------------- */
   /* TTS                                                             */
   /* --------------------------------------------------------------- */

   function speak(text) {
      if (!settings.tts || !text || text === lastSpoken) return;
      if (!("speechSynthesis" in window)) return;
      lastSpoken = text;
      try {
         const utter = new SpeechSynthesisUtterance(text);
         utter.lang = settings.targetLang || "id";
         utter.rate = Math.min(2, Math.max(0.5, settings.ttsRate || 1));
         if (speechSynthesis.pending || speechSynthesis.speaking) speechSynthesis.cancel();
         speechSynthesis.speak(utter);
      } catch {}
   }

   /* --------------------------------------------------------------- */
   /* Messages                                                        */
   /* --------------------------------------------------------------- */

   chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === "st:ping") {
         sendResponse({ ok: true });
         return false;
      }
      if (msg?.type === "st:show") {
         overlayEnabled = true;
         showOverlay(true, true);
         return false;
      }
      if (msg?.type === "st:hide") {
         overlayEnabled = false;
         showOverlay(false);
         transcript = "";
         translation = "";
         secondaryTranslation = "";
         pending = false;
         lastSpoken = "";
         try {
            window.speechSynthesis?.cancel();
         } catch {}
         if (els) {
            els.src.textContent = "";
            els.dst.textContent = CT("listening");
         }
         return false;
      }
      if (msg?.type === "st:result") {
         if (!overlayEnabled) return false;
         showOverlay(true);
         secondaryTranslation = "";
         if (typeof msg.transcript === "string" && msg.transcript !== transcript) {
            transcript = msg.transcript;
            pending = true;
         }
         if (typeof msg.translation === "string") {
            if (msg.translation) translation = msg.translation;
            else if (msg.pending === true) translation = "";
         }
         if (typeof msg.secondaryTranslation === "string") {
            secondaryTranslation = msg.secondaryTranslation;
         }
         if (msg.pending === false) pending = false;
         render();
         if (msg.isFinal && msg.translation) speak(msg.translation);
         return false;
      }
      return false;
   });

   /* --------------------------------------------------------------- */
   /* Init                                                            */
   /* --------------------------------------------------------------- */

   async function init() {
      try {
         await ExtensionI18n.load();
      } catch {}
      contentLanguage = ExtensionI18n.lang;

      try {
         const stored = await chrome.storage.sync.get(DEFAULTS);
         settings = { ...DEFAULTS, ...stored };
      } catch {}
      try {
         const local = await chrome.storage.local.get("stPos");
         if (local?.stPos && Number.isFinite(local.stPos.x)) pos = local.stPos;
      } catch {}

      buildOverlay();
      applySettings();

      chrome.storage.onChanged.addListener((changes, area) => {
         if (area === "sync") {
            for (const [key, change] of Object.entries(changes)) {
               if (key in settings) settings[key] = change.newValue;
            }
            applySettings();
         }
         if (area === "local" && changes.stPos) {
            pos = changes.stPos.newValue || { x: null, y: null };
            applySettings();
         }
         if (area !== "local" || !changes.uiLanguage) return;
         contentLanguage = ExtensionI18n.normalize(changes.uiLanguage.newValue);
         ExtensionI18n.setLang(contentLanguage);
         document.documentElement.lang = contentLanguage;
         applyContentLanguage();
         render();
      });

      document.addEventListener("fullscreenchange", () => {
         if (visible) attachHost();
      });

      window.addEventListener("resize", () => {
         if (!els || pos.x == null) return;
         const rect = els.wrap.getBoundingClientRect();
         pos = {
            x: clamp(pos.x, 0, Math.max(0, window.innerWidth - rect.width)),
            y: clamp(pos.y, 0, Math.max(0, window.innerHeight - rect.height)),
         };
         applyPos(pos.x, pos.y);
      });

      // If a session is already running (e.g. the page was reloaded), show the overlay again.
      try {
         const res = await chrome.runtime.sendMessage({ type: "bg:session" });
         overlayEnabled = settings.showOverlay !== false;
         // Only restore the overlay in the active session's video tab, not in other tabs.
         if (overlayEnabled && res?.ok && res.active && !res.panelOnly) showOverlay(true);
         else showOverlay(false);
      } catch {}
   }

   function applyContentLanguage() {
      document.documentElement.lang = contentLanguage;
      if (!root) return;

      const buttonKeys = {
         fontDown: "decreaseText",
         fontUp: "increaseText",
         stop: "stop",
         reset: "dragReset",
      };
      root.querySelectorAll(".ui button").forEach((button) => {
         const key = buttonKeys[button.dataset.act];
         if (key) button.title = CT(key);
      });

      if (els) render();
   }

   ExtensionI18n.load().then(() => {
      contentLanguage = ExtensionI18n.lang;
      applyContentLanguage();
   });

   init();
})();
