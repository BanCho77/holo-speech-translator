// Shared i18n runtime for every extension surface (popup, panel, engine, help,
// and the background service worker). Dictionaries live in i18n/<lang>/*.js.
(() => {
   const LANGUAGE_LABELS = {
      en: { en: "English", id: "Inggris", ja: "英語" },
      "en-US": { en: "English (US)", id: "Inggris (AS)", ja: "アメリカ英語" },
      "en-GB": { en: "English (UK)", id: "Inggris (UK)", ja: "イギリス英語" },
      id: { en: "Indonesian", id: "Indonesia", ja: "インドネシア語" },
      ms: { en: "Malay", id: "Melayu", ja: "マレー語" },
      ja: { en: "Japanese", id: "Jepang", ja: "日本語" },
      ko: { en: "Korean", id: "Korea", ja: "韓国語" },
      zh: { en: "Chinese", id: "Tionghoa", ja: "中国語" },
      "zh-CN": { en: "Chinese (Simplified)", id: "Mandarin (Sederhana)", ja: "中国語（簡体字）" },
      "zh-TW": { en: "Chinese (Traditional)", id: "Mandarin (Tradisional)", ja: "中国語（繁体字）" },
      es: { en: "Spanish", id: "Spanyol", ja: "スペイン語" },
      fr: { en: "French", id: "Prancis", ja: "フランス語" },
      de: { en: "German", id: "Jerman", ja: "ドイツ語" },
      it: { en: "Italian", id: "Italia", ja: "イタリア語" },
      pt: { en: "Portuguese", id: "Portugis", ja: "ポルトガル語" },
      "pt-BR": { en: "Brazilian Portuguese", id: "Portugis (Brasil)", ja: "ブラジルポルトガル語" },
      ru: { en: "Russian", id: "Rusia", ja: "ロシア語" },
      ar: { en: "Arabic", id: "Arab", ja: "アラビア語" },
      hi: { en: "Hindi", id: "Hindi", ja: "ヒンディー語" },
      th: { en: "Thai", id: "Thai", ja: "タイ語" },
      vi: { en: "Vietnamese", id: "Vietnam", ja: "ベトナム語" },
      tr: { en: "Turkish", id: "Turki", ja: "トルコ語" },
      nl: { en: "Dutch", id: "Belanda", ja: "オランダ語" },
      pl: { en: "Polish", id: "Polandia", ja: "ポーランド語" },
      uk: { en: "Ukrainian", id: "Ukraina", ja: "ウクライナ語" },
      sv: { en: "Swedish", id: "Swedia", ja: "スウェーデン語" },
      da: { en: "Danish", id: "Denmark", ja: "デンマーク語" },
      no: { en: "Norwegian", id: "Norwegia", ja: "ノルウェー語" },
      nb: { en: "Norwegian", id: "Norwegia", ja: "ノルウェー語" },
      "nb-NO": { en: "Norwegian", id: "Norwegia", ja: "ノルウェー語" },
      fi: { en: "Finnish", id: "Finlandia", ja: "フィンランド語" },
      cs: { en: "Czech", id: "Ceko", ja: "チェコ語" },
      el: { en: "Greek", id: "Yunani", ja: "ギリシャ語" },
      he: { en: "Hebrew", id: "Ibrani", ja: "ヘブライ語" },
      hu: { en: "Hungarian", id: "Hungaria", ja: "ハンガリー語" },
      ro: { en: "Romanian", id: "Rumania", ja: "ルーマニア語" },
      sk: { en: "Slovak", id: "Slovakia", ja: "スロバキア語" },
      bg: { en: "Bulgarian", id: "Bulgaria", ja: "ブルガリア語" },
      hr: { en: "Croatian", id: "Kroasia", ja: "クロアチア語" },
      ca: { en: "Catalan", id: "Katalan", ja: "カタルーニャ語" },
      fil: { en: "Filipino", id: "Filipino", ja: "フィリピン語" },
      "fil-PH": { en: "Filipino", id: "Filipino", ja: "フィリピン語" },
      ta: { en: "Tamil", id: "Tamil", ja: "タミル語" },
      te: { en: "Telugu", id: "Telugu", ja: "テルグ語" },
      bn: { en: "Bengali", id: "Bengali", ja: "ベンガル語" },
      ur: { en: "Urdu", id: "Urdu", ja: "ウルドゥー語" },
      fa: { en: "Persian", id: "Persia", ja: "ペルシア語" },
      sr: { en: "Serbian", id: "Serbia", ja: "セルビア語" },
      sl: { en: "Slovenian", id: "Slovenia", ja: "スロベニア語" },
      lt: { en: "Lithuanian", id: "Lituania", ja: "リトアニア語" },
      lv: { en: "Latvian", id: "Latvia", ja: "ラトビア語" },
      et: { en: "Estonian", id: "Estonia", ja: "エストニア語" },
   };

   const I18N = {
      lang: "en",
      _loadPromise: null,

      normalize(lang) {
         return lang === "id" || lang === "ja" ? lang : "en";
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
