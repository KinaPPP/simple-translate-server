# シンプル翻訳サーバー（simple-translate-server）

PFNの翻訳特化AI「PLaMo 3 Translate」を、**自分のPCの中だけ**で動かすための翻訳サーバーです。
タスクトレイに常駐し、他のアプリ（Chrome拡張機能「トランス☆ディスコ」、SNSクライアントなど）から
共通で使える翻訳の窓口を開きます。

- **完全ローカル**：翻訳はPCの中で完結し、外部には何も送りません（アプリの更新確認もしません）
- **LibreTranslate互換**：LibreTranslate に対応したアプリから、接続先を変えるだけで使えます
- **使わない時はほぼ止まる**：翻訳の依頼が来たときだけエンジンを起動し、しばらく使わなければ止めてメモリを空けます
- **合言葉（APIキー）**：アプリごとに発行し、個別に取り消せます
- **専用語句の辞書**：ゲーム名や固有名詞の訳し方を固定できます（翻訳ツール共通の TBX と、CSV・JSON・Markdown で読み込み／書き出し）
- **秘密情報の保護**：原文と訳文は保存しません。パスワードやトークンの代表的な形を含む依頼は断ります

作者：KINA（[KinaPPP](https://github.com/KinaPPP)）

## 使い方

1. インストーラーでインストールし、起動する（タスクトレイに「訳」のアイコンが出ます）
2. 管理画面の「設定」タブで、モデルファイル（`.gguf`）を選ぶ
   - おすすめ：[pfnet/plamo-3-translate-2b-GGUF](https://huggingface.co/pfnet/plamo-3-translate-2b-GGUF) の `plamo-3-translate-2b-Q4_K_M.gguf`（約1.8GB）
   - ダウンロード時に、Hugging Faceへのログインとライセンスへの同意を求められることがあります
3. 「接続アプリ」タブで、使うアプリの名前を入れて合言葉を発行し、アプリ側に設定する
4. 必要なら「辞書」タブで、固有名詞の訳し方を登録する

トレイのアイコンの色：緑＝受付中／青＝翻訳中／灰＝一時停止中／赤＝エラー

### GPUで速くしたい場合

同梱の翻訳エンジン（llama-server）はCPU版です。GPU版を使いたい場合は、
[llama.cpp のリリースページ](https://github.com/ggml-org/llama.cpp/releases) から Vulkan版（AMD・Intel・NVIDIA）や
CUDA版（NVIDIA）をダウンロードし、「設定」タブの「自分で用意したものを使う」で `llama-server.exe` を選んでください。

## 辞書の形式

辞書の1件は「原語・原語の言語・訳語・翻訳先」の4項目です。原語の言語を「自動」、翻訳先を「全言語」にもできます。

| 形式 | 用途 | 中身 |
| --- | --- | --- |
| TBX | 翻訳ツール共通（Weblate・Crowdin など） | TermBase eXchange。読み込みは v2・v3 の両方に対応、書き出しは v2 |
| CSV | 表計算ソフトでまとめて作る | `source,source_lang,target,target_lang`（以前の `source,target,lang` も読めます） |
| JSON | アプリ間のやり取り | `{"terms": [{"source", "sourceLang", "target", "lang"}]}` |
| Markdown | 表で読みやすく | `| 原語 | 原語の言語 | 訳語 | 翻訳先 |` |

- TBXの1項目に3言語以上が並んでいる場合は、その中のすべての組み合わせ（英→日、日→英、英→韓…）を読み込みます
- 原語の言語が「自動」の語句は、TBXに書き出すときに文字の種類から言語を推測します
- ポルトガル語など、PLaMoが対応していない言語の語は読み込みません

## 他のアプリから使う

[docs/API.md](docs/API.md) を見てください。LibreTranslate と同じ形の `POST /translate` に、
原文・翻訳先・合言葉を送るだけです。

```bash
curl -s http://127.0.0.1:5055/translate \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer sts_xxxxxxxx" \
  -d '{"q":"Anyone playing TEKKEN 8 tonight?","source":"auto","target":"ja"}'
```

## 安全のための設計

- 自分のPC（`127.0.0.1`）からの接続だけを受け付けます。家の中の他の機器やインターネットからは使えません
- 一般のWebサイトから、ブラウザ経由でこっそり使われないよう、Webページからの呼び出しは断ります（宛先とOriginを確認）
- 合言葉そのものは保存せず、照合用の値（ハッシュ）と末尾4文字だけを保存します
- 翻訳エンジン（llama-server）も、起動のたびに作る合言葉付きで、自分のPCの空いている番号で動かします
- 記録するのは今日の件数（アプリ別）だけです。原文・訳文はファイルにもログにも残しません
- パスワードやトークンの代表的な形（`password: 〜`、`パスワードは〜`、主要サービスのAPIキーなど）を含む依頼は断ります（設定でOFFにできます）。ただし、すべてを見抜くことはできないので、**送る側のアプリが秘密の内容を送らないこと**が基本です
- 管理画面からはファイルのパスを直接受け付けず、ファイル選択の画面で選んだものだけを保存します。自分で用意した llama-server を選ぶときは、実行してよいか確認します
- 辞書の読み込みは2MBまで、辞書全体は1万件までです（大きなファイルでアプリが固まらないようにするため）

## 更新について

外部と通信しない設計のため、**更新は自動では行われません**。管理画面の設定タブに、同梱の llama-server と Electron の版を表示しています。
llama.cpp や Electron にはセキュリティ修正が定期的に出るので、ときどき[配布ページ](https://github.com/KinaPPP/simple-translate-server)で新しい版がないか確かめてください。
モデルは公式の配布物（[pfnet/plamo-3-translate-2b-GGUF](https://huggingface.co/pfnet/plamo-3-translate-2b-GGUF)）だけを使ってください。出どころの分からない `.gguf` ファイルは、llama-server の脆弱性を突く細工がされている可能性があります。

## 保存場所

`%APPDATA%\simple-translate-server\` に次のファイルを保存します。

| ファイル | 内容 |
| --- | --- |
| `config.json` | 設定 |
| `keys.json` | 接続アプリの名前と、合言葉の照合用の値 |
| `glossary.json` | 辞書 |
| `stats.json` | 今日の件数 |

起動時にこれらのファイルを読み込めなかった場合（Windowsの起動直後に、ほかのソフトがファイルを一時的に開いていた場合など）は、何回か読み直します。それでも読めないときは、ファイルを上書きせずに `○○.broken-日時` という名前で残し、「もう一度読み込む」「新しく始める」「終了」を選ぶ確認を表示します。登録済みの合言葉などが、知らないうちに消えることはありません。

## 開発者向け：ビルド方法（Windows）

1. [Node.js](https://nodejs.org/)（LTS版）を入れる
2. [llama.cpp のリリースページ](https://github.com/ggml-org/llama.cpp/releases) から、名前に `win` `cpu` `x64` が入っているzipをダウンロードし、
   `llama-server.exe` と `.dll` 一式、`LICENSE` を `bin/llama/` に置き、リリース番号を `bin/llama/VERSION.txt` に書く（詳しくは `bin/llama/README.txt`）
3. このフォルダでターミナルを開き、次を実行する

```bash
npm install
npm test          # コア部分の動作確認（ダミーのエンジンで67項目）
npm start         # その場で起動して試す
npm run build     # dist/ にインストーラーを作る
```

`npm start` で動かしている開発版では、「Windowsの起動時に自動で起動」を登録しません（開発版は Electron の本体として動くため、登録すると起動時に Electron の最初の画面だけが開いてしまいます）。自動起動は、インストールした版で設定してください。

## ライセンス

- このアプリ：MIT License（[LICENSE](LICENSE)）
- 翻訳エンジン：[llama.cpp](https://github.com/ggml-org/llama.cpp)（MIT License）
- モデル：PLaMo 3 Translate（Preferred Networks）は同梱しておらず、利用者が各自ダウンロードします。
  モデルの利用には [PLaMoコミュニティライセンス](https://plamo.preferredai.jp/info/plamo-community-license-ja) が適用されます。

Built with PLaMo.
