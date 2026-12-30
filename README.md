<p align="center">
  <img src="icons/icon-128.png" alt="HOLO Speech Translator logo" width="120" />
</p>

<h1 align="center">HOLO Speech Translator</h1>

<p align="center">A Chrome extension that turns speech from tab audio into live subtitles over videos.</p>

## Features

- Live subtitles on video pages and live streams.
- Translation into one or two target languages.
- Speech recognition options: Chrome Web Speech, Deepgram, or Groq Whisper.
- Side panel with subtitle history.
- English and Indonesian interface.

## Installation

### Option 1: Download the release (no Git required)

1. Download the [latest release ZIP](https://github.com/BanCho77/holo-speech-translator/releases/latest) and extract it.
2. Open `chrome://extensions` in Google Chrome 135+.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the extracted folder containing `manifest.json`.

### Option 2: Clone with Git

1. Clone this repository:
   ```bash
   git clone https://github.com/BanCho77/holo-speech-translator.git
   ```
2. Open `chrome://extensions` in Google Chrome 135+.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the `holo-speech-translator` folder.

## Usage

Open a video or live stream with audio, click the extension icon, choose the languages and engines you want, then click **Start listening**.

Free Google Translate requires no API key. Deepgram, Groq Whisper, Gemini, Cloudflare, and DeepL require your own API keys. Keys are stored in local browser storage.

## Documentation

- [Full documentation — English](README.en.md)
- [Dokumentasi lengkap — Bahasa Indonesia](README.id.md)

## License

Code is licensed under the [MIT License](LICENSE). The HOLO name and logo are not covered by that license.
