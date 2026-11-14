// 専用語句の辞書。原語・原語の言語・訳語・翻訳先の4項目。
//   sourceLang：原語の言語（空欄なら「自動」＝決めない）
//   lang      ：翻訳先（空欄なら全言語）
// TBX（翻訳ツール共通の形式）・CSV・JSON・Markdownの読み込みと書き出しに対応する。
"use strict";

const { toPlamoLang } = require("./langs");

const MAX_TERMS_PER_REQUEST = 30; // 1回の翻訳でPLaMoに渡す語句の上限
const MAX_FIELD = 200;
const MAX_TOTAL_TERMS = 10000; // 辞書全体の上限（大きすぎるとアプリ全体が重くなるため）
const MAX_TBX_LANGS_PER_ENTRY = 10; // TBXの1項目で使う言語数の上限（組み合わせが爆発しないように）
const MAX_TBX_WORDS_PER_LANG = 5;
const MAX_RAW_TERM = 1000; // TBXの<term>の中身がこれより長いものは語句とみなさない

// 制御文字と、文字の向きを変える書式文字（表示をだます用途に使われる）を取り除く
function stripControl(s) {
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, "");
}

function normLang(raw) {
  const s = String(raw ?? "").trim();
  if (!s || s.toLowerCase() === "auto") return "";
  return toPlamoLang(s); // 対応外なら null
}

function cleanTerm(t) {
  if (!t || typeof t !== "object") return null;
  const source = stripControl(String(t.source ?? "")).trim().slice(0, MAX_FIELD);
  const target = stripControl(String(t.target ?? "")).trim().slice(0, MAX_FIELD);
  if (!source || !target) return null;
  const sourceLang = normLang(t.sourceLang);
  const lang = normLang(t.lang);
  if (sourceLang === null || lang === null) return null;
  return { source, sourceLang, target, lang };
}

function keyOf(t) {
  return `${t.source.toLowerCase()}\u0000${t.sourceLang}\u0000${t.lang}`;
}

// 文字の種類から言語を推測する（「自動」の語句をTBXに書き出すときに使う）
function guessLang(text) {
  const s = String(text);
  if (/[぀-ヿ]/.test(s)) return "ja";
  if (/[가-힣]/.test(s)) return "ko";
  if (/[一-鿿]/.test(s)) return "ja"; // 漢字だけの語は日本語として扱う
  if (/[Ѐ-ӿ]/.test(s)) return "ru";
  if (/[฀-๿]/.test(s)) return "th";
  if (/[؀-ۿ]/.test(s)) return "ar";
  return "en";
}

class Glossary {
  constructor(store) {
    this.store = store; // store.data は [{ source, sourceLang, target, lang }]
    // 以前の形式（原語の言語なし）で保存された語句は「自動」として読み込む
    let changed = false;
    this.store.data = this.store.data
      .map((t) => {
        const c = cleanTerm(t);
        if (c && !("sourceLang" in t)) changed = true;
        return c;
      })
      .filter(Boolean);
    if (changed) this.store.save();
  }

  list() {
    return this.store.data;
  }

  addOrReplace(t) {
    const i = this.store.data.findIndex((x) => keyOf(x) === keyOf(t));
    if (i >= 0) this.store.data[i] = t;
    else this.store.data.push(t);
  }

  // 追加（原語・原語の言語・翻訳先が同じなら上書き）
  upsert(term) {
    const t = cleanTerm(term);
    if (!t) throw new Error("INVALID_TERM");
    const exists = this.store.data.some((x) => keyOf(x) === keyOf(t));
    if (!exists && this.store.data.length >= MAX_TOTAL_TERMS) throw new Error("GLOSSARY_FULL");
    this.addOrReplace(t);
    this.store.save();
    return t;
  }

  remove(index) {
    if (Number.isInteger(index) && index >= 0 && index < this.store.data.length) {
      this.store.data.splice(index, 1);
      this.store.save();
    }
  }

  update(index, term) {
    const t = cleanTerm(term);
    if (!t) throw new Error("INVALID_TERM");
    if (!Number.isInteger(index) || index < 0 || index >= this.store.data.length) throw new Error("NOT_FOUND");
    this.store.data[index] = t;
    this.store.save();
    return t;
  }

  // 原文に含まれていて、翻訳先（と、分かっていれば翻訳元）が合う語句だけを選ぶ。長い語句を優先
  match(text, targetLang, sourceLang = null) {
    const lowerText = text.toLowerCase();
    return this.store.data
      .filter(
        (t) =>
          (!t.lang || t.lang === targetLang) &&
          (!sourceLang || !t.sourceLang || t.sourceLang === sourceLang) &&
          // 原語と翻訳先が同じ言語の語句は、訳す必要がないので渡さない
          t.sourceLang !== targetLang &&
          lowerText.includes(t.source.toLowerCase())
      )
      .sort((a, b) => b.source.length - a.source.length)
      .slice(0, MAX_TERMS_PER_REQUEST);
  }

  // mode: "merge"（追加・同じ語句は上書き） | "replace"（すべて置き換え）
  // 戻り値の truncated が true なら、上限に達したため途中で読み込みを止めた
  import(content, format, mode) {
    const parsed = parse(content, format);
    const data = mode === "replace" ? [] : this.store.data.slice();
    // 同じ語句の上書きを速く見つけるための索引（全件を毎回探すと件数の2乗の時間がかかる）
    const index = new Map(data.map((t, i) => [keyOf(t), i]));
    let imported = 0;
    let skipped = 0;
    let truncated = parsed.truncated === true;
    for (const raw of parsed) {
      const t = cleanTerm(raw);
      if (!t) { skipped++; continue; }
      const key = keyOf(t);
      if (index.has(key)) {
        data[index.get(key)] = t;
      } else {
        if (data.length >= MAX_TOTAL_TERMS) { truncated = true; break; }
        index.set(key, data.length);
        data.push(t);
      }
      imported++;
    }
    this.store.data = data;
    this.store.save();
    return { imported, skipped, truncated };
  }

  export(format) {
    return serialize(this.store.data, format);
  }
}

// ---------- 表形式（CSV・Markdown）の見出し ----------

const HEADER_ALIASES = {
  source: "source", 原語: "source", from: "source", term: "source",
  source_lang: "sourceLang", sourcelang: "sourceLang", 原語の言語: "sourceLang",
  target: "target", 訳語: "target", to: "target", translation: "target",
  lang: "lang", target_lang: "lang", targetlang: "lang", 翻訳先: "lang", language: "lang",
};

function rowsToTerms(rows) {
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => {
    const k = String(h).trim();
    return HEADER_ALIASES[k.toLowerCase()] || HEADER_ALIASES[k];
  });
  const hasHeader = header.includes("source") && header.includes("target");
  // 見出しが無い場合は「原語,訳語,翻訳先」の並びとみなす（以前の形式）
  const cols = hasHeader ? header : ["source", "target", "lang"];
  const body = hasHeader ? rows.slice(1) : rows;
  return body
    .filter((r) => r.some((c) => String(c).trim()))
    .map((r) => {
      const t = {};
      cols.forEach((c, i) => { if (c) t[c] = r[i] ?? ""; });
      return t;
    });
}

// RFC 4180 に沿ったCSVの読み込み（引用符・改行入りの値に対応）
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function csvCell(v) {
  const s = String(v ?? "");
  // 表計算ソフトで数式として実行されないよう、先頭の記号を無害化する
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function parseMarkdown(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    // 区切り行（| --- | --- |）は読み飛ばす
    if (/^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(trimmed)) continue;
    const inner = trimmed.replace(/^\|/, "").replace(/\|$/, "");
    const cells = inner.split(/(?<!\\)\|/).map((c) => mdUnescape(c.trim().replace(/\\\|/g, "|")));
    rows.push(cells);
  }
  return rows;
}

// HTMLを表示するMarkdownビューアーで開いても、タグとして動かないようにする
function mdCell(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function mdUnescape(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

// ---------- TBX（TermBase eXchange） ----------
// 読み込み：TBX v2（martif / termEntry / langSet / tig・ntig）と
//           TBX v3（tbx / conceptEntry / langSec / termSec）の両方に対応する。
// 書き出し：多くのツールが読める TBX v2（TBX-Basic 相当）で書き出す。

const XML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

// 外部エンティティは展開しない（基本の5つと数値参照だけを戻す）
function decodeXml(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, c) => c.replace(/&/g, "&amp;").replace(/</g, "&lt;"))
    .replace(/<[^>]+>/g, "") // term の中の書式タグ（hi など）は外す
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_m, e) => {
      if (e[0] === "#") {
        const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      }
      return XML_ENTITIES[e.toLowerCase()];
    })
    .trim();
}

function encodeXml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function attrLang(attrs) {
  const m = /(?:xml:)?lang\s*=\s*["']([^"']+)["']/i.exec(attrs);
  return m ? m[1] : "";
}

// 開始タグ（名前のどれか）を from 以降で探す。見つかれば { name, attrs, bodyStart }
function findOpenTag(text, names, from, limit = text.length) {
  let best = null;
  for (const name of names) {
    let pos = from;
    while (pos < limit) {
      const i = text.indexOf(`<${name}`, pos);
      if (i === -1 || i >= limit) break;
      const after = text[i + name.length + 1];
      // <termEntryX> のような別の名前を除く
      if (after === ">" || after === " " || after === "\t" || after === "\n" || after === "\r" || after === "/") {
        if (!best || i < best.index) best = { name, index: i };
        break;
      }
      pos = i + 1;
    }
  }
  if (!best) return null;
  const close = text.indexOf(">", best.index);
  if (close === -1 || close >= limit) return null;
  const attrs = text.slice(best.index + best.name.length + 1, close);
  if (attrs.endsWith("/")) return { name: best.name, attrs, bodyStart: close + 1, selfClosing: true };
  return { name: best.name, attrs, bodyStart: close + 1 };
}

// 要素を順に取り出す。閉じタグが見つからなければ、そこで打ち切る（先頭から何度も探し直さない）
function* elements(text, names, from = 0, limit = text.length) {
  let pos = from;
  while (pos < limit) {
    const open = findOpenTag(text, names, pos, limit);
    if (!open) return;
    if (open.selfClosing) { pos = open.bodyStart; continue; }
    const end = text.indexOf(`</${open.name}>`, open.bodyStart);
    if (end === -1 || end > limit) return;
    yield { attrs: open.attrs, start: open.bodyStart, end };
    pos = end + open.name.length + 3;
  }
}

// XMLのコメントを取り除く（コメントの中の語句は読み込まない）
function removeComments(text) {
  let out = "";
  let pos = 0;
  while (true) {
    const i = text.indexOf("<!--", pos);
    if (i === -1) return out + text.slice(pos);
    out += text.slice(pos, i);
    const j = text.indexOf("-->", i + 4);
    if (j === -1) return out;
    pos = j + 3;
  }
}

function parseTbx(raw) {
  if (/<!ENTITY/i.test(raw)) throw new Error("TBX_ENTITY_NOT_ALLOWED");
  const text = removeComments(raw);
  const terms = [];
  for (const entry of elements(text, ["termEntry", "conceptEntry"])) {
    // 言語ごとの語（最初の語を代表として使う）
    const byLang = [];
    for (const ls of elements(text, ["langSet", "langSec"], entry.start, entry.end)) {
      if (byLang.length >= MAX_TBX_LANGS_PER_ENTRY) break;
      const lang = toPlamoLang(attrLang(ls.attrs));
      if (!lang) continue; // PLaMo対応外の言語（ポルトガル語など）は飛ばす
      const words = [];
      for (const tm of elements(text, ["term"], ls.start, ls.end)) {
        if (words.length >= MAX_TBX_WORDS_PER_LANG) break;
        if (tm.end - tm.start > MAX_RAW_TERM) continue;
        const w = decodeXml(text.slice(tm.start, tm.end));
        if (w) words.push(w);
      }
      if (words.length) byLang.push({ lang, words });
    }
    // 1つの項目に並ぶ言語の、すべての組み合わせを辞書に入れる（英→日、日→英 など）
    for (const to of byLang) {
      for (const from of byLang) {
        if (from === to) continue;
        for (const word of from.words) {
          if (terms.length >= MAX_TOTAL_TERMS) {
            terms.truncated = true;
            return terms;
          }
          terms.push({ source: word, sourceLang: from.lang, target: to.words[0], lang: to.lang });
        }
      }
    }
  }
  return terms;
}

// PLaMoの言語コード → TBXで使う書き方（BCP 47）
function tbxLang(code) {
  if (code === "zh-hans") return "zh-Hans";
  if (code === "zh-hant") return "zh-Hant";
  return code;
}

function serializeTbx(terms) {
  const sourceLangs = terms.map((t) => t.sourceLang || guessLang(t.source));
  const mainLang = sourceLangs[0] || "en";
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<martif type="TBX" xml:lang="${tbxLang(mainLang)}">`,
    "  <martifHeader>",
    "    <fileDesc>",
    "      <sourceDesc><p>シンプル翻訳サーバー（simple-translate-server）の辞書</p></sourceDesc>",
    "    </fileDesc>",
    "  </martifHeader>",
    "  <text>",
    "    <body>",
  ];
  terms.forEach((t, i) => {
    const from = sourceLangs[i];
    let to = t.lang || guessLang(t.target);
    // 原語と同じ言語と推測された場合でも、別の言語として書き出せるようにする
    if (to === from) to = from === "en" ? "ja" : "en";
    lines.push(
      `      <termEntry id="t${i + 1}">`,
      `        <langSet xml:lang="${tbxLang(from)}"><tig><term>${encodeXml(t.source)}</term></tig></langSet>`,
      `        <langSet xml:lang="${tbxLang(to)}"><tig><term>${encodeXml(t.target)}</term></tig></langSet>`,
      "      </termEntry>"
    );
  });
  lines.push("    </body>", "  </text>", "</martif>");
  return lines.join("\n") + "\n";
}

// ---------- 形式ごとの読み書き ----------

function parse(content, format) {
  const text = String(content || "").replace(/^﻿/, ""); // BOMを除く
  if (format === "json") {
    const data = JSON.parse(text);
    const terms = Array.isArray(data) ? data : data.terms;
    if (!Array.isArray(terms)) throw new Error("INVALID_JSON");
    return terms;
  }
  if (format === "md") return rowsToTerms(parseMarkdown(text));
  if (format === "csv") {
    // 書き出し時に数式対策で付けた先頭の「'」を外して読み込む
    const rows = parseCsv(text).map((r) => r.map((c) => (/^'[=+\-@\t\r]/.test(c) ? c.slice(1) : c)));
    return rowsToTerms(rows);
  }
  if (format === "tbx") return parseTbx(text);
  throw new Error("UNKNOWN_FORMAT");
}

function serialize(terms, format) {
  if (format === "json") {
    return JSON.stringify({ app: "simple-translate-server", version: 2, terms }, null, 2) + "\n";
  }
  if (format === "md") {
    const lines = ["| 原語 | 原語の言語 | 訳語 | 翻訳先 |", "| --- | --- | --- | --- |"];
    for (const t of terms) {
      lines.push(`| ${mdCell(t.source)} | ${mdCell(t.sourceLang)} | ${mdCell(t.target)} | ${mdCell(t.lang)} |`);
    }
    return lines.join("\n") + "\n";
  }
  if (format === "csv") {
    const lines = ["source,source_lang,target,target_lang"];
    for (const t of terms) lines.push([t.source, t.sourceLang, t.target, t.lang].map(csvCell).join(","));
    // Excelで文字化けしないよう、BOM付きUTF-8にする
    return "﻿" + lines.join("\r\n") + "\r\n";
  }
  if (format === "tbx") return serializeTbx(terms);
  throw new Error("UNKNOWN_FORMAT");
}

module.exports = { Glossary, parse, serialize, guessLang };
