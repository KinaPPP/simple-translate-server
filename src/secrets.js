// パスワードやトークンらしき文字列を含む依頼を見分ける（補助的な守り）。
// すべてを見抜くことはできないので、本来は送る側のアプリが送らないようにする。
"use strict";

// 「パスワードを書いている」書き方
const PHRASE_PATTERNS = [
  // 「password: xxx」「パスワード：xxx」。「Forgot password: reset it here」のように後ろが普通の英単語の文は除く
  /(?:password|passwd|passcode|パスワード|パスコード|暗証番号)\s*[:=：]\s*(?!(?:reset|here|please|is|it|the|a|an|and|or|not|forgot|change|update)\b)\S/i,
  // 「pw: xxx」「pass=xxx」は普通の文にも出てくるので、値の形を絞る
  //   ※「Season pass: 2000 gems」のようなゲームの話を断らないよう、英字と、数字か記号の両方を含む値に限る
  /\b(?:pass|pw|pwd)\s*[:=：]\s*(?=\S*[A-Za-z])(?=\S*[0-9!@#$%^&*])\S{4,}/i,
  // 「パスワードは〇〇」「my password is 〇〇」
  /(?:パスワード|暗証番号)\s*(?:は|わ)\s*[「『"']?[\x21-\x7E]{4,}/,
  /\bpass(?:word|code)?\s+is\s+["'`]?(?=[\x21-\x7E]*[0-9!@#$%^&*])[\x21-\x7E]{4,}/i,
];

// 代表的なサービスのAPIキーやトークンの形（URLの中にあっても見つける）
const TOKEN_PATTERNS = [
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/, // OpenAI
  /\bsk-ant-[A-Za-z0-9_-]{20,}/, // Anthropic
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/, // GitHub
  /\bgithub_pat_[A-Za-z0-9_]{30,}/, // GitHub
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/, // Slack
  /\bAKIA[0-9A-Z]{16}\b/, // AWS
  /\bAIza[0-9A-Za-z_-]{35}\b/, // Google
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, // JWT
  /\b[MN][A-Za-z\d_-]{23,25}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,}/, // Discord
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/, // 秘密鍵
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/, // Stripe
  /\bhf_[A-Za-z0-9]{30,}/, // Hugging Face
  /\bglpat-[A-Za-z0-9_-]{20,}/, // GitLab
  /\b[0-9a-f]{40,}\b/i, // 16進の長いキー（40桁以上）
];

// 英字・数字が混ざった長いランダムな文字列（トークンの可能性が高い）
function hasRandomToken(text) {
  const candidates = text.match(/[A-Za-z0-9+/_=-]{32,}/g) || [];
  return candidates.some((s) => {
    if (/^https?/i.test(s)) return false;
    const lower = (s.match(/[a-z]/g) || []).length;
    const upper = (s.match(/[A-Z]/g) || []).length;
    const digit = (s.match(/[0-9]/g) || []).length;
    // 大文字・小文字・数字がそれぞれ十分に混ざっているものだけを怪しいとみなす
    return lower >= 4 && upper >= 4 && digit >= 4;
  });
}

function looksSecret(text) {
  if (typeof text !== "string" || !text) return false;
  // URLの中身（クエリ等）で誤判定しないよう、URLは除いてから調べる
  // 全角英数字（ＰＡＳＳＷＯＲＤ：など）も見つけられるよう、半角にそろえてから調べる
  const normalized = text.normalize("NFKC");
  // URLの中のトークン（?key=sk-... など）は見逃さないよう、URLの部分も別に調べる
  const urls = normalized.match(/https?:\/\/\S+/g) || [];
  if (urls.some((u) => TOKEN_PATTERNS.some((re) => re.test(u)))) return true;
  const withoutUrls = normalized.replace(/https?:\/\/\S+/g, " ");
  return (
    PHRASE_PATTERNS.some((re) => re.test(withoutUrls)) ||
    TOKEN_PATTERNS.some((re) => re.test(withoutUrls)) ||
    hasRandomToken(withoutUrls)
  );
}

module.exports = { looksSecret };
