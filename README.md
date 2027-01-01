<p align="center">
  <img src="icons/icon-128.png" alt="HOLO Speech Translator logo" width="120" />
</p>

<h1 align="center">HOLO Speech Translator</h1>

<p align="center">A Chrome extension that turns speech from tab audio into live subtitles over videos.</p>

## Gallery

<p align="center">
  <a href="docs/screenshots/popup.png"><img src="docs/screenshots/popup.png" alt="Extension popup with start listening, language, engine, and STT provider options" width="196" /></a>
  &nbsp;&nbsp;
  <a href="docs/screenshots/live-translation.jpg"><img src="docs/screenshots/live-translation.jpg" alt="Live translated subtitles and original text in the side panel while a video plays" width="445" /></a>
</p>

## Features

- Live subtitles on video pages and live streams.
- Translation into one or two target languages.
- Speech recognition options: Chrome Web Speech, Deepgram, or Groq Whisper.
- Side panel with subtitle history.
- English, Indonesian, and Japanese interface.
- Popup header with the installed version number and an **Update** button that opens the HOLO Speech Translator update page at https://holoexten.pages.dev/extensions/holo-speech-translator directly.

## Installation

### Option 1: Download the release (no Git required)

1. Download the [latest release ZIP](https://github.com/BanCho77/holo-speech-translator/releases/latest) and extract it.
2. Open `chrome://extensions` in Google Chrome 135+.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the extracted folder containing `manifest.json`.

## Usage

Open a video or live stream with audio, click the extension icon, choose the languages and engines you want, then click **Start listening**.

Free Google Translate requires no API key. Deepgram, Groq Whisper, Gemini, Cloudflare, and DeepL require your own API keys. Keys are stored in local browser storage.

## Documentation

- [Full documentation — English](README.en.md)
- [Dokumentasi lengkap — Bahasa Indonesia](README.id.md)
- [Dokumentasi lengkap — Bahasa Jepang](README.jp.md)

## License

Code is licensed under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE). It grants MIT-style rights to everyone except Anthropic, PBC and its affiliates, including Claude. The HOLO name and logo are not covered by that license.
