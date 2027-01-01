# HOLO Speech Translator

タブの音声から発話を取得し、動画やライブ配信の上にリアルタイムの翻訳字幕を表示する Google Chrome 拡張機能（Manifest V3）です。

- **バージョン:** 2.2.0
- **対応インターフェース言語:** 英語、インドネシア語、日本語
- **提供状況:** 限定テスト用のリリース候補

> 他の言語: [English](README.en.md) · [Bahasa Indonesia](README.id.md)

## 概要

HOLO Speech Translator は、アクティブなタブの音声を取得し、音声認識エンジンでテキストに変換して、1つまたは2つの対象言語に翻訳します。結果は動画ページ上の字幕オーバーレイ、エンジンウィンドウ、サイドパネルの履歴に表示されます。

このドキュメントには、技術概要、プライバシーに関する注意、権限、制限事項のみを意図的に記載しています。手順別の使い方は別ファイルとして含まれていません。

## ギャラリー

<p align="center">
  <a href="docs/screenshots/popup.png"><img src="docs/screenshots/popup.png" alt="聞き取り開始、言語、翻訳エンジン、STT プロバイダーの設定を表示した拡張機能のポップアップ" width="196" /></a>
  &nbsp;&nbsp;
  <a href="docs/screenshots/live-translation.jpg"><img src="docs/screenshots/live-translation.jpg" alt="動画再生中にサイドパネルへ表示された翻訳字幕と原文" width="445" /></a>
</p>

## 主な機能

- 動画やライブ配信を再生するウェブページ上のリアルタイム字幕オーバーレイ。
- 2つの対象言語：メイン翻訳と、オプションの第2翻訳。
- サイドパネルの字幕履歴（すべてコピー、履歴の消去を含む）。
- 日本語・韓国語・中国語の発話に含まれるラテン文字の単語を扱う混在言語検出。
- 句読点、発話の間隔、単語数制限、手動分割による文の区切り。
- 設定可能なオーバーレイ：文字サイズ、背景、縁取り、位置、翻訳の音声読み上げ（TTS）。
- セッションの開始／停止用キーボードショートカット `Alt+Shift+1`。
- ポップアップのヘッダーにインストール済みのバージョン番号を表示し、**更新**ボタンを押すと https://holoexten.pages.dev/extensions/holo-speech-translator の HOLO Speech Translator 更新ページを直接開きます。

### 音声認識（STT）エンジン

| エンジン | 備考 |
| --- | --- |
| Chrome Web Speech | 組み込み、API キー不要、Chrome 135 以降が必要。 |
| Deepgram | リアルタイム WebSocket ストリーミング、話者分離に対応、Deepgram API キーが必要。 |
| Groq Whisper | 5秒の音声チャンクを使う REST API、Groq API キーが必要。 |
| TinyASR | デバイス上で動くローカル WebAssembly エンジン。API キー不要、話者分離なし。自動では何もダウンロードされません。ポップアップの STT provider の下で TinyASR モデルの言語を選び、「モデルをダウンロード」をクリックしてください。ランタイム、VAD、選んだモデルは Cache Storage に保存されます。 |

### 翻訳エンジン

| エンジン | 備考 |
| --- | --- |
| Google Translate | 無料、API キー不要。暫定テキストのメイン経路であり、AI 翻訳のフォールバック。 |
| MyMemory | 無料のフォールバック、API キー不要。 |
| Gemini | オプション、ご自身の API キーが必要。 |
| Groq | オプション、ご自身の API キーが必要。 |
| Cloudflare Workers AI | オプション、ご自身の Account ID と API トークンが必要。 |
| DeepL Free | オプション、ご自身の API キーが必要。 |

暫定プレビューは速度のため Google Translate を使用します。オプションの AI エンジンは主に確定した文に使用されます。AI キーが未入力の場合や、プロバイダーがレート制限中の場合、翻訳は無料の経路にフォールバックします。

## 互換性

- **Google Chrome 135 以降。** タブのトラックから音声を認識するために `SpeechRecognition.start(track)` を使用し、Side Panel API を利用します。
- Firefox、Safari、古い Edge などの他のブラウザーは対応していません。
- 動画ページは `http` または `https` を使用し、実際に音声が再生されている必要があります。
- 翻訳およびクラウドベースの STT にはインターネット接続が必要です。TinyASR がアセットをダウンロードするのは、ポップアップでモデルを選び「モデルをダウンロード」をクリックしたときだけです：WebAssembly ランタイム（約 0.9 MB）、Silero VAD（約 1.9 MB）、選んだ言語モデル1つ（約 30〜38 MB）。キャッシュ後は再ダウンロードせずローカルで音声認識します。選んだモデルは話される言語と一致している必要があります。

## テスト用のインストール

1. `chrome://extensions` を開きます。
2. **Developer mode** を有効にします。
3. **Load unpacked** を選択し、このフォルダーを指定します。

公開配布には Chrome Web Store での公開が必要です。

## プライバシーとデータ

- **テレメトリー、分析、広告、プロジェクト運営のサーバーはありません。** 拡張機能は、ユーザーが選択した機能に必要な第三者サービスのみに接続します。
- **更新ボタン**は、クリックしたときに HOLO ウェブサイトの更新ページ（`https://holoexten.pages.dev/extensions/holo-speech-translator`）を新しいタブで開くだけです。この機能のために拡張機能が GitHub API へリクエストを送ったり、ユーザーデータ、音声、API キーを送信したりすることはありません。
- **API キーや個人データはパッケージに含まれていません。** ユーザーが入力した API キーは、そのデバイスの `chrome.storage.local` に保存されます。
- **API キーは暗号化されません。** ブラウザープロファイルにアクセスできる人なら誰でも読み取れます。キーを含む Chrome プロファイルのフォルダーを共有しないでください。
- **タブの音声:**
  - Chrome Web Speech では、音声は Chrome の音声認識サービスで処理されます。
  - Deepgram では、タブの音声が Deepgram に直接送信されます。
  - Groq Whisper では、5秒の音声チャンクが Groq に直接送信されます。
  - TinyASR では、タブの音声はデバイス上で処理され、音声認識サービスには送信されません。TinyASR を選んだときや聞き取りを開始したときには何もダウンロードされません。ポップアップでモデルを選び「モデルをダウンロード」をクリックしたときだけ、WebAssembly ランタイムを jsDelivr/GitHub から、VAD と言語モデルを Hugging Face からダウンロードし、Cache Storage に保存します。ダウンロードに音声は含まれません。
- **認識されたテキスト**は翻訳のため、Google Translate、MyMemory、または選択した AI プロバイダーに送信されます。
- **タブの音声はキャプチャ中にローカルでも再生**され、動画の音声が聞こえたままになります。
- **字幕履歴と STT の状態**は `chrome.storage.session` に保存され、別のファイルには書き込まれません。
- **一般設定**（言語、外観、使用中のエンジン、オーバーレイの設定など）は `chrome.storage.sync` に保存されます。Chrome の同期が有効な場合、これらの設定はユーザーの Chrome アカウントに同期されることがあります。API キーは同期されません。
- **このフォルダー内のファイル**は、拡張機能のコード、アイコン、README、ライセンスファイルのみです。画面録画、ログ、データベース、API キーは含まれていません。

各第三者プロバイダーのプライバシーポリシーは、そのサービスに送信されるデータに適用されます。

## マニフェストの権限

| 権限 | 目的 |
| --- | --- |
| `storage` | 設定、表示言語、テーマ、ローカルの API キーを保存します。 |
| `activeTab` | ユーザーがセッションを開始したとき、選択した動画タブにアクセスします。 |
| `scripting` | 動画タブでコンテンツスクリプトがまだ有効でない場合、字幕オーバーレイを注入します。 |
| `tabCapture` | 動画タブから音声をキャプチャします。 |
| `sidePanel` | Chrome のサイドパネルに字幕履歴を表示します。 |

**Host permissions** は使用するサービスエンドポイントのみを対象とします：Google Translate、MyMemory、Gemini、Groq、Cloudflare、DeepL Free/Pro、Deepgram、および「モデルをダウンロード」をクリックしたときに TinyASR のコンポーネントを取得する jsDelivr、GitHub raw、Hugging Face。HOLO の更新ページは通常のタブで開くため、追加の host permission は必要ありません。TinyASR の WebAssembly を実行できるよう、拡張機能ページの CSP に `'wasm-unsafe-eval'` を許可しています。

**コンテンツスクリプト**は `<all_urls>` に一致するすべてのウェブページで実行され、どの動画サイトでもオーバーレイを表示できるようにします。内部リソースは `web_accessible_resources` で公開されていません。

## フォルダー構成

```text
Live Speech Translator/
├── manifest.json
├── LICENSE                    # ソースコードの MITNC-1.0 ライセンス
├── background/
│   └── background.js          # サービスワーカー、セッション、履歴、翻訳プロキシ
├── content/
│   └── content.js             # 動画ページ上の字幕オーバーレイ
├── engine/
│   ├── listener.html
│   ├── listener.css
│   └── listener.js            # エンジンウィンドウ：音声、STT、翻訳キュー
├── assets/
│   └── tinyasr/
│       ├── tinyasr-catalog.js # ランタイム／VAD／モデルのカタログと Cache Storage ヘルパー（popup・background・engine）
│       └── tinyasr-worker.js  # TinyASR WebAssembly ワーカー（シングルスレッド）
├── listener/
│   └── modules/
│       ├── ai-stt.js          # Deepgram と Groq Whisper のクライアント
│       ├── tinyasr-stt.js     # ローカル TinyASR STT：ローカル／キャッシュ済みアセットを読み込み、16 kHz 音声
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
│   └── panel.js               # サイドパネルの字幕履歴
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
├── README.md                  # GitHub トップページ用の概要
├── README.id.md
├── README.en.md
└── README.jp.md
```

## 既知の制限

- 主に **デスクトップ版 Google Chrome 135+** を対象としています。
- 無料の Google Translate は可用性が保証されない公開エンドポイントを使用しており、予告なく変更、レート制限、リクエストのブロックが行われることがあります。フォールバックとして MyMemory を利用できます。
- Deepgram、Groq、Gemini、Cloudflare、DeepL はユーザー自身のアカウントのキーとクォータが必要です。各プロバイダーの料金と利用規約が適用されます。
- 字幕の精度は、タブの音声品質、選択した言語、インターネット接続、STT プロバイダーによって異なります。
- API キーは追加の暗号化なしでブラウザーのローカルストレージに保存されます。
- このフォルダーには自動テストスイートは含まれていません。テストは Chrome 135+ で手動で行われます。

## ライセンス

このフォルダーのソースコードは **MIT + NO CLAUDE License (MITNC-1.0)** の下でライセンスされています。全文は [LICENSE](LICENSE) をご覧ください。

MITNC-1.0 はソースアベイラブル（source-available）ライセンスであり、OSI 認定のオープンソースライセンスではありません。本ライセンスは、**除外当事者（Excluded Party）** — Anthropic, PBC、その関連会社、およびライセンスで定義される関連する個人、クローラー、モデル、製品、サービス（Claude や Claude Code を含む）— を除くすべての者に対し、MIT と同様の権利（使用、コピー、変更、結合、公開、配布、サブライセンス、販売）を付与します。除外当事者以外の者による商用利用、変更、再配布は、著作権表示、許諾表示、および No Claude の除外条項をコピーおよび派生作品に保持することを条件として引き続き許可されます。除外当事者に付与されたライセンスは無効です。本作品は無保証で提供されます。完全な条件は [LICENSE](LICENSE) をご覧ください。

MITNC-1.0 ライセンスは拡張機能のソースコードに適用されます。**HOLO** の名称、`HOLO.png` ロゴ、およびその派生アイコンはこのライセンスに含まれず、別のプロジェクトのブランドやアイデンティティとして再利用することはできません。拡張機能がアクセスする第三者サービスには、各プロバイダーの利用規約が適用されます。
