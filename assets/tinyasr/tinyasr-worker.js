// Web Worker untuk TinyASR (WebAssembly, satu thread).
//
// Worker ini hanya menerima byte/audio dari listener/modules/tinyasr-stt.js dan
// mengembalikan event JSON dari library. Tidak ada kode yang dieksekusi dari
// pesan; yang dijalankan hanyalah binary WebAssembly TinyASR.
//
// Alur pesan:
//   -> { type: "init", wasm, vad }
//   <- { type: "ready" }
//   -> { type: "model", file, buf }
//   <- { type: "loaded", file, ms }
//   -> { type: "start", file, lang }
//   -> { type: "audio", x }                  (Float32Array mono 16 kHz)
//   <- { type: "events", ev: [...] }         (commit / partial / eou / replace)
//   -> { type: "stop" }
//   <- { type: "events", ev: [...] } lalu { type: "stopped" }
//   <- { type: "error", text }

let x = null; // exports WebAssembly
let MEM = null;
let vad = null;
let S = 0; // tinyasr_session*
let M = 0; // tinyasr_models*

const models = {}; // file -> tinyasr_models*
const BEAM = 1; // greedy; beam 4 sekitar 20% lebih lambat di WebAssembly

const mem = () => new Uint8Array(MEM.buffer);

function str(p) {
   if (!p) return null;
   const m = mem();
   let e = p;
   while (m[e]) e += 1;
   return new TextDecoder().decode(m.slice(p, e));
}

async function instantiate(wasm) {
   const ex = new WebAssembly.Instance(new WebAssembly.Module(wasm), {
      env: { now: () => performance.now() / 1000 },
   }).exports;
   MEM = ex.memory;
   return ex;
}

function put(bytes) {
   const p = x.tinyasr_alloc(bytes.length);
   mem().set(bytes, p);
   return [p, bytes.length];
}

function cstr(value) {
   return put(new TextEncoder().encode(value + "\0"));
}

function free(alloc) {
   const [p, n] = alloc;
   x.tinyasr_dealloc(p, n);
}

function withPcm(samples, fn) {
   const p = x.tinyasr_alloc(samples.length * 4);
   new Float32Array(MEM.buffer, p, samples.length).set(samples);
   try {
      return fn(p);
   } finally {
      x.tinyasr_dealloc(p, samples.length * 4);
   }
}

function load(file, buf) {
   if (models[file]) return;

   const a = put(new Uint8Array(buf));
   const v = put(vad);
   const err = x.tinyasr_alloc(256);
   mem()[err] = 0;

   const m = x.tinyasr_load(a[0], a[1], v[0], v[1], err, 256);
   free(a);
   free(v);
   const message = str(err);
   x.tinyasr_dealloc(err, 256);
   if (!m) throw new Error(message || "Tidak bisa memuat model " + file);
   models[file] = m;
}

function create(make, lang) {
   const l = cstr(lang || "");
   const err = x.tinyasr_alloc(512);
   mem()[err] = 0;
   const p = make(l[0], err, 512);
   const message = str(err);
   free(l);
   x.tinyasr_dealloc(err, 512);
   if (!p) throw new Error(message || "Tidak bisa memulai sesi TinyASR");
   return p;
}

function newSession(lang) {
   return create((l, err, n) => x.tinyasr_session_new(M, l, x.tinyasr_clock(), BEAM, 0, err, n), lang);
}

function finishSession() {
   if (!S) return;
   const session = S;
   S = 0;
   const raw = str(x.tinyasr_session_finish(session));
   x.tinyasr_session_free(session);
   postMessage({ type: "events", ev: raw ? JSON.parse(raw) : [] });
}

self.onmessage = async (event) => {
   const m = event.data;
   try {
      if (m.type === "init") {
         vad = new Uint8Array(m.vad);
         x = await instantiate(m.wasm);
         postMessage({ type: "ready", threads: 1 });
      } else if (m.type === "model") {
         if (!x) throw new Error("Runtime TinyASR belum diinisialisasi.");
         const t = performance.now();
         load(m.file, m.buf);
         postMessage({ type: "loaded", file: m.file, ms: performance.now() - t });
      } else if (m.type === "start") {
         if (S) {
            x.tinyasr_session_free(S);
            S = 0;
         }
         if (!models[m.file]) throw new Error("Model belum dimuat: " + m.file);
         M = models[m.file];
         S = newSession(m.lang);
      } else if (m.type === "audio") {
         if (!S) return;
         const raw = str(withPcm(m.x, (p) => x.tinyasr_session_push(S, p, m.x.length)));
         postMessage({ type: "events", ev: raw ? JSON.parse(raw) : [] });
      } else if (m.type === "stop") {
         finishSession();
         postMessage({ type: "stopped" });
      } else {
         throw new Error("Pesan worker tidak dikenali: " + m.type);
      }
   } catch (err) {
      postMessage({ type: "error", text: String((err && err.stack) || err) });
   }
};
