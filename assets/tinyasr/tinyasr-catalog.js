// Katalog aset TinyASR (runtime, VAD, model bahasa) + util Cache Storage.
//
// Dipakai bersama oleh:
//  - popup/popup.js        (memilih model, memeriksa status cache)
//  - background/background.js (mengunduh runtime + VAD + model secara eksplisit)
//  - listener/modules/tinyasr-stt.js (membaca aset lokal/cache saat mulai)
//
// Tidak ada unduhan otomatis: fetchAsset hanya mengunduh bila allowDownload
// bernilai true. Halaman engine selalu memanggilnya dengan allowDownload:false.

(function (root) {
   "use strict";

   const CACHE_NAME = "tinyasr-assets-v1";
   const MB = 1024 * 1024;
   const MODEL_BASE = "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/";

   // Runtime: CDN dulu, lalu sumber GitHub langsung sebagai cadangan.
   // Semua file di-cache setelah unduhan yang dipicu pengguna.
   const RUNTIME = {
      relaxed: {
         local: "assets/tinyasr/tinyasr-relaxed.wasm",
         urls: [
            "https://cdn.jsdelivr.net/gh/dkaraush/tinyasr@main/web/tinyasr-relaxed.wasm",
            "https://raw.githubusercontent.com/dkaraush/tinyasr/main/web/tinyasr-relaxed.wasm",
         ],
         label: "runtime TinyASR (relaxed SIMD)",
      },
      plain: {
         local: "assets/tinyasr/tinyasr.wasm",
         urls: [
            "https://cdn.jsdelivr.net/gh/dkaraush/tinyasr@main/web/tinyasr.wasm",
            "https://raw.githubusercontent.com/dkaraush/tinyasr/main/web/tinyasr.wasm",
         ],
         label: "runtime TinyASR",
      },
      vad: {
         local: "assets/tinyasr/silero_vad.onnx.gz",
         urls: [
            "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/silero_vad.onnx.gz",
            "https://cdn.jsdelivr.net/gh/dkaraush/tinyasr@main/models/silero_vad.onnx.gz",
         ],
         label: "VAD Silero",
      },
   };

   // Daftar model mengikuti web demo TinyASR (dkaraush/tinyasr).
   const MODELS = [
      { file: "en-ru-uk.tzf", name: "English, Russian, Ukrainian", langs: ["en", "ru", "uk"], mb: 33.4 },
      { file: "en-es-it-pt.tzf", name: "Spanish, Italian, Portuguese", langs: ["es", "it", "pt"], mb: 32.2 },
      { file: "uz.tzf", name: "Uzbek", langs: ["uz-Latn", "uz-Latin-Russian", "uz-Cyrl"], mb: 34.2 },
      { file: "fa.tzf", name: "Persian", langs: ["fa"], mb: 35.8 },
      { file: "en-km.tzf", name: "Khmer", langs: ["km"], mb: 30.1 },
      { file: "ar.tzf", name: "Arabic", langs: ["ar", "ar-EG", "ar-Levantine", "ar-Gulf", "ar-IQ", "ar-MA", "ar-DZ", "ar-TN", "ar-LY", "ar-SD", "ar-YE", "ar-MR"], mb: 31.3 },
      { file: "id-ms.tzf", name: "Indonesian, Malay", langs: ["id", "ms"], mb: 31.3 },
      { file: "fr-de.tzf", name: "French, German", langs: ["fr", "de"], mb: 32.3 },
      { file: "zh.tzf", name: "Chinese (Simplified, Traditional)", langs: ["zh-Hans", "zh-Hant"], mb: 37.2 },
      { file: "tr-az.tzf", name: "Turkish, Azerbaijani", langs: ["tr", "az"], mb: 31.3 },
      { file: "hi-mr-ur.tzf", name: "Hindi, Marathi, Urdu", langs: ["hi", "hi-Deva", "mr", "mr-Deva", "ur"], mb: 31.8 },
      { file: "pl-cs-sk.tzf", name: "Polish, Czech, Slovak", langs: ["pl", "cs", "sk"], mb: 31.8 },
      { file: "bg-sr-hr-bs-sl-mk.tzf", name: "Bulgarian, Serbian, Croatian, Bosnian, Slovenian, Macedonian", langs: ["bg", "sr", "sr_latn", "hr", "bs", "sl", "mk"], mb: 35.8 },
      { file: "ko.tzf", name: "Korean", langs: ["ko"], mb: 36.0 },
      { file: "vi.tzf", name: "Vietnamese", langs: ["vi"], mb: 35.1 },
      { file: "nl-sv-no-da-is-af.tzf", name: "Dutch, Swedish, Norwegian, Danish, Icelandic, Afrikaans", langs: ["nl", "sv", "no-Bokmål", "no-Nynorsk", "da", "is", "af"], mb: 36.5 },
      { file: "ja.tzf", name: "Japanese", langs: ["ja", "ja-Hira", "ja-Kana"], mb: 37.0 },
      { file: "he.tzf", name: "Hebrew", langs: ["he"], mb: 36.1 },
      { file: "kk-ky.tzf", name: "Kazakh, Kyrgyz", langs: ["kk", "ky"], mb: 36.0 },
      { file: "th-lo.tzf", name: "Thai, Lao", langs: ["th", "lo"], mb: 35.1 },
      { file: "my.tzf", name: "Burmese", langs: ["my"], mb: 34.2 },
      { file: "gu-bn-pa-si-or-as.tzf", name: "Gujarati, Bengali, Punjabi, Sinhala, Odia, Assamese", langs: ["gu", "bn", "pa", "si", "or", "as"], mb: 36.5 },
      { file: "ta-te-kn-ml.tzf", name: "Tamil, Telugu, Kannada, Malayalam", langs: ["ta", "te", "kn", "ml"], mb: 37.0 },
      { file: "hu-fi-et.tzf", name: "Hungarian, Finnish, Estonian", langs: ["hu", "fi", "et"], mb: 36.2 },
      { file: "ro-sq.tzf", name: "Romanian, Albanian", langs: ["ro", "sq"], mb: 35.1 },
      { file: "el.tzf", name: "Greek", langs: ["el"], mb: 34.2 },
      { file: "ka-hy.tzf", name: "Georgian, Armenian", langs: ["ka", "hy"], mb: 35.1 },
      { file: "yue.tzf", name: "Cantonese", langs: ["yue"], mb: 37.9 },
      { file: "lt-lv.tzf", name: "Lithuanian, Latvian", langs: ["lt", "lv"], mb: 35.1 },
      { file: "ku.tzf", name: "Kurdish (Kurmanji, Sorani)", langs: ["ku-Kurmanji", "ku-Sorani"], mb: 35.1 },
      { file: "tt-ba.tzf", name: "Tatar, Bashkir", langs: ["tt", "ba"], mb: 36.0 },
      { file: "mn.tzf", name: "Mongolian", langs: ["mn"], mb: 35.0 },
      { file: "tg.tzf", name: "Tajik", langs: ["tg"], mb: 35.0 },
      { file: "tk.tzf", name: "Turkmen", langs: ["tk"], mb: 35.0 },
      { file: "am.tzf", name: "Amharic", langs: ["am"], mb: 35.0 },
      { file: "be.tzf", name: "Belarusian", langs: ["be"], mb: 35.1 },
      { file: "bn.tzf", name: "Bengali", langs: ["bn"], mb: 34.2 },
   ];

   // Kode bahasa ekstensi (mis. "id-ID", "zh-CN", "nb-NO") -> kode TinyASR.
   const ALIASES = {
      zh: "zh-Hans",
      "zh-cn": "zh-Hans",
      "zh-sg": "zh-Hans",
      "zh-hans": "zh-Hans",
      "zh-tw": "zh-Hant",
      "zh-hk": "zh-Hant",
      "zh-hant": "zh-Hant",
      nb: "no-Bokmål",
      "nb-no": "no-Bokmål",
      no: "no-Bokmål",
      "no-bokmål": "no-Bokmål",
      "no-bokmal": "no-Bokmål",
      nn: "no-Nynorsk",
      "nn-no": "no-Nynorsk",
      "no-nynorsk": "no-Nynorsk",
      "sr-latn": "sr_latn",
      kmr: "ku-Kurmanji",
      ckb: "ku-Sorani",
      "uz-cyrl": "uz-Cyrl",
      "uz-latn": "uz-Latn",
      "uz-latin-russian": "uz-Latin-Russian",
   };

   function base(code) {
      return String(code || "").split("-")[0].toLowerCase();
   }

   function getModel(file) {
      return MODELS.find((m) => m.file === file) || null;
   }

   function modelUrl(file) {
      return MODEL_BASE + file + ".gz";
   }

   // Cocokkan kode bahasa ekstensi dengan daftar kode milik sebuah model.
   // Mengembalikan kode yang dikenal TinyASR, atau null bila tidak cocok.
   function matchLanguage(input, langs) {
      const raw = String(input || "").trim().replace(/_/g, "-");
      if (!raw) return null;
      const lower = raw.toLowerCase();
      const pick = (wanted) => langs.find((l) => l.toLowerCase() === wanted.toLowerCase()) || null;

      const viaAlias = ALIASES[lower];
      if (viaAlias) {
         const hit = pick(viaAlias);
         if (hit) return hit;
      }

      const exact = pick(lower);
      if (exact) return exact;

      const b = lower.split("-")[0];
      const baseAlias = ALIASES[b];
      if (baseAlias) {
         const hit = pick(baseAlias);
         if (hit) return hit;
      }

      return langs.find((l) => base(l) === b) || null;
   }

   // Kode bahasa ekstensi -> { code, model } pertama yang mendukungnya.
   function resolveLanguage(input) {
      for (const model of MODELS) {
         const code = matchLanguage(input, model.langs);
         if (code) return { code, model };
      }
      return null;
   }

   // Kode bahasa ekstensi untuk model tertentu (bila model itu mendukungnya).
   function resolveForModel(input, file) {
      const model = getModel(file);
      if (!model) return null;
      const code = matchLanguage(input, model.langs);
      return code ? { code, model } : null;
   }

   function cacheKeyFor(asset) {
      return asset.cacheKey || asset.urls[0];
   }

   /* ---------------------------------------------------------------- */
   /* Cache Storage                                                     */
   /* ---------------------------------------------------------------- */

   async function cacheGet(key) {
      try {
         if (typeof caches === "undefined") return null;
         const cache = await caches.open(CACHE_NAME);
         const res = await cache.match(key);
         return res ? await res.arrayBuffer() : null;
      } catch {
         return null;
      }
   }

   async function cacheHas(key) {
      try {
         if (typeof caches === "undefined") return false;
         const cache = await caches.open(CACHE_NAME);
         return Boolean(await cache.match(key));
      } catch {
         return false;
      }
   }

   // true bila berhasil disimpan; false bila Cache Storage tidak tersedia/penuh.
   async function cachePut(key, buffer) {
      try {
         if (typeof caches === "undefined") return false;
         const cache = await caches.open(CACHE_NAME);
         await cache.put(key, new Response(buffer.slice(0)));
         return true;
      } catch {
         return false;
      }
   }

   async function fetchLocal(path) {
      if (!path || typeof chrome === "undefined" || !chrome.runtime?.getURL) return null;
      try {
         const res = await fetch(chrome.runtime.getURL(path), { cache: "no-store" });
         if (!res.ok) return null;
         return await res.arrayBuffer();
      } catch {
         return null;
      }
   }

   async function download(url, onProgress) {
      const res = await fetch(url, { cache: "no-store", credentials: "omit" });
      if (!res.ok) throw new Error("HTTP " + res.status);

      const total = Number(res.headers.get("content-length")) || 0;
      if (!res.body) {
         const buffer = await res.arrayBuffer();
         onProgress?.(buffer.byteLength, total || buffer.byteLength);
         return buffer;
      }

      const reader = res.body.getReader();
      const parts = [];
      let got = 0;
      let lastNotify = 0;
      for (;;) {
         const { done, value } = await reader.read();
         if (done) break;
         parts.push(value);
         got += value.length;
         const now = Date.now();
         if (now - lastNotify > 120) {
            lastNotify = now;
            onProgress?.(got, total);
         }
      }
      const out = new Uint8Array(got);
      let offset = 0;
      for (const part of parts) {
         out.set(part, offset);
         offset += part.length;
      }
      onProgress?.(got, total || got);
      return out.buffer;
   }

   // Baca aset lokal (jika dibundel) atau dari cache. Tidak pernah ke jaringan.
   async function readAsset({ local, urls, cacheKey, onProgress }) {
      const localBuf = await fetchLocal(local);
      if (localBuf) return localBuf;

      const key = cacheKey || urls[0];
      const cached = await cacheGet(key);
      if (cached) {
         onProgress?.(cached.byteLength, cached.byteLength, true);
         return cached;
      }
      return null;
   }

   // Baca aset; hanya unduh ke jaringan bila allowDownload === true.
   // Mengembalikan null bila aset belum ada dan allowDownload === false.
   async function fetchAsset({ local, urls, label, cacheKey, onProgress, allowDownload = false }) {
      const found = await readAsset({ local, urls, cacheKey, onProgress });
      if (found) return found;
      if (!allowDownload) return null;

      const key = cacheKey || urls[0];
      let lastError = null;
      for (const url of urls) {
         try {
            const buffer = await download(url, onProgress);
            await cachePut(key, buffer);
            return buffer;
         } catch (err) {
            lastError = err;
            console.warn("[TinyASR] gagal mengunduh", url, err);
         }
      }
      throw new Error(`Gagal mengunduh ${label}: ${lastError?.message || "tidak ada respons"}`);
   }

   root.TinyAsrCatalog = {
      CACHE_NAME,
      MODEL_BASE,
      MB,
      RUNTIME,
      MODELS,
      getModel,
      modelUrl,
      resolveLanguage,
      resolveForModel,
      cacheKeyFor,
      cacheGet,
      cacheHas,
      cachePut,
      fetchLocal,
      download,
      readAsset,
      fetchAsset,
   };
})(globalThis);
