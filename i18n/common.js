// Shared i18n runtime for every extension surface (popup, panel, engine, help,
// and the background service worker). Dictionaries live in i18n/<lang>/*.js.
(() => {
   const LANGUAGE_LABELS = {
      en: { en: "English", id: "Inggris" },
      "en-US": { en: "English (US)", id: "Inggris (AS)" },
      "en-GB": { en: "English (UK)", id: "Inggris (UK)" },
      id: { en: "Indonesian", id: "Indonesia" },
      ms: { en: "Malay", id: "Melayu" },
      ja: { en: "Japanese", id: "Jepang" },
      ko: { en: "Korean", id: "Korea" },
      zh: { en: "Chinese", id: "Tionghoa" },
      "zh-CN": { en: "Chinese (Simplified)", id: "Mandarin (Sederhana)" },
      "zh-TW": { en: "Chinese (Traditional)", id: "Mandarin (Tradisional)" },
      es: { en: "Spanish", id: "Spanyol" },
      fr: { en: "French", id: "Prancis" },
      de: { en: "German", id: "Jerman" },
      it: { en: "Italian", id: "Italia" },
      pt: { en: "Portuguese", id: "Portugis" },
      "pt-BR": { en: "Brazilian Portuguese", id: "Portugis (Brasil)" },
      ru: { en: "Russian", id: "Rusia" },
      ar: { en: "Arabic", id: "Arab" },
      hi: { en: "Hindi", id: "Hindi" },
      th: { en: "Thai", id: "Thai" },
      vi: { en: "Vietnamese", id: "Vietnam" },
      tr: { en: "Turkish", id: "Turki" },
      nl: { en: "Dutch", id: "Belanda" },
      pl: { en: "Polish", id: "Polandia" },
      uk: { en: "Ukrainian", id: "Ukraina" },
      sv: { en: "Swedish", id: "Swedia" },
      da: { en: "Danish", id: "Denmark" },
      no: { en: "Norwegian", id: "Norwegia" },
      nb: { en: "Norwegian", id: "Norwegia" },
      "nb-NO": { en: "Norwegian", id: "Norwegia" },
      fi: { en: "Finnish", id: "Finlandia" },
      cs: { en: "Czech", id: "Ceko" },
      el: { en: "Greek", id: "Yunani" },
      he: { en: "Hebrew", id: "Ibrani" },
      hu: { en: "Hungarian", id: "Hungaria" },
      ro: { en: "Romanian", id: "Rumania" },
      sk: { en: "Slovak", id: "Slovakia" },
      bg: { en: "Bulgarian", id: "Bulgaria" },
      hr: { en: "Croatian", id: "Kroasia" },
      ca: { en: "Catalan", id: "Katalan" },
      fil: { en: "Filipino", id: "Filipino" },
      "fil-PH": { en: "Filipino", id: "Filipino" },
      ta: { en: "Tamil", id: "Tamil" },
      te: { en: "Telugu", id: "Telugu" },
      bn: { en: "Bengali", id: "Bengali" },
      ur: { en: "Urdu", id: "Urdu" },
      fa: { en: "Persian", id: "Persia" },
      sr: { en: "Serbian", id: "Serbia" },
      sl: { en: "Slovenian", id: "Slovenia" },
      lt: { en: "Lithuanian", id: "Lituania" },
      lv: { en: "Latvian", id: "Latvia" },
      et: { en: "Estonian", id: "Estonia" },
   };

   const I18N = {
      lang: "en",
      _loadPromise: null,

      normalize(lang) {
         return lang === "id" ? "id" : "en";
      },

      load() {
         if (!this._loadPromise) {
            this._loadPromise = (async () => {
               try {
                  const stored = await chrome.storage.local.get({ uiLanguage: "en" });
                  this.lang = this.normalize(stored.uiLanguage);
               } catch {
                  this.lang = "en";
               }
               return this.lang;
            })();
         }
         return this._loadPromise;
      },

      setLang(lang) {
         this.lang = this.normalize(lang);
         return this.lang;
      },

      dict(lang = this.lang) {
         const all = globalThis.COMMON_I18N || {};
         return all[lang] || all.en || {};
      },

      t(key) {
         const value = this.dict()[key];
         if (value != null) return value;
         const fallback = this.dict("en")[key];
         return fallback != null ? fallback : key;
      },

      languageLabel(code) {
         if (!code) return "";
         const value = String(code);
         const entry =
            LANGUAGE_LABELS[value] ||
            LANGUAGE_LABELS[value.split("-")[0]];
         if (!entry) return value;
         return entry[this.lang] || entry.en || value;
      },

      applyToElements(root) {
         const scope = root || (typeof document !== "undefined" ? document : null);
         if (!scope?.querySelectorAll) return;

         if (typeof document !== "undefined") {
            document.documentElement.lang = this.lang;
            const root_ = document.documentElement;
            const titleKey = root_.dataset?.i18nDocumentTitle;
            if (titleKey) document.title = this.t(titleKey);
         }

         scope.querySelectorAll("[data-i18n]").forEach((el) => {
            const text = this.t(el.dataset.i18n);
            if (text) el.textContent = text;
         });

         scope.querySelectorAll("[data-i18n-html]").forEach((el) => {
            const html = this.t(el.dataset.i18nHtml);
            if (html) el.innerHTML = html;
         });

         scope.querySelectorAll("[data-i18n-title]").forEach((el) => {
            el.title = this.t(el.dataset.i18nTitle);
         });

         scope.querySelectorAll("[data-i18n-aria]").forEach((el) => {
            el.setAttribute("aria-label", this.t(el.dataset.i18nAria));
         });

         scope.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
            el.placeholder = this.t(el.dataset.i18nPlaceholder);
         });
      },
   };

   globalThis.ExtensionI18n = I18N;

   if (globalThis.chrome?.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
         if (area !== "local" || !changes.uiLanguage) return;
         I18N.lang = I18N.normalize(changes.uiLanguage.newValue);
         I18N.applyToElements();
      });
   }
})();
