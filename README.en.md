# HOLO Speech Translator

A Google Chrome extension (Manifest V3) that translates speech from tab audio into live subtitles over videos and live streams.

- **Version:** 2.2.0
- **Interface languages:** English, Indonesian, and Japanese
- **Availability:** release candidate for limited testing

> Bahasa Indonesia: [README.id.md](README.id.md) · 日本語: [README.jp.md](README.jp.md)

## Overview

HOLO Speech Translator captures audio from the active tab, converts it to text using a speech recognition engine, and translates that text into one or two target languages. The result appears as a subtitle overlay on the video page, in the engine window, and in the side panel history.

This document intentionally contains only the technical overview, privacy notes, permissions, and limitations. Step-by-step usage instructions are not included as a separate file.

## Gallery

<p align="center">
  <a href="docs/screenshots/popup.png"><img src="docs/screenshots/popup.png" alt="Extension popup with start listening, language, engine, and STT provider options" width="196" /></a>
  &nbsp;&nbsp;
  <a href="docs/screenshots/live-translation.jpg"><img src="docs/screenshots/live-translation.jpg" alt="Live translated subtitles and original text in the side panel while a video plays" width="445" /></a>
</p>

## Key features

- Live subtitle overlay on web pages with video or live streams.
- Two target languages: a primary translation and an optional secondary translation.
- Subtitle history in the side panel, including copy-all and clear-history actions.
- Mixed-language detection for Latin words inside Japanese, Korean, or Chinese speech.
- Sentence segmentation by punctuation, speech pause, word limit, or manual split.
- Configurable overlay: text size, background, outline, position, and spoken translation (TTS).
- Keyboard shortcut `Alt+Shift+1` to start or stop a session.
- The popup header shows the installed version number and an **Update** button that opens the HOLO Speech Translator update page at https://holoexten.pages.dev/extensions/holo-speech-translator directly when clicked.

### Speech-to-text (STT) engines

| Engine | Notes |
| --- | --- |
| Chrome Web Speech | Built in, no API key, requires Chrome 135 or newer. |
| Deepgram | Real-time WebSocket streaming, supports speaker diarization, requires a Deepgram API key. |
| Groq Whisper | REST API using 5-second audio chunks, requires a Groq API key. |
| TinyASR | Local on-device WebAssembly engine, no API key and no speaker diarization. Nothing is downloaded automatically: in the popup, choose the TinyASR model language below STT provider and click “Download model”. The runtime, VAD, and chosen model are stored in Cache Storage. |

### Translation engines

| Engine | Notes |
| --- | --- |
| Google Translate | Free, no API key; primary path for interim text and fallback for AI translation. |
| MyMemory | Free fallback, no API key. |
| Gemini | Optional, requires your own API key. |
| Groq | Optional, requires your own API key. |
| Cloudflare Workers AI | Optional, requires your own Account ID and API token. |
| DeepL Free | Optional, requires your own API key. |

Interim previews use Google Translate for speed. Optional AI engines are mainly used for final sentences. If an AI key is missing or a provider is rate-limited, translation falls back to the free path.

## Compatibility

- **Google Chrome 135 or newer.** The extension uses `SpeechRecognition.start(track)` to recognize audio from a tab track and uses the Side Panel API.
- Other browsers such as Firefox, Safari, or older Edge versions are not supported.
- Video pages must use `http` or `https` and must be playing audible audio.
- An internet connection is required for translation and cloud-based STT. TinyASR downloads assets only when you choose a model and click “Download model” in the popup: the WebAssembly runtime (~0.9 MB), Silero VAD (~1.9 MB), and one language model (~30–38 MB). Once cached, recognition runs locally without downloading again. The chosen model must match the spoken language.

## Installation for testing

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select this folder.

Public distribution requires publishing through the Chrome Web Store.

## Privacy and data

- **No telemetry, analytics, ads, or project-operated servers.** The extension contacts only the third-party services needed for features selected by the user.
- **Update button** only opens the HOLO website update page (`https://holoexten.pages.dev/extensions/holo-speech-translator`) in a new tab when clicked; the extension makes no GitHub API request and sends no user data, audio, or API keys for this feature.
- **No API keys or personal data are bundled in this package.** API keys entered by the user are stored in `chrome.storage.local` on that device.
- **API keys are not encrypted.** Anyone with access to the browser profile can read them. Do not share a Chrome profile folder containing keys.
- **Tab audio:**
  - With Chrome Web Speech, audio is processed by Chrome speech recognition services.
  - With Deepgram, tab audio is sent directly to Deepgram.
  - With Groq Whisper, 5-second audio chunks are sent directly to Groq.
  - With TinyASR, tab audio is processed on the device and is not sent to a speech service. Nothing is downloaded when selecting TinyASR or starting to listen; the extension downloads the WebAssembly runtime from jsDelivr/GitHub and the VAD and language model from Hugging Face only when you choose a model and click “Download model” in the popup. Those downloads are stored in Cache Storage and contain no audio.
- **Recognized text** is sent to Google Translate, MyMemory, or the selected AI provider for translation.
- **Tab audio is also played back locally** during capture so the video remains audible.
- **Subtitle history and STT status** are stored in `chrome.storage.session` and are not written to separate files.
- **General settings** such as languages, appearance, active engines, and overlay preferences are stored in `chrome.storage.sync`. If Chrome sync is enabled, those settings may sync to the user's Chrome account. API keys are not synced.
- **Files in this folder** contain only extension code, icons, READMEs, and the license file. No screen recordings, logs, databases, or API keys are included.

Each third-party provider's privacy policy applies to data sent to its service.

## Manifest permissions

| Permission | Purpose |
| --- | --- |
| `storage` | Store settings, interface language, theme, and local API keys. |
| `activeTab` | Access the selected video tab when the user starts a session. |
| `scripting` | Inject the subtitle overlay if the content script is not already active on the video tab. |
| `tabCapture` | Capture audio from the video tab. |
| `sidePanel` | Display subtitle history in Chrome's side panel. |

**Host permissions** cover only the service endpoints in use: Google Translate, MyMemory, Gemini, Groq, Cloudflare, DeepL Free/Pro, Deepgram, and jsDelivr, GitHub raw, and Hugging Face for downloading TinyASR components when you click “Download model”. The HOLO update page opens in a regular tab and needs no additional host permission. The extension page CSP allows `'wasm-unsafe-eval'` so the TinyASR WebAssembly can run.

The **content script** runs on every web page matching `<all_urls>` so the overlay can appear on any video site. Internal resources are not exposed through `web_accessible_resources`.

## Folder structure

```text
Live Speech Translator/
├── manifest.json
├── LICENSE                    # MITNC-1.0 license for the source code
├── background/
│   └── background.js          # service worker, session, history, translation proxy
├── content/
│   └── content.js             # subtitle overlay on video pages
├── engine/
│   ├── listener.html
│   ├── listener.css
│   └── listener.js            # engine window: audio, STT, translation queue
├── assets/
│   └── tinyasr/
│       ├── tinyasr-catalog.js # runtime/VAD/model catalog + Cache Storage helpers (popup, background, engine)
│       └── tinyasr-worker.js  # TinyASR WebAssembly worker (single thread)
├── listener/
│   └── modules/
│       ├── ai-stt.js          # Deepgram and Groq Whisper clients
│       ├── tinyasr-stt.js     # local TinyASR STT: reads local/cached assets, 16 kHz audio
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
│   └── panel.js               # side panel subtitle history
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
├── README.md                  # simple overview for the GitHub landing page
├── README.id.md
├── README.en.md
└── README.jp.md
```

## Known limitations

- Primarily intended for **desktop Google Chrome 135+**.
- Free Google Translate uses a public endpoint with no availability guarantee; it may change, rate-limit, or block requests at any time. MyMemory is available as a fallback.
- Deepgram, Groq, Gemini, Cloudflare, and DeepL require keys and quota from the user's own accounts. Provider pricing and terms apply.
- Subtitle accuracy depends on tab audio quality, selected languages, internet connection, and the STT provider.
- API keys are stored without additional encryption in local browser storage.
- This folder does not include an automated test suite. Testing is performed manually in Chrome 135+.

## License

The source code in this folder is licensed under the **MIT + NO CLAUDE License (MITNC-1.0)**. See [LICENSE](LICENSE) for the full text.

MITNC-1.0 is a source-available license, not OSI-approved open source. It grants MIT-style rights to use, copy, modify, merge, publish, distribute, sublicense, and sell the work to everyone except an **Excluded Party**: Anthropic, PBC, its affiliates, and the related persons, crawlers, models, products, and services defined in the license (including Claude and Claude Code). Commercial use, modification, and redistribution remain permitted for all non-excluded parties, provided the copyright notice, permission notice, and No Claude exclusion are retained in copies and derivative works. Any license granted to an Excluded Party is void. The work is provided without warranty; see [LICENSE](LICENSE) for the complete terms.

The MITNC-1.0 license covers the extension source code. The **HOLO** name, the `HOLO.png` logo, and its derivative icons are not part of that license and may not be reused as another project's brand or identity. Third-party services accessed by the extension remain subject to their respective providers' terms.
