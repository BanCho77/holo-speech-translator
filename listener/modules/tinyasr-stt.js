// STT lokal TinyASR (WebAssembly) untuk halaman engine.
//
// Tidak butuh API key. Audio tab diproses di perangkat.
// Runtime, VAD, dan model TIDAK diunduh otomatis di sini: pengguna memilih
// model dan menekan "Unduh model" di popup (diproses background). Modul ini
// hanya membaca aset yang sudah dibundel di assets/tinyasr/ atau tersimpan di
// Cache Storage. Bila belum ada, start() gagal dengan pesan yang jelas.

(function () {
   const PROVIDER = "TinyASR (lokal)";
   const WORKER_PATH = "assets/tinyasr/tinyasr-worker.js";
   const C = globalThis.TinyAsrCatalog;

   if (!C) {
      console.error("[TinyASR] Katalog aset tidak termuat (assets/tinyasr/tinyasr-catalog.js).");
      return;
   }

   const { RUNTIME, resolveLanguage, resolveForModel, getModel, fetchAsset, modelUrl } = C;

   const MISSING_HINT =
      "Buka popup ekstensi → pilih TinyASR → pilih bahasa model, klik “Unduh model”, lalu mulai lagi.";

   function wordsToText(words) {
      let out = "";
      for (const w of words || []) {
         if (!w) continue;
         const text = String(w.text ?? w.word ?? "");
         if (!text) continue;
         if (text === "\n" || text === "\n\n") {
            out += " ";
            continue;
         }
         if (out && !w.join) out += " ";
         out += text;
      }
      return out.replace(/\s+/g, " ").trim();
   }

   function withTimeout(promise, ms, message) {
      let timer = null;
      const timeout = new Promise((_, reject) => {
         timer = setTimeout(() => reject(new Error(message)), ms);
      });
      return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
   }

   async function gunzip(buffer) {
      const b = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
      if (b[0] !== 0x1f || b[1] !== 0x8b) return buffer;
      return new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
   }

   /* ------------------------------------------------------------------ */
   /* Modul                                                              */
   /* ------------------------------------------------------------------ */

   window.TinyAsrModule = {
      provider: PROVIDER,
      running: false,
      generation: 0,
      manualStop: false,
      worker: null,
      _workerReady: null,
      _initResolve: null,
      _initReject: null,
      _pendingModels: new Map(),
      _stopResolve: null,
      _modelPromises: new Map(),
      loadedFiles: new Set(),
      finishing: false,
      finishingEmitFinal: false,
      sessionActive: false,
      languageCode: "",
      audioCtx: null,
      source: null,
      processor: null,
      sink: null,
      _pcmCarry: null,

      // Callback dipasang oleh engine/listener.js
      onResult: null, // ({ transcript, isFinal, speechFinal, words })
      onStatus: null, // ({ provider, message })
      onError: null, // ({ provider, stage, message })

      emitStatus(message) {
         try {
            this.onStatus?.({ provider: PROVIDER, message });
         } catch {}
      },

      emitError(stage, message) {
         console.error("[TINYASR]", stage, message);
         try {
            this.onError?.({ provider: PROVIDER, stage, message });
         } catch {}
      },

      /* --------------------------------------------------------------- */
      /* Start                                                           */
      /* --------------------------------------------------------------- */

      async start(stream, options = {}) {
         const generation = this.generation + 1;
         this.generation = generation;
         this.manualStop = false;
         this.running = false;
         this.finishing = false;
         this.sessionActive = false;
         this._pcmCarry = null;

         this.emitStatus("Menyiapkan TinyASR lokal…");

         // Model ditentukan oleh pilihan eksplisit pengguna di popup, bukan
         // ditebak dari bahasa ucapan. Tidak ada unduhan yang dimulai di sini.
         const file = String(options.modelFile || "").trim();
         if (!file) {
            throw new Error("Model TinyASR belum dipilih. " + MISSING_HINT);
         }
         const model = getModel(file);
         if (!model) {
            throw new Error(`Model TinyASR "${file}" tidak dikenali. Pilih ulang model di popup ekstensi.`);
         }

         if (!resolveLanguage(options.language)) {
            throw new Error(
               `TinyASR belum mendukung bahasa ucapan "${options.language || "?"}". ` +
                  `Pilih bahasa lain di Spoken language, atau gunakan mesin STT Chrome/Deepgram/Groq.`
            );
         }
         const resolved = resolveForModel(options.language, model.file);
         if (!resolved) {
            throw new Error(
               `Model TinyASR yang dipilih (${model.name}) tidak sesuai dengan bahasa ucapan "${options.language}". ` +
                  `Pilih model yang sesuai di popup atau ubah Spoken language.`
            );
         }

         // Pengaman bila start() dipanggil saat sesi lama masih aktif.
         await this._teardownAudio();

         await this._ensureWorker();
         if (generation !== this.generation || this.manualStop) return;

         await this._ensureModel(model);
         if (generation !== this.generation || this.manualStop) return;

         await this._setupAudio(stream);
         if (generation !== this.generation || this.manualStop) {
            await this._teardownAudio();
            return;
         }

         try {
            this.languageCode = resolved.code;
            this.post({ type: "start", file: model.file, lang: resolved.code });
            this.sessionActive = true;
            this.running = true;
         } catch (err) {
            await this._teardownAudio();
            throw err;
         }
         this.emitStatus(`TinyASR aktif · ${model.name} · audio diproses di perangkat.`);
      },

      /* --------------------------------------------------------------- */
      /* Worker WebAssembly                                              */
      /* --------------------------------------------------------------- */

      async _ensureWorker() {
         if (this._workerReady) return this._workerReady;

         const initPromise = (async () => {
            let worker = null;
            let readyResolve = null;
            let readyReject = null;

            try {
               const runtime = await this._loadRuntime();
               if (!runtime) throw new Error("Runtime TinyASR tidak tersedia.");

               worker = new Worker(chrome.runtime.getURL(WORKER_PATH));
               this.worker = worker;
               this.loadedFiles.clear();
               this._modelPromises.clear();

               worker.onmessage = (event) => this._onWorkerMessage(worker, event.data);
               worker.onerror = (event) => {
                  event.preventDefault?.();
                  this._onWorkerFailure(worker, event.message || "Worker TinyASR gagal dimuat.");
               };
               worker.onmessageerror = () => this._onWorkerFailure(worker, "Pesan Worker TinyASR tidak bisa dibaca.");

               const ready = new Promise((resolve, reject) => {
                  readyResolve = resolve;
                  readyReject = reject;
               });
               this._initResolve = readyResolve;
               this._initReject = readyReject;

               this.emitStatus("Memuat runtime TinyASR di perangkat…");
               const wasm = runtime.wasm;
               const vad = runtime.vad;
               worker.postMessage({ type: "init", wasm, vad }, [wasm, vad]);

               await withTimeout(ready, 30000, "TinyASR terlalu lama dimuat (timeout 30 detik).");
            } catch (err) {
               if (this.worker === worker) this.worker = null;
               try {
                  worker?.terminate();
               } catch {}
               throw err;
            } finally {
               this._initResolve = null;
               this._initReject = null;
            }
         })();

         this._workerReady = initPromise;
         try {
            await initPromise;
         } catch (err) {
            if (this._workerReady === initPromise) this._workerReady = null;
            throw err;
         }
      },

      async _loadRuntime() {
         // Hanya aset lokal atau yang sudah ada di cache. allowDownload:false
         // memastikan halaman engine tidak pernah memulai unduhan sendiri.
         let wasm = null;
         try {
            const relaxed = await fetchAsset({
               local: RUNTIME.relaxed.local,
               urls: RUNTIME.relaxed.urls,
               label: RUNTIME.relaxed.label,
               allowDownload: false,
            });
            if (relaxed && WebAssembly.validate(new Uint8Array(relaxed))) wasm = relaxed;
         } catch (err) {
            console.warn("[TinyASR] runtime relaxed tidak bisa dibaca:", err?.message || err);
         }

         if (!wasm) {
            let plain = null;
            try {
               plain = await fetchAsset({
                  local: RUNTIME.plain.local,
                  urls: RUNTIME.plain.urls,
                  label: RUNTIME.plain.label,
                  allowDownload: false,
               });
            } catch (err) {
               console.warn("[TinyASR] runtime biasa tidak bisa dibaca:", err?.message || err);
            }
            if (plain && WebAssembly.validate(new Uint8Array(plain))) wasm = plain;
         }
         if (!wasm) {
            throw new Error("Runtime TinyASR belum tersedia di cache. " + MISSING_HINT);
         }

         this.emitStatus("Menyiapkan VAD Silero…");
         const vadGz = await fetchAsset({
            local: RUNTIME.vad.local,
            urls: RUNTIME.vad.urls,
            label: RUNTIME.vad.label,
            allowDownload: false,
         });
         if (!vadGz) {
            throw new Error("Komponen VAD Silero belum tersedia di cache. " + MISSING_HINT);
         }
         const vad = await gunzip(vadGz);
         return { wasm, vad };
      },

      _onWorkerFailure(worker, message) {
         if (this.worker !== worker) return;
         const err = new Error(message || "Worker TinyASR berhenti.");

         // Buang worker yang rusak supaya percobaan berikutnya membuat ulang
         // runtime dan memuat model lagi, bukan memakai promise yang sudah mati.
         this.worker = null;
         this._workerReady = null;
         this.loadedFiles.clear();
         this._modelPromises.clear();
         try {
            worker.terminate();
         } catch {}

         if (this._initReject) {
            const reject = this._initReject;
            this._initReject = null;
            reject(err);
         }
         for (const pending of this._pendingModels.values()) pending.reject(err);
         this._pendingModels.clear();
         if (this._stopResolve) {
            const resolve = this._stopResolve;
            this._stopResolve = null;
            resolve();
         }
         if (this.running) {
            this.running = false;
            this.sessionActive = false;
            void this._teardownAudio();
            this.emitError("worker", err.message);
         }
      },

      _onWorkerMessage(worker, data) {
         if (this.worker !== worker || !data) return;

         if (data.type === "ready") {
            const resolve = this._initResolve;
            this._initResolve = null;
            this._initReject = null;
            resolve?.();
            return;
         }

         if (data.type === "loaded") {
            const pending = this._pendingModels.get(data.file);
            if (pending) {
               this._pendingModels.delete(data.file);
               pending.resolve();
            }
            return;
         }

         if (data.type === "events") {
            if (this.running || this.finishing) {
               this._handleEvents(Array.isArray(data.ev) ? data.ev : [], this.finishing ? this.finishingEmitFinal : true);
            }
            return;
         }

         if (data.type === "stopped") {
            const resolve = this._stopResolve;
            this._stopResolve = null;
            resolve?.();
            return;
         }

         if (data.type === "error") {
            const message = data.text || "TinyASR mengembalikan error.";
            if (this._initReject) {
               const reject = this._initReject;
               this._initReject = null;
               reject(new Error(message));
               return;
            }
            if (this._pendingModels.size) {
               // Kegagalan saat memuat model: tolak semua penunggu model.
               const error = new Error(message);
               const pending = Array.from(this._pendingModels.values());
               this._pendingModels.clear();
               for (const item of pending) item.reject(error);
               return;
            }
            if (this.running) {
               this.running = false;
               this.sessionActive = false;
               void this._teardownAudio();
               this.emitError("inferensi", message);
            }
            if (this._stopResolve) {
               const resolve = this._stopResolve;
               this._stopResolve = null;
               resolve();
            }
         }
      },

      _handleEvents(events, emitFinal) {
         for (const event of events) {
            if (!event) continue;

            if (event.type === "commit") {
               if (this.finishing && !emitFinal) continue;
               const text = wordsToText(event.words || []);
               if (text) {
                  this.onResult?.({ transcript: text, isFinal: true, speechFinal: true, words: event.words || [] });
               }
            } else if (event.type === "partial") {
               // Saat stop, hanya kata yang sudah final yang diteruskan.
               if (this.finishing) continue;
               const text = wordsToText([...(event.open || []), ...(event.tail || [])]);
               if (text) {
                  this.onResult?.({ transcript: text, isFinal: false, words: null });
               }
            }
            // "eou" dan "replace" belum dipakai: pemecahan kalimat ditangani
            // listener.js, dan tinypar (opsional) tidak dimuat pada versi ini.
         }
      },

      /* --------------------------------------------------------------- */
      /* Model bahasa                                                    */
      /* --------------------------------------------------------------- */

      async _ensureModel(model) {
         if (this.loadedFiles.has(model.file)) return;

         let pending = this._modelPromises.get(model.file);
         if (!pending) {
            pending = this._loadModel(model).finally(() => {
               this._modelPromises.delete(model.file);
            });
            this._modelPromises.set(model.file, pending);
         }
         await pending;
      },

      async _loadModel(model) {
         this.emitStatus(`Memuat model ${model.name} dari cache…`);

         // Pengguna sudah mengunduh model ini lewat popup. Di sini hanya baca
         // dari aset lokal/cache; tidak ada jaringan yang dipanggil.
         const gz = await fetchAsset({
            local: `assets/tinyasr/models/${model.file}.gz`,
            urls: [modelUrl(model.file)],
            label: `model ${model.name}`,
            allowDownload: false,
            onProgress: (got, total, fromCache) => {
               if (fromCache) this.emitStatus(`Memuat model ${model.name} dari cache…`);
            },
         });
         if (!gz) {
            throw new Error(`Model TinyASR ${model.name} (±${model.mb} MB) belum diunduh. ` + MISSING_HINT);
         }

         if (!this.worker) throw new Error("Worker TinyASR belum siap.");
         this.emitStatus(`Memuat model ${model.name}…`);
         const raw = await gunzip(gz);

         const entry = {};
         const loaded = new Promise((resolve, reject) => {
            entry.resolve = resolve;
            entry.reject = reject;
         });
         this._pendingModels.set(model.file, entry);

         try {
            this.post({ type: "model", file: model.file, buf: raw }, [raw]);
            await withTimeout(loaded, 30000, `Model ${model.file} terlalu lama dimuat.`);
         } catch (err) {
            if (this._pendingModels.get(model.file) === entry) {
               this._pendingModels.delete(model.file);
            }
            throw err;
         }
         this.loadedFiles.add(model.file);
      },

      /* --------------------------------------------------------------- */
      /* Audio tab -> Float32 mono 16 kHz                                */
      /* --------------------------------------------------------------- */

      async _setupAudio(stream) {
         await this._teardownAudio();

         let ctx;
         try {
            ctx = new AudioContext({ sampleRate: 16000, latencyHint: "interactive" });
         } catch {
            ctx = new AudioContext({ latencyHint: "interactive" });
         }
         this.audioCtx = ctx;

         if (ctx.state !== "running") {
            try {
               await ctx.resume();
            } catch {}
         }
         if (ctx.state !== "running") {
            await this._teardownAudio();
            throw new Error(
               `AudioContext berstatus "${ctx.state}" sehingga audio tab tidak bisa diproses. Fokuskan jendela Engine sekali lalu mulai ulang.`
            );
         }

         const track = stream.getAudioTracks()[0];
         if (!track || track.readyState !== "live") {
            await this._teardownAudio();
            throw new Error("Track audio tab tidak aktif (readyState=" + (track?.readyState || "none") + ").");
         }

         if (Math.round(ctx.sampleRate) !== 16000) {
            await this._teardownAudio();
            throw new Error(`AudioContext berjalan di ${ctx.sampleRate} Hz, bukan 16000 Hz yang dibutuhkan TinyASR.`);
         }

         this._pcmCarry = null;
         this.source = ctx.createMediaStreamSource(stream);
         this.processor = ctx.createScriptProcessor(4096, 1, 1);
         this.processor.onaudioprocess = (event) => {
            if (!this.sessionActive || !this.running || !this.worker) return;
            try {
               // Demo TinyASR mengirim potongan tepat 40 ms (640 sampel @ 16 kHz).
               // Callback 4096 sampel tidak habis dibagi 640, jadi sisa sampel
               // disimpan untuk digabung dengan callback berikutnya.
               const input = event.inputBuffer.getChannelData(0);
               const rest = this._pcmCarry;
               let merged = input;
               if (rest && rest.length) {
                  merged = new Float32Array(rest.length + input.length);
                  merged.set(rest, 0);
                  merged.set(input, rest.length);
               }
               let offset = 0;
               while (merged.length - offset >= 640) {
                  const chunk = merged.slice(offset, offset + 640);
                  offset += 640;
                  this.worker.postMessage({ type: "audio", x: chunk }, [chunk.buffer]);
               }
               this._pcmCarry = offset < merged.length ? merged.slice(offset) : null;
            } catch (err) {
               this.emitError("audio", "Gagal mengirim audio ke TinyASR: " + (err?.message || err));
            }
         };

         this.sink = ctx.createGain();
         this.sink.gain.value = 0;
         this.source.connect(this.processor);
         this.processor.connect(this.sink);
         this.sink.connect(ctx.destination);
      },

      async _teardownAudio() {
         this._pcmCarry = null;
         if (this.processor) {
            try {
               this.processor.onaudioprocess = null;
               this.processor.disconnect();
            } catch {}
            this.processor = null;
         }
         if (this.source) {
            try {
               this.source.disconnect();
            } catch {}
            this.source = null;
         }
         if (this.sink) {
            try {
               this.sink.disconnect();
            } catch {}
            this.sink = null;
         }
         if (this.audioCtx) {
            try {
               await this.audioCtx.close();
            } catch {}
            this.audioCtx = null;
         }
      },

      post(message, transfer = []) {
         if (!this.worker) throw new Error("Worker TinyASR belum siap.");
         this.worker.postMessage(message, transfer);
      },

      /* --------------------------------------------------------------- */
      /* Stop                                                            */
      /* --------------------------------------------------------------- */

      async stop(options = {}) {
         const emitFinal = options.emitFinal !== false;
         this.generation += 1;
         this.manualStop = true;

         const wasActive = Boolean(this.sessionActive && this.worker);
         this.sessionActive = false;
         this.running = false;

         await this._teardownAudio();

         if (wasActive) {
            this.finishing = true;
            this.finishingEmitFinal = emitFinal;
            const stopped = new Promise((resolve) => {
               this._stopResolve = resolve;
            });
            try {
               this.post({ type: "stop" });
            } catch {
               this._stopResolve = null;
            }
            await withTimeout(stopped, 5000, "TinyASR tidak selesai berhenti.").catch(() => {});
            this._stopResolve = null;
            this.finishing = false;
            this.finishingEmitFinal = false;
         } else {
            this.finishing = false;
            this.finishingEmitFinal = false;
         }
      },
   };
})();
