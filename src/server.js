// LibreTranslate互換の窓口（自分のPCからの接続だけを受け付ける）。
//   GET  /languages          対応言語の一覧
//   POST /translate          翻訳（要・合言葉）
//   GET  /health             状態の確認
//   GET  /whoami             合言葉の確認（エンジンを起動せずに、登録されたアプリ名を返す）
//   GET  /frontend/settings  LibreTranslate対応ツール向けの基本情報
// PLaMo向けの追加項目（任意）：form, context, glossary, terms
"use strict";

const http = require("http");
const { languageList, toPlamoLang } = require("./langs");
const { looksSecret } = require("./secrets");

const MAX_BODY_BYTES = 256 * 1024;
const MAX_ITEMS = 50;
const MAX_CHARS_PER_ITEM = 5000;
const MAX_TOTAL_CHARS = 20000;
const MAX_CONTEXT_CHARS = 2000;
const MAX_CLIENT_TERMS = 30;
const MAX_PENDING_ITEMS = 300; // 全アプリ合計で、処理待ちにできる原文の件数

function send(res, status, body, extraHeaders = {}) {
  const json = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(json);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("BODY_TOO_LARGE"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// JSON と フォーム形式（application/x-www-form-urlencoded）の両方を受け付ける
function parseParams(req, raw) {
  const type = String(req.headers["content-type"] || "").toLowerCase();
  if (type.includes("application/json")) {
    try {
      const obj = JSON.parse(raw || "{}");
      return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
    } catch {
      throw Object.assign(new Error("INVALID_JSON"), { status: 400 });
    }
  }
  const sp = new URLSearchParams(raw);
  const obj = {};
  for (const key of new Set(sp.keys())) {
    const all = sp.getAll(key);
    obj[key] = all.length > 1 ? all : all[0];
  }
  return obj;
}

function getApiKey(req, params) {
  const auth = String(req.headers.authorization || "");
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return typeof params.api_key === "string" ? params.api_key : "";
}

const ERROR_MESSAGES = {
  PAUSED: "The translation server is paused.",
  QUEUE_FULL: "Too many requests are waiting. Try again later.",
  LLAMA_NOT_FOUND: "llama-server was not found. Check the settings.",
  MODEL_NOT_FOUND: "The model file was not found. Check the settings.",
  LLAMA_START_FAILED: "The translation engine failed to start.",
  ENGINE_START_TIMEOUT: "The translation engine took too long to start.",
  ENGINE_TIMEOUT: "The translation took too long.",
};

function createServer({ port, keys, glossary, engine, stats, getConfig }) {
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  let pendingItems = 0;

  async function handleTranslate(req, res, cors) {
    // 受け付ける形式は JSON とフォーム形式だけ（text/plain などは断る）
    const type = String(req.headers["content-type"] || "").toLowerCase();
    if (!type.startsWith("application/json") && !type.startsWith("application/x-www-form-urlencoded")) {
      return send(res, 415, { error: "Use application/json or application/x-www-form-urlencoded." }, cors);
    }
    // ヘッダーで合言葉が来ていれば、本文を読む前に確かめる
    const headerKey = getApiKey(req, {});
    if (headerKey && !keys.verify(headerKey)) {
      stats.addRejected();
      return send(res, 403, { error: "Invalid API key." }, cors);
    }

    let params;
    try {
      params = parseParams(req, await readBody(req));
    } catch (err) {
      return send(res, err.status || 400, { error: "Invalid request body." }, cors);
    }

    const app = keys.verify(getApiKey(req, params));
    if (!app) {
      stats.addRejected();
      return send(res, 403, { error: "Invalid API key." }, cors);
    }

    // 原文（1件または配列）
    const isArray = Array.isArray(params.q);
    const items = (isArray ? params.q : [params.q]).map((q) => (typeof q === "string" ? q : ""));
    if (items.length === 0 || items.length > MAX_ITEMS || items.every((q) => !q.trim())) {
      return send(res, 400, { error: "Invalid request: missing q parameter." }, cors);
    }
    const total = items.reduce((n, q) => n + q.length, 0);
    if (items.some((q) => q.length > MAX_CHARS_PER_ITEM) || total > MAX_TOTAL_CHARS) {
      return send(res, 400, { error: "Text is too long." }, cors);
    }

    const target = toPlamoLang(params.target);
    if (!target) return send(res, 400, { error: `${params.target} is not supported.` }, cors);
    const source = !params.source || params.source === "auto" ? null : toPlamoLang(params.source);
    const form = target === "ja" && ["polite", "plain"].includes(params.form) ? params.form : null;
    const context = typeof params.context === "string" ? params.context.slice(0, MAX_CONTEXT_CHARS) : "";

    // パスワードやトークンらしき文字列を含む依頼は断る（設定でOFFにできる）。依頼側の用語集も調べる
    const termsText = Array.isArray(params.terms)
      ? params.terms.map((t) => `${t && t.source} ${t && t.target}`).join("\n")
      : "";
    if (getConfig().secretGuard && (items.some(looksSecret) || looksSecret(context) || looksSecret(termsText))) {
      stats.addRejected();
      return send(res, 422, { error: "The text looks like it contains a password or token, so it was not translated." }, cors);
    }

    const useGlossary = params.glossary !== false && params.glossary !== "false";
    const clientTerms = Array.isArray(params.terms)
      ? params.terms
          .filter((t) => t && typeof t.source === "string" && typeof t.target === "string")
          .slice(0, MAX_CLIENT_TERMS)
          .map((t) => ({ source: t.source.slice(0, 200), target: t.target.slice(0, 200) }))
      : [];

    // 処理待ちが多すぎるときは断る（1回の依頼で最大50件あるので、件数で数える）
    if (pendingItems + items.length > MAX_PENDING_ITEMS) {
      return send(res, 429, { error: "Too many requests are waiting. Try again later." }, cors);
    }
    // 依頼元が途中で接続を切ったら、残りは処理しない
    let cancelled = false;
    res.on("close", () => { if (!res.writableFinished) cancelled = true; });
    const isCancelled = () => cancelled;

    pendingItems += items.length;
    let remaining = items.length;
    try {
      const results = [];
      for (const text of items) {
        remaining--;
        pendingItems--;
        if (cancelled) break;
        if (!text.trim()) {
          results.push(text);
          continue;
        }
        // 依頼側の語句を優先し、サーバーの辞書で補う
        const serverTerms = useGlossary ? glossary.match(text, target, source) : [];
        const seen = new Set(clientTerms.map((t) => t.source.toLowerCase()));
        const terms = [...clientTerms, ...serverTerms.filter((t) => !seen.has(t.source.toLowerCase()))];
        results.push(await engine.translate({ text, source, target, form, context, terms, isCancelled }));
      }
      if (cancelled) return;
      stats.addTranslation(app.name, results.length);
      return send(res, 200, { translatedText: isArray ? results : results[0] }, cors);
    } catch (err) {
      if (cancelled) return;
      const status = err.status || 500;
      return send(res, status, { error: ERROR_MESSAGES[err.code] || "Translation failed.", code: err.code }, cors);
    } finally {
      pendingItems -= remaining; // 途中で終わった分を戻す
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { error: "Internal error." });
      else res.destroy();
    });
  });

  async function handle(req, res) {
    // ブラウザ経由の「なりすまし」対策：宛先が自分のPCの名前でなければ断る
    if (!allowedHosts.has(String(req.headers.host || "").toLowerCase())) {
      return send(res, 403, { error: "Forbidden." });
    }

    // 一般のWebサイト（http/https）からの呼び出しは断る。
    // 拡張機能（chrome-extension:// 等）やアプリ本体からの呼び出しだけを受け付ける
    const origin = req.headers.origin;
    let cors = {};
    if (origin !== undefined) {
      if (/^https?:/i.test(origin) || origin === "null") {
        return send(res, 403, { error: "Requests from web pages are not allowed." });
      }
      cors = {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        Vary: "Origin",
      };
    }

    let route;
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      route = `${req.method} ${url.pathname.replace(/\/+$/, "") || "/"}`;
    } catch {
      // 形のおかしなURLは、応答しないまま残さずに断る
      return send(res, 400, { error: "Bad request." }, cors);
    }

    try {
      switch (route) {
        case "OPTIONS /translate":
        case "OPTIONS /languages":
        case "OPTIONS /health":
        case "OPTIONS /whoami":
          res.writeHead(204, cors);
          return res.end();
        case "GET /languages":
          return send(res, 200, languageList(), cors);
        case "GET /health":
          // 合言葉なしで見られるので、最低限の状態だけを返す（詳しい状態は管理画面で見る）
          return send(res, 200, { app: "simple-translate-server", ok: true, paused: engine.status().paused }, cors);
        case "GET /whoami": {
          const app = keys.verify(getApiKey(req, {}));
          if (!app) {
            stats.addRejected();
            return send(res, 403, { error: "Invalid API key." }, cors);
          }
          return send(res, 200, { name: app.name, paused: engine.status().paused }, cors);
        }
        case "GET /frontend/settings":
          return send(res, 200, {
            apiKeys: true,
            keyRequired: true,
            charLimit: MAX_CHARS_PER_ITEM,
            filesTranslation: false,
            suggestions: false,
            supportedFilesFormat: [],
            language: { source: { code: "auto", name: "Auto Detect" }, target: { code: "ja", name: "Japanese" } },
          }, cors);
        case "POST /translate":
          return await handleTranslate(req, res, cors);
        case "POST /detect":
          return send(res, 501, { error: "Language detection is not supported. Use source \"auto\"." }, cors);
        default:
          return send(res, 404, { error: "Not found." }, cors);
      }
    } catch {
      if (!res.headersSent) send(res, 500, { error: "Internal error." }, cors);
    }
  }

  server.headersTimeout = 10_000;
  server.requestTimeout = 300_000;
  return server;
}

// 自分のPC（127.0.0.1）だけで待ち受ける
function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

module.exports = { createServer, listen };
