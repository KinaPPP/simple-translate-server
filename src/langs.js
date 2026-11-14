// PLaMo 3 Translate の対応言語（公式モデルカード記載の53言語）と、
// LibreTranslate形式の言語コードとの対応
"use strict";

const LANGS = [
  ["ja", "Japanese"], ["en", "English"], ["zh-hans", "Chinese (Simplified)"],
  ["zh-hant", "Chinese (Traditional)"], ["ko", "Korean"], ["ar", "Arabic"],
  ["az", "Azerbaijani"], ["be", "Belarusian"], ["bg", "Bulgarian"], ["bn", "Bengali"],
  ["ca", "Catalan"], ["ceb", "Cebuano"], ["de", "German"], ["es", "Spanish"],
  ["et", "Estonian"], ["eu", "Basque"], ["fa", "Persian"], ["fr", "French"],
  ["gu", "Gujarati"], ["he", "Hebrew"], ["hi", "Hindi"], ["hr", "Croatian"],
  ["hu", "Hungarian"], ["hy", "Armenian"], ["id", "Indonesian"], ["it", "Italian"],
  ["jv", "Javanese"], ["ka", "Georgian"], ["kk", "Kazakh"], ["km", "Khmer"],
  ["lt", "Lithuanian"], ["lv", "Latvian"], ["ml", "Malayalam"], ["mr", "Marathi"],
  ["ms", "Malay"], ["my", "Burmese"], ["ne", "Nepali"], ["nl", "Dutch"],
  ["pa", "Punjabi"], ["pl", "Polish"], ["ru", "Russian"], ["si", "Sinhala"],
  ["sk", "Slovak"], ["sl", "Slovenian"], ["sr", "Serbian"], ["sw", "Swahili"],
  ["ta", "Tamil"], ["te", "Telugu"], ["th", "Thai"], ["tl", "Tagalog"],
  ["ur", "Urdu"], ["uz", "Uzbek"], ["vi", "Vietnamese"],
];

const PLAMO_CODES = new Set(LANGS.map(([code]) => code));

// 他の翻訳サービスでよく使われる書き方を、PLaMoの言語コードに読み替える
const ALIASES = {
  zh: "zh-hans", "zh-cn": "zh-hans", "zh-sg": "zh-hans", "zh-hans": "zh-hans",
  zt: "zh-hant", "zh-tw": "zh-hant", "zh-hk": "zh-hant", "zh-hant": "zh-hant",
  iw: "he", in: "id", fil: "tl", nb: null, pt: null,
};

// 言語コードをPLaMoのコードに変換する。対応外なら null
// ※ "constructor" などのプロトタイプ上の名前を拾わないよう、Object.hasOwn で調べる
function toPlamoLang(code) {
  if (typeof code !== "string" || code.length > 20) return null;
  const lower = code.trim().toLowerCase().replace(/_/g, "-");
  if (Object.hasOwn(ALIASES, lower)) return ALIASES[lower];
  if (PLAMO_CODES.has(lower)) return lower;
  const base = lower.split("-")[0];
  if (Object.hasOwn(ALIASES, base)) return ALIASES[base];
  return PLAMO_CODES.has(base) ? base : null;
}

// LibreTranslate の GET /languages と同じ形
function languageList() {
  const codes = LANGS.map(([code]) => code);
  return LANGS.map(([code, name]) => ({ code, name, targets: codes }));
}

module.exports = { LANGS, toPlamoLang, languageList };
