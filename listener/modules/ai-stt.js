// Cloud STT clients (Deepgram Live & Groq Whisper) for the engine page.
//
// Purpose of this module: actually send tab audio to Deepgram / Groq Whisper
// and report EVERY failure as-is (HTTP status, close code, etc.),
// so it can be tested without silently falling back to Chrome STT.

(function () {
   const DEEPGRAM_AUTH_URL = "https://api.deepgram.com/v1/auth/token";
   const GROQ_TRANSCRIBE_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
   const OPEN_TIMEOUT_MS = 15000;
   const KEEPALIVE_MS = 5000;
   const RECONNECT_LIMIT = 3;

   function trimText(value, max = 220) {
      const text = String(value || "").replace(/\s+/g, " ").trim();
      return text.length > max ? text.slice(0, max) + "…" : text;
   }

   // "ja-JP" -> "ja", "zh-CN" -> "zh"
   function normalizeLanguage(lang) {
      const code = String(lang || "").trim().toLowerCase();
      if (!code) return "";
      const base = code.split(/[-_]/)[0];
      return base || "";
   }

   function closeReason(event) {
      const code = event?.code;
      const reason = event?.reason ? " — " + event.reason : "";
      let hint = "";
      if (code === 1006) {
         hint = " (handshake ditolak: API key salah/kadaluarsa, atau jaringan memblokir)";
      } else if (code === 1008) {
         hint = " (kebijakan server / parameter ditolak)";
      } else if (code === 1011) {
         hint = " (error internal server)";
      } else if (code === 1013) {
         hint = " (server sedang sibuk)";
      }
      return `WebSocket ditutup kode ${code ?? "?"}${reason}${hint}`;
   }

   window.AiSttModule = {
      running: false,
      engine: null,
      language: "",
      rawKey: "",
      ws: null,
      audioCtx: null,
      source: null,
      processor: null,
      sink: null,
      keepAliveTimer: null,
      reconnectTimer: null,
      generation: 0,
      groqKey: null,
      groqChain: Promise.resolve(),
      groqGeneration: 0,
      attempts: 0,
      manualStop: false,

      // Callback set by engine/listener.js
      onResult: null, // ({ transcript, isFinal, speechFinal, words })
      onStatus: null, // ({ provider, message })
      onError: null, // ({ provider, stage, message })

      emitStatus(message) {
         try {
            this.onStatus?.({ provider: this.engine, message });
         } catch {}
      },

      emitError(stage, message) {
         try {
            this.onError?.({ provider: this.engine, stage, message });
         } catch {}
      },

      /* --------------------------------------------------------------- */
      /* Start                                                           */
      /* --------------------------------------------------------------- */

      async start(stream, engine, key, options = {}) {
         const generation = this.generation + 1;
         this.generation = generation;
         this.engine = engine;
         this.language = options.language || "";
         this.diarize = Boolean(options.diarize !== false);
         this.rawKey = String(key || "");
         this.manualStop = false;
         this.attempts = 0;

         clearTimeout(this.reconnectTimer);
         this.reconnectTimer = null;
         this.stopKeepAlive();

         if (this.ws) {
            try {
               this.ws.onmessage = null;
               this.ws.onerror = null;
               this.ws.onclose = null;
               this.ws.close();
            } catch {}
            this.ws = null;
         }

         if (engine === "google_stt") {
            throw new Error(
               `Provider google_stt memerlukan server backend (Speech-to-Text V1 API). Gunakan Deepgram atau Groq Whisper.`
            );
         }
         if (engine !== "deepgram" && engine !== "groq_whisper") {
            throw new Error(`STT engine "${engine}" tidak dikenali.`);
         }
         if (!this.rawKey) {
            throw new Error("API key belum diisi.");
         }

         await this.setupAudio(stream);
         if (generation !== this.generation || this.manualStop) return;

         if (engine === "deepgram") {
            const auth = await this.getAuth(this.rawKey);
            if (generation !== this.generation || this.manualStop) return;
            const connected = await this.connect(auth, generation);
            if (!connected || generation !== this.generation || this.manualStop) return;
            this.running = true;
            this.startKeepAlive();
            this.emitStatus(`Deepgram tersambung (audio ${Math.round(this.audioCtx.sampleRate)} Hz).`);
         } else if (engine === "groq_whisper") {
            this.running = true;
            this.startGroqWhisper(this.rawKey);
            this.emitStatus(`Groq Whisper siap (merekam setiap 5 detik).`);
         }
      },

      /* --------------------------------------------------------------- */
      /* Audio                                                           */
      /* --------------------------------------------------------------- */

      async setupAudio(stream) {
         await this.teardownAudio();

         let ctx;
         try {
            ctx = new AudioContext({ sampleRate: 16000, latencyHint: "interactive" });
         } catch (err) {
            ctx = new AudioContext({ latencyHint: "interactive" });
         }
         this.audioCtx = ctx;

         if (ctx.state !== "running") {
            try {
               await ctx.resume();
            } catch {}
         }
         if (ctx.state !== "running") {
            throw new Error(
               `AudioContext berstatus "${ctx.state}" sehingga audio tab tidak bisa diproses. Fokuskan jendela Engine sekali lalu mulai ulang.`
            );
         }

         const track = stream.getAudioTracks()[0];
         if (!track || track.readyState !== "live") {
            throw new Error("Track audio tab tidak aktif (readyState=" + (track?.readyState || "none") + ").");
         }

         this.source = ctx.createMediaStreamSource(stream);
         this.processor = ctx.createScriptProcessor(4096, 1, 1);

         this.processor.onaudioprocess = (event) => {
            const ws = this.ws;
            if (!this.running || !ws || ws.readyState !== WebSocket.OPEN) return;

            const input = event.inputBuffer.getChannelData(0);
            const pcm16 = new Int16Array(input.length);
            for (let i = 0; i < input.length; i += 1) {
               const sample = Math.max(-1, Math.min(1, input[i]));
               pcm16[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
            }
            try {
               ws.send(pcm16.buffer);
            } catch (err) {
               this.emitError("audio", "Gagal mengirim audio: " + (err?.message || err));
            }
         };

         this.sink = ctx.createGain();
         this.sink.gain.value = 0;
         this.source.connect(this.processor);
         this.processor.connect(this.sink);
         this.sink.connect(ctx.destination);
      },

      async teardownAudio() {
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

      /* --------------------------------------------------------------- */
      /* Deepgram WebSocket                                              */
      /* --------------------------------------------------------------- */

      async getAuth(key) {
         let res;
         try {
            res = await fetch(DEEPGRAM_AUTH_URL, {
               method: "POST",
               headers: { Authorization: "Token " + key },
            });
         } catch (err) {
            this.emitStatus(
               "Tidak bisa menghubungi api.deepgram.com (" +
                  (err?.message || err) +
                  "). Mencoba koneksi WebSocket langsung…"
            );
            return { token: key, mode: "token" };
         }

         const body = await res.text().catch(() => "");

         if (res.status === 401) {
            throw new Error(`API key Deepgram ditolak (HTTP 401). ${trimText(body)}`);
         }
         if (!res.ok) {
            this.emitStatus(`Endpoint token Deepgram membalas HTTP ${res.status}; memakai API key langsung.`);
            return { token: key, mode: "token" };
         }

         try {
            const data = JSON.parse(body);
            if (data?.access_token) {
               return { token: data.access_token, mode: "bearer", expiresIn: data.expires_in };
            }
         } catch {}

         this.emitStatus("Deepgram tidak mengembalikan access_token; memakai API key langsung.");
         return { token: key, mode: "token" };
      },

      buildUrl() {
         const rate = Math.round(this.audioCtx?.sampleRate || 16000);
         const params = new URLSearchParams({
            encoding: "linear16",
            sample_rate: String(rate),
            channels: "1",
            interim_results: "true",
            punctuate: "true",
            smart_format: "true",
            vad_events: "true",
            endpointing: "300",
            utterance_end_ms: "1000",
         });
         // Diarization = speaker recognition (Speaker 1/2/3…).
         if (this.diarize !== false) params.set("diarize", "true");
         const lang = normalizeLanguage(this.language);
         if (lang) params.set("language", lang);
         return "wss://api.deepgram.com/v1/listen?" + params.toString();
      },

      async connect(auth, generation = this.generation) {
         const url = this.buildUrl();
         const protocols = [auth.mode === "bearer" ? "bearer" : "token", auth.token];

         // Auth goes only through the WebSocket subprotocol (header), never
         // put the API key or token in the URL query string.
         let ws;
         try {
            ws = await this.openSocket(url, protocols);
         } catch (err) {
            throw new Error("Gagal membuka WebSocket Deepgram. subprotocol → " + err.message);
         }
         // Session was stopped/replaced during the handshake: close the stale socket.
         if (generation !== this.generation || this.manualStop) {
            try {
               ws.onopen = null;
               ws.onerror = null;
               ws.onclose = null;
               ws.close(1000, "stale");
            } catch {}
            return false;
         }
         this.attach(ws);
         return true;
      },

      openSocket(url, protocols) {
         return new Promise((resolve, reject) => {
            let ws;
            try {
               ws = protocols ? new WebSocket(url, protocols) : new WebSocket(url);
            } catch (err) {
               reject(new Error("WebSocket tidak bisa dibuat: " + (err?.message || err)));
               return;
            }

            let settled = false;
            const finish = (fn, value) => {
               if (settled) return;
               settled = true;
               clearTimeout(timer);
               ws.onopen = null;
               ws.onerror = null;
               ws.onclose = null;
               fn(value);
            };

            const timer = setTimeout(() => {
               try {
                  ws.close();
               } catch {}
               finish(reject, new Error(`timeout ${OPEN_TIMEOUT_MS / 1000} dtk menunggu handshake`));
            }, OPEN_TIMEOUT_MS);

            ws.onopen = () => finish(resolve, ws);
            ws.onerror = () => {};
            ws.onclose = (event) => finish(reject, new Error(closeReason(event)));
         });
      },

      attach(ws) {
         this.ws = ws;
         ws.binaryType = "arraybuffer";

         ws.onmessage = (event) => this.handleMessage(event);

         ws.onerror = () => {
            if (this.running) this.emitError("websocket", "Error WebSocket saat streaming.");
         };

         ws.onclose = (event) => this.handleClose(event);
      },

      handleMessage(event) {
         if (typeof event.data !== "string") return;

         let data;
         try {
            data = JSON.parse(event.data);
         } catch {
            return;
         }

         if (data?.type === "Error" || data?.error) {
            this.emitError(
               "deepgram",
               trimText(data.description || data.message || data.error || JSON.stringify(data), 300)
            );
            return;
         }

         if (data?.type === "Metadata") {
            // The new connection is truly healthy; reset the reconnect counter.
            this.attempts = 0;
            const info = data.model_info?.[0] || {};
            const model = info.name || info.arch || "Deepgram";
            this.emitStatus(`Deepgram siap · model ${model}`);
            return;
         }

         if (data?.type !== "Results") return;
         this.attempts = 0;

         const alt = data.channel?.alternatives?.[0];
         const transcript = String(alt?.transcript || "");
         if (!transcript.trim()) return;

         // `words` contains each word along with `speaker` (0-based) when diarization is enabled.
         this.onResult?.({
            transcript,
            isFinal: Boolean(data.is_final || data.speech_final),
            speechFinal: Boolean(data.speech_final),
            words: Array.isArray(alt?.words) ? alt.words : null,
         });
      },

      handleClose(event) {
         const socket = event?.target;
         if (socket && this.ws && socket !== this.ws) return;

         this.ws = null;
         this.stopKeepAlive();

         if (this.manualStop || !this.running) return;

         // Any close while the session is still active (including code 1000 from
         // the server) must be recovered, not left hanging without audio.
         const detail = closeReason(event);
         const generation = this.generation;
         this.attempts += 1;

         if (this.attempts <= RECONNECT_LIMIT) {
            this.emitStatus(`Koneksi terputus (${detail}). Menyambung ulang ${this.attempts}/${RECONNECT_LIMIT}…`);
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = setTimeout(async () => {
               if (!this.running || generation !== this.generation) return;
               try {
                  const auth = await this.getAuth(this.rawKey);
                  if (!this.running || generation !== this.generation) return;
                  const connected = await this.connect(auth, generation);
                  if (!connected || !this.running || generation !== this.generation) return;
                  this.startKeepAlive();
                  this.emitStatus("Deepgram tersambung kembali.");
               } catch (err) {
                  if (!this.running || generation !== this.generation) return;
                  this.emitError("reconnect", err?.message || String(err));
                  this.running = false;
               }
            }, 1200 * this.attempts);
            return;
         }

         this.running = false;
         this.emitError("closed", "Koneksi Deepgram berhenti. " + detail);
      },

      startKeepAlive() {
         this.stopKeepAlive();
         this.keepAliveTimer = setInterval(() => {
            const ws = this.ws;
            if (!ws || ws.readyState !== WebSocket.OPEN) return;
            try {
               ws.send(JSON.stringify({ type: "KeepAlive" }));
            } catch {}
         }, KEEPALIVE_MS);
      },

      stopKeepAlive() {
         clearInterval(this.keepAliveTimer);
         this.keepAliveTimer = null;
      },

      /* --------------------------------------------------------------- */
      /* Groq Whisper (Chunk Recording + REST)                           */
      /* --------------------------------------------------------------- */

      startGroqWhisper(key) {
         this.groqKey = key;
         this.groqChain = Promise.resolve();
         this.groqGeneration += 1;
         const generation = this.groqGeneration;
         const CHUNK_DURATION_MS = 5000;
         const targetRate = this.audioCtx?.sampleRate || 16000;
         let chunkBuffer = [];
         let totalSamples = 0;

         if (this.processor) {
            this.processor.onaudioprocess = (event) => {
               if (!this.running) return;
               const input = event.inputBuffer.getChannelData(0);
               chunkBuffer.push(new Float32Array(input));
               totalSamples += input.length;

               if (totalSamples >= targetRate * (CHUNK_DURATION_MS / 1000)) {
                  const merged = new Float32Array(totalSamples);
                  let offset = 0;
                  for (const c of chunkBuffer) {
                     merged.set(c, offset);
                     offset += c.length;
                  }
                  chunkBuffer = [];
                  totalSamples = 0;
                  // Serialize requests so results for each chunk stay in order.
                  this.groqChain = this.groqChain
                     .then(() => {
                        if (!this.running || generation !== this.groqGeneration) return;
                        return this.transcribeGroqWhisper(merged, targetRate, generation);
                     })
                     .catch(() => {});
               }
            };
         }
      },

      async transcribeGroqWhisper(float32Array, sampleRate, generation = this.groqGeneration) {
         if (!this.running || generation !== this.groqGeneration) return;
         try {
            const wavBlob = this.float32ToWavBlob(float32Array, sampleRate);
            const formData = new FormData();
            formData.append("file", wavBlob, "audio.wav");
            formData.append("model", "whisper-large-v3-turbo");
            if (this.language) {
               const langCode = this.language.split("-")[0];
               if (langCode) formData.append("language", langCode);
            }
            formData.append("response_format", "json");

            const res = await fetch(GROQ_TRANSCRIBE_URL, {
               method: "POST",
               headers: { Authorization: "Bearer " + this.groqKey },
               body: formData,
            });

            if (!res.ok) {
               const errText = await res.text().catch(() => "");
               if (this.running && generation === this.groqGeneration) {
                  this.emitError("groq_whisper", `HTTP ${res.status}: ${errText.slice(0, 150)}`);
               }
               return;
            }

            const data = await res.json();
            if (!this.running || generation !== this.groqGeneration) return;
            const text = String(data?.text || "").trim();
            if (text) {
               this.emitStatus("Groq Whisper: " + text.slice(0, 40) + "…");
               this.onResult?.({
                  transcript: text,
                  isFinal: true,
                  speechFinal: true,
                  words: null,
               });
            }
         } catch (err) {
            if (this.running && generation === this.groqGeneration) {
               this.emitError("groq_whisper", err?.message || String(err));
            }
         }
      },

      float32ToWavBlob(samples, sampleRate) {
         const buffer = new ArrayBuffer(44 + samples.length * 2);
         const view = new DataView(buffer);

         function writeString(v, off, str) {
            for (let i = 0; i < str.length; i++) {
               v.setUint8(off + i, str.charCodeAt(i));
            }
         }

         writeString(view, 0, "RIFF");
         view.setUint32(4, 36 + samples.length * 2, true);
         writeString(view, 8, "WAVE");
         writeString(view, 12, "fmt ");
         view.setUint32(16, 16, true);
         view.setUint16(20, 1, true);
         view.setUint16(22, 1, true);
         view.setUint32(24, sampleRate, true);
         view.setUint32(28, sampleRate * 2, true);
         view.setUint16(32, 2, true);
         view.setUint16(34, 16, true);
         writeString(view, 36, "data");
         view.setUint32(40, samples.length * 2, true);

         let offset = 44;
         for (let i = 0; i < samples.length; i++, offset += 2) {
            const s = Math.max(-1, Math.min(1, samples[i]));
            view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
         }

         return new Blob([view], { type: "audio/wav" });
      },

      /* --------------------------------------------------------------- */
      /* Stop                                                            */
      /* --------------------------------------------------------------- */

      async stop() {
         this.generation += 1;
         this.manualStop = true;
         this.running = false;
         this.attempts = 0;
         this.groqGeneration += 1;

         clearTimeout(this.reconnectTimer);
         this.reconnectTimer = null;
         this.stopKeepAlive();

         const ws = this.ws;
         this.ws = null;
         if (ws) {
            try {
               ws.onmessage = null;
               ws.onerror = null;
               ws.onclose = null;
            } catch {}
            try {
               if (ws.readyState === WebSocket.OPEN) {
                  ws.send(JSON.stringify({ type: "CloseStream" }));
               }
            } catch {}
            try {
               ws.close(1000, "stop");
            } catch {}
         }

         await this.teardownAudio();
      },
   };
})();
