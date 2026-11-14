#!/usr/bin/env node
// テスト用のダミーllama-server。/health・/v1/models・/v1/completions だけを真似する
const http = require("http");
const fs = require("fs");
const args = process.argv.slice(2);
const opt = (k) => args[args.indexOf(k) + 1];
const port = Number(opt("--port"));
const key = opt("--api-key");
const log = process.env.MOCK_LOG;
const readyAt = Date.now() + 800; // 読み込み中を再現
http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(Date.now() < readyAt ? 503 : 200); return res.end("{}");
  }
  if (req.headers.authorization !== `Bearer ${key}`) { res.writeHead(401); return res.end("{}"); }
  if (req.url === "/v1/models") { res.writeHead(200); return res.end('{"data":[{"id":"plamo-3-translate"}]}'); }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const { prompt } = JSON.parse(body);
    if (log) fs.appendFileSync(log, prompt + "\n");
    const input = prompt.split("<|plamo:tag|>input")[1].split("<|plamo:msg|>")[1].split("<|plamo:tag|>")[0];
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ text: `[訳]${input}<|plamo:tag|>junk` }] }));
  });
}).listen(port, "127.0.0.1");
