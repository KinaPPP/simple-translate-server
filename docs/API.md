# シンプル翻訳サーバー API仕様（他のアプリから使う人向け）

シンプル翻訳サーバーは、**LibreTranslate互換** の翻訳窓口を自分のPCだけで開きます。
LibreTranslate に対応したアプリやライブラリは、接続先を変えるだけでそのまま使えます。
翻訳は PLaMo 3 Translate（PFN）がPCの中だけで行い、外部には何も送信しません。

## 基本

| 項目 | 内容 |
| --- | --- |
| 接続先 | `http://127.0.0.1:5055`（ポートは設定で変更可） |
| 受け付ける相手 | 自分のPCのみ（`127.0.0.1`）。一般のWebサイト（`http://` `https://` のページ）からの呼び出しは断ります |
| 合言葉（APIキー） | 管理画面の「接続アプリ」タブで、アプリごとに発行します（`sts_` で始まる文字列） |
| 文字コード | UTF-8 |

## 翻訳する：`POST /translate`

JSON（`application/json`）またはフォーム形式（`application/x-www-form-urlencoded`）で送ります。

### 送る項目

| 項目 | 必須 | 内容 |
| --- | --- | --- |
| `q` | ○ | 原文。文字列、または文字列の配列（最大50件、1件5,000文字まで、合計20,000文字まで） |
| `target` | ○ | 翻訳先の言語コード（例：`ja`、`en`、`ko`、`zh`） |
| `source` | | 翻訳元の言語コード。省略または `auto` で自動判定 |
| `api_key` | ○ | 合言葉。`Authorization: Bearer <合言葉>` ヘッダーで送っても構いません |
| `format` | | `text`（既定）。LibreTranslate との互換のために受け付けます |

### PLaMo向けの追加項目（任意）

LibreTranslate にはない項目です。送らなくても動きます。

| 項目 | 内容 |
| --- | --- |
| `form` | 日本語に訳すときの文体。`polite`（です・ます調）または `plain`（だ・である調）。`target` が `ja` のときだけ有効 |
| `context` | 前後の文脈（最大2,000文字）。例：直前の発言、スレッドのタイトル。訳の参考にだけ使われ、訳文には含まれません |
| `glossary` | `false` にすると、サーバーの辞書を使いません（既定は `true`） |
| `terms` | この依頼だけで使う用語集。`[{"source": "原語", "target": "訳語"}]`（最大30件）。サーバーの辞書より優先します |

### 例

```http
POST /translate HTTP/1.1
Host: 127.0.0.1:5055
Content-Type: application/json
Authorization: Bearer sts_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx

{"q": "Anyone playing TEKKEN 8 tonight?", "source": "auto", "target": "ja"}
```

```json
{"translatedText": "今夜、鉄拳8やる人いる？"}
```

`q` を配列で送ると、`translatedText` も同じ順番の配列で返ります。

### JavaScript（Node.js・Electronのメインプロセス）の例

```js
const res = await fetch("http://127.0.0.1:5055/translate", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
  body: JSON.stringify({ q: text, source: "auto", target: "ja" }),
});
const data = await res.json();
if (!res.ok) throw new Error(data.error);
console.log(data.translatedText);
```

## エラー

エラーのときは `{"error": "説明"}` が返ります（`code` が付くこともあります）。

| 状態 | 意味 | アプリ側の対応 |
| --- | --- | --- |
| 400 | 原文が空・長すぎる、翻訳先が対応外（例：ポルトガル語 `pt`） | 他の翻訳エンジンに回す |
| 415 | 本文の形式が JSON・フォーム形式以外 | `Content-Type` を見直す |
| 403 | 合言葉が違う・取り消された、またはWebページからの呼び出し | 合言葉の設定を見直す |
| 422 | パスワードやトークンらしき文字列が含まれていたため断った | そのまま訳さずに表示する |
| 429 | 順番待ちが多すぎる（全アプリ合計で原文300件まで） | 少し待ってから送り直す |
| 503 | 一時停止中、またはモデル・llama-serverが見つからない | 他の翻訳エンジンに回す |
| 接続できない | シンプル翻訳サーバーが起動していない | 他の翻訳エンジンに回す |

止まった後の最初の1件は、モデルの読み込みで数秒〜数十秒かかります。タイムアウトは60秒以上にしてください。

## その他の窓口

| 窓口 | 合言葉 | 内容 |
| --- | --- | --- |
| `GET /languages` | 不要 | 対応言語の一覧（53言語、LibreTranslateと同じ形） |
| `GET /health` | 不要 | 起動しているかどうか（`{"app": "simple-translate-server", "ok": true, "paused": false}`） |
| `GET /whoami` | 必要 | 合言葉の確認。エンジンを起動せずに、登録されたアプリ名を返す（`{"name": "...", "paused": false}`）。違えば403。接続テストに使います |
| `GET /frontend/settings` | 不要 | LibreTranslate対応ツール向けの基本情報 |
| `POST /detect` | — | 言語の判定は未対応（501）。`source` に `auto` を指定してください |

## 送る側のアプリにお願いしたいこと

シンプル翻訳サーバーは、パスワードやトークンらしき文字列を見つけたら断りますが、すべてを見抜くことはできません。**何を送るかは、送る側のアプリで決めてください。**

- パスワード欄、ログイン画面、設定画面の入力内容は送らない
- DM・非公開の会話など、外に出したくない内容を送るかどうかは、アプリ側で利用者が選べるようにする
- @メンション、#ハッシュタグ、URL は、そのまま残すよう `terms` で指定するか、送る前に取り除く
- **返ってきた訳文は、信頼できない文字列として扱う**。原文に紛れた指示で、AIが原文と違う内容を出すことがあります。画面に出すときは HTML として解釈させず（`textContent` などで）表示してください
- 422 で断られた原文は、他の翻訳サービスにも送らないでください（トランス☆ディスコはそうしています）

## 言語コード

PLaMo 3 Translate の53言語に対応します。よく使われる書き方は自動で読み替えます。

| 送ったコード | 扱い |
| --- | --- |
| `zh` `zh-CN` `zh-Hans` | 中国語（簡体字） |
| `zt` `zh-TW` `zh-Hant` | 中国語（繁体字） |
| `pt` | 対応外（400） |

モデル：PLaMo 3 Translate（Preferred Networks）— Built with PLaMo。モデルの利用には [PLaMoコミュニティライセンス](https://plamo.preferredai.jp/info/plamo-community-license-ja) が適用されます。
