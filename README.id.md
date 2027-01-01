# HOLO Speech Translator

Ekstensi Google Chrome (Manifest V3) untuk menerjemahkan ucapan dari audio tab secara langsung menjadi subtitle di atas video atau siaran langsung.

- **Versi:** 2.2.0
- **Bahasa antarmuka:** Indonesia, Inggris, dan Jepang
- **Ketersediaan:** kandidat rilis untuk pengujian terbatas

> English version: [README.en.md](README.en.md) · Versi Jepang: [README.jp.md](README.jp.md)

## Ringkasan

HOLO Speech Translator menangkap audio dari tab aktif, mengubahnya menjadi teks dengan mesin pengenalan suara, lalu menerjemahkan teks tersebut ke satu atau dua bahasa target. Hasilnya tampil sebagai overlay subtitle di halaman video, jendela mesin, dan riwayat di panel samping.

Dokumen ini sengaja hanya memuat ringkasan teknis, privasi, izin, dan batasan. Panduan penggunaan langkah-demi-langkah tidak disertakan sebagai berkas terpisah.

## Galeri

<p align="center">
  <a href="docs/screenshots/popup.png"><img src="docs/screenshots/popup.png" alt="Popup ekstensi dengan tombol mulai mendengarkan, pilihan bahasa, mesin terjemahan, dan penyedia STT" width="196" /></a>
  &nbsp;&nbsp;
  <a href="docs/screenshots/live-translation.jpg"><img src="docs/screenshots/live-translation.jpg" alt="Subtitle terjemahan langsung dan teks asli di panel samping saat video diputar" width="445" /></a>
</p>

## Fitur utama

- Overlay subtitle langsung di halaman web yang mendukung video atau siaran langsung.
- Dua bahasa target: terjemahan utama dan terjemahan sekunder opsional.
- Riwayat subtitle di panel samping, termasuk salin semua dan bersihkan riwayat.
- Deteksi bahasa campuran untuk teks Latin di dalam ucapan Jepang, Korea, atau Tionghoa.
- Pemecahan kalimat otomatis berdasarkan tanda baca, jeda bicara, batas kata, atau pemisahan manual.
- Tampilan overlay yang dapat diatur: ukuran teks, latar, garis luar, posisi, dan pembacaan terjemahan dengan suara (TTS).
- Pintasan keyboard `Alt+Shift+1` untuk memulai atau menghentikan sesi.
- Header popup menampilkan nomor versi terpasang dan tombol **Update** yang langsung membuka halaman update HOLO Speech Translator di https://holoexten.pages.dev/extensions/holo-speech-translator saat diklik.

### Mesin pengenalan suara (STT)

| Mesin | Keterangan |
| --- | --- |
| Chrome Web Speech | Bawaan, tanpa kunci API, membutuhkan Chrome 135 atau lebih baru. |
| Deepgram | WebSocket waktu nyata, mendukung pelabelan pembicara (diarisasi), membutuhkan kunci API Deepgram. |
| Groq Whisper | REST API dengan potongan audio 5 detik, membutuhkan kunci API Groq. |
| TinyASR | Lokal di perangkat melalui WebAssembly, tanpa kunci API dan tanpa diarisasi pembicara. Tidak ada unduhan otomatis: di popup, pilih bahasa model TinyASR di bawah STT provider lalu klik “Unduh model”. Runtime, VAD, dan model yang dipilih disimpan di Cache Storage. |

### Mesin terjemahan

| Mesin | Keterangan |
| --- | --- |
| Google Translate | Gratis tanpa kunci API, dipakai sebagai jalur utama untuk teks sementara dan cadangan terjemahan AI. |
| MyMemory | Cadangan gratis tanpa kunci API. |
| Gemini | Opsional, membutuhkan kunci API sendiri. |
| Groq | Opsional, membutuhkan kunci API sendiri. |
| Cloudflare Workers AI | Opsional, membutuhkan Account ID dan token API sendiri. |
| DeepL Free | Opsional, membutuhkan kunci API sendiri. |

Pratinjau teks sementara menggunakan Google Translate agar cepat. Mesin AI opsional terutama dipakai untuk kalimat final. Jika kunci AI belum diisi atau sedang dibatasi, terjemahan kembali ke jalur gratis.

## Kompatibilitas

- **Google Chrome 135 atau lebih baru.** Ekstensi memakai `SpeechRecognition.start(track)` untuk mengenali audio dari track tab dan Side Panel API.
- Browser lain seperti Firefox, Safari, atau Edge versi lama tidak didukung.
- Halaman video harus memakai protokol `http` atau `https` dan benar-benar memutar suara.
- Koneksi internet diperlukan untuk penerjemahan dan untuk STT berbasis cloud. TinyASR hanya mengunduh aset saat Anda memilih model dan menekan “Unduh model” di popup: runtime WebAssembly (±0,9 MB), VAD Silero (±1,9 MB), dan satu model bahasa pilihan (±30–38 MB). Setelah tersimpan di cache, pengenalan suara berjalan lokal tanpa mengunduh ulang. Model yang dipilih harus sesuai dengan bahasa yang diucapkan.

## Pemasangan untuk pengujian

1. Buka `chrome://extensions`.
2. Aktifkan **Developer mode**.
3. Pilih **Load unpacked**, lalu arahkan ke folder ini.

Untuk distribusi publik, ekstensi perlu dipublikasikan melalui Chrome Web Store.

## Privasi dan data

- **Tidak ada telemetri, analitik, iklan, atau server milik proyek ini.** Kode ekstensi hanya menghubungi layanan pihak ketiga yang diperlukan untuk fitur yang dipilih pengguna.
- **Tombol Update** hanya membuka halaman update di situs HOLO (`https://holoexten.pages.dev/extensions/holo-speech-translator`) di tab baru saat Anda menekannya; ekstensi tidak mengirim permintaan ke GitHub API dan tidak mengirim data pengguna, audio, atau kunci API untuk fitur ini.
- **Tidak ada kunci API atau data pribadi yang ditanam di dalam paket.** Kunci API yang dimasukkan pengguna disimpan di `chrome.storage.local` pada perangkat tersebut.
- **Kunci API tidak dienkripsi.** Siapa pun yang memiliki akses ke profil browser dapat membacanya. Jangan membagikan folder profil Chrome yang berisi kunci.
- **Audio tab:**
  - Dengan Chrome Web Speech, audio diproses oleh layanan pengenalan suara Chrome.
  - Dengan Deepgram, audio tab dikirim langsung ke Deepgram.
  - Dengan Groq Whisper, potongan audio 5 detik dikirim langsung ke Groq.
  - Dengan TinyASR, audio tab diproses di perangkat dan tidak dikirim ke layanan STT. Tidak ada aset yang diunduh saat memilih TinyASR atau saat mulai mendengarkan; ekstensi baru mengunduh runtime WebAssembly dari jsDelivr/GitHub serta VAD dan model bahasa dari Hugging Face ketika Anda memilih model dan menekan “Unduh model” di popup. Unduhan itu disimpan di Cache Storage dan tidak menyertakan audio.
- **Teks yang dikenali** dikirim ke Google Translate, MyMemory, atau penyedia AI yang dipilih untuk diterjemahkan.
- **Audio tab juga diputar kembali secara lokal** selama penangkapan agar suara video tetap terdengar.
- **Riwayat subtitle dan status STT** disimpan di `chrome.storage.session` dan tidak ditulis ke berkas terpisah.
- **Pengaturan umum** seperti bahasa, tampilan, mesin aktif, dan preferensi overlay disimpan di `chrome.storage.sync`. Jika sinkronisasi Chrome aktif, pengaturan tersebut dapat tersinkron ke akun Chrome pengguna. Kunci API tidak ikut disinkronkan.
- **Berkas di folder ini** hanya berisi kode ekstensi, ikon, README, dan berkas lisensi. Tidak ada rekaman layar, log, basis data, atau kunci API yang disertakan.

Kebijakan privasi masing-masing penyedia pihak ketiga tetap berlaku atas data yang dikirim ke layanan mereka.

## Izin manifest

| Izin | Alasan |
| --- | --- |
| `storage` | Menyimpan pengaturan, bahasa antarmuka, tema, dan kunci API lokal. |
| `activeTab` | Mengakses tab video yang dipilih pengguna saat memulai sesi. |
| `scripting` | Menyiapkan overlay subtitle bila content script belum aktif di tab video. |
| `tabCapture` | Mengambil audio dari tab video. |
| `sidePanel` | Menampilkan riwayat subtitle di panel samping Chrome. |

**Host permission** hanya mencakup endpoint layanan yang digunakan: Google Translate, MyMemory, Gemini, Groq, Cloudflare, DeepL Free/Pro, Deepgram, serta jsDelivr, GitHub raw, dan Hugging Face untuk mengunduh komponen TinyASR saat Anda menekan “Unduh model”. Halaman update HOLO dibuka di tab biasa sehingga tidak memerlukan host permission tambahan. CSP halaman ekstensi mengizinkan `'wasm-unsafe-eval'` agar WebAssembly TinyASR dapat dijalankan.

**Content script** berjalan di semua halaman web yang cocok dengan `<all_urls>` agar overlay dapat ditampilkan di situs video mana pun. Resource internal tidak diekspos melalui `web_accessible_resources`.

## Struktur folder

```text
Live Speech Translator/
├── manifest.json
├── LICENSE                    # lisensi MITNC-1.0 untuk kode sumber
├── background/
│   └── background.js          # service worker, sesi, riwayat, proxy terjemahan
├── content/
│   └── content.js             # overlay subtitle di halaman video
├── engine/
│   ├── listener.html
│   ├── listener.css
│   └── listener.js            # jendela mesin: audio, STT, antrean terjemahan
├── assets/
│   └── tinyasr/
│       ├── tinyasr-catalog.js # katalog runtime/VAD/model + util Cache Storage (popup, background, engine)
│       └── tinyasr-worker.js  # worker WebAssembly TinyASR (satu thread)
├── listener/
│   └── modules/
│       ├── ai-stt.js          # klien Deepgram dan Groq Whisper
│       ├── tinyasr-stt.js     # STT lokal TinyASR: baca aset lokal/cache, audio 16 kHz
│       ├── audio-capture.js
│       ├── mixed-language.js
│       ├── recognition.js
│       └── sentence-segmenter.js
├── popup/
│   ├── popup.html
│   ├── popup.css
│   ├── popup.js
│   └── components/popup-shell.js
├── panel/
│   ├── panel.html
│   ├── panel.css
│   └── panel.js               # panel samping riwayat subtitle
├── help/
│   ├── help.html
│   ├── help.css
│   └── help.js
├── i18n/
│   ├── common.js
│   ├── en/
│   ├── id/
│   └── ja/
├── icons/
│   ├── icon-16.png
│   ├── icon-32.png
│   └── icon-128.png
├── _locales/
│   ├── en/messages.json
│   ├── id/messages.json
│   └── ja/messages.json
├── docs/
│   └── screenshots/
│       ├── live-translation.jpg
│       └── popup.png
├── README.md                  # ringkasan untuk halaman GitHub
├── README.id.md
├── README.en.md
└── README.jp.md
```

## Batasan yang perlu diketahui

- Terutama ditujukan untuk **Google Chrome 135+** di desktop.
- Google Translate gratis memakai endpoint publik yang tidak memiliki jaminan ketersediaan; endpoint tersebut dapat berubah, membatasi permintaan, atau memblokir akses sewaktu-waktu. MyMemory tersedia sebagai cadangan.
- Deepgram, Groq, Gemini, Cloudflare, dan DeepL memerlukan kunci serta kuota dari akun pengguna masing-masing. Biaya dan ketentuan layanan mengikuti penyedia.
- Akurasi subtitle bergantung pada kualitas audio tab, bahasa yang dipilih, koneksi internet, dan penyedia STT.
- Kunci API disimpan tanpa enkripsi tambahan di penyimpanan lokal browser.
- Folder ini tidak menyertakan rangkaian pengujian otomatis. Pengujian dilakukan secara manual di Chrome 135+.

## Lisensi

Kode sumber di folder ini dilisensikan di bawah **MIT + NO CLAUDE License (MITNC-1.0)**. Lihat berkas [LICENSE](LICENSE) untuk teks lengkapnya.

MITNC-1.0 adalah lisensi source-available, bukan open source resmi OSI. Lisensi ini memberikan hak bergaya MIT untuk menggunakan, menyalin, memodifikasi, menggabungkan, menerbitkan, mendistribusikan, mensublisensikan, dan menjual karya kepada semua pihak kecuali **Excluded Party**: Anthropic, PBC, afiliasinya, serta orang, crawler, model, produk, dan layanan terkait yang didefinisikan dalam lisensi (termasuk Claude dan Claude Code). Penggunaan komersial, modifikasi, dan redistribusi tetap diizinkan bagi semua pihak yang tidak dikecualikan, dengan syarat pemberitahuan hak cipta, pemberitahuan izin, dan pengecualian No Claude tetap disertakan dalam salinan dan karya turunan. Lisensi apa pun yang diberikan kepada Excluded Party batal demi hukum. Karya disediakan tanpa jaminan; lihat [LICENSE](LICENSE) untuk ketentuan selengkapnya.

Lisensi MITNC-1.0 mencakup kode sumber ekstensi. Nama **HOLO**, logo `HOLO.png`, dan ikon turunannya bukan bagian dari lisensi tersebut dan tidak boleh dipakai ulang sebagai merek atau identitas proyek lain. Layanan pihak ketiga yang diakses ekstensi ini tetap mengikuti syarat dan ketentuan masing-masing penyedia.
