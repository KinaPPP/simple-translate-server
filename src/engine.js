// 翻訳エンジン（llama-server + PLaMo 3 Translate）の管理。
// ・依頼が来たときだけ起動し、一定時間使われなければ止める（待機中はメモリを使わない）
// ・依頼は1件ずつ順番に処理する
// ・llama-server は自分のPC（127.0.0.1）の空きポートで、毎回作る合言葉付きで起動する
"use strict";

const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const net = require("net");
const { EventEmitter } = require("events");

const STOP_TOKENS = ["<|plamo:tag|>", "<|plamo:bos|>"];
const MODEL_ALIAS = "plamo-3-translate";
const STARTUP_TIMEOUT_MS = 180_000; // 初回のモデル読み込みは遅いPCだと時間がかかる
const REQUEST_TIMEOUT_MS = 120_000;
const MAX_QUEUE = 200;

// 原文に制御用の記号列が紛れていても書式が壊れないよう無害化する
function sanitize(text) {
  return String(text).replace(/<\|plamo:/g, "<​|plamo:");
}

// PFML3形式のプロンプト（順序：dataset → context → glossary → input → output）
function buildPrompt({ text, source, target, form, context, terms }) {
  let p = "<|plamo:tag|>dataset<|plamo:msg|>translation";
  if (context) p += `<|plamo:tag|>context<|plamo:msg|>${sanitize(context)}`;
  if (terms && terms.length) {
    p += "<|plamo:tag|>glossary";
    for (const t of terms) p += `<|plamo:index|>${sanitize(t.source)}<|plamo:item|>${sanitize(t.target)}`;
  }
  p += "<|plamo:tag|>input";
  if (source) p += `<|plamo:key|>lang<|plamo:val|>${source}`;
  p += `<|plamo:msg|>${sanitize(text)}`;
  p += `<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>${target}`;
  if (form) p += `<|plamo:key|>form<|plamo:val|>${form}`;
  p += "<|plamo:msg|>";
  return p;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class EngineError extends Error {
  constructor(code, status = 500) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

class Engine extends EventEmitter {
  // getConfig() は { llamaPath, modelPath, idleMinutes, ctxSize } を返す関数
  constructor(getConfig) {
    super();
    this.getConfig = getConfig;
    this.child = null;
    this.port = null;
    this.secret = null;
    this.state = "stopped"; // stopped | starting | ready | error
    this.lastError = null;
    this.paused = false;
    this.busy = false;
    this.queue = [];
    this.idleTimer = null;
    this.startPromise = null;
  }

  status() {
    return {
      state: this.state,
      paused: this.paused,
      busy: this.busy,
      queued: this.queue.length,
      lastError: this.lastError,
    };
  }

  setState(state, error = null) {
    this.state = state;
    if (error !== undefined) this.lastError = error;
    this.emit("status", this.status());
  }

  setPaused(paused) {
    this.paused = paused;
    if (paused) {
      // 一時停止したら、待っている依頼は断り、エンジンも止めてメモリを空ける
      for (const job of this.queue.splice(0)) job.reject(new EngineError("PAUSED", 503));
      if (!this.busy) this.stop();
    }
    this.emit("status", this.status());
  }

  // 依頼を受け付ける。順番待ちの末尾に積み、1件ずつ処理する
  translate(params) {
    if (this.paused) return Promise.reject(new EngineError("PAUSED", 503));
    if (this.queue.length >= MAX_QUEUE) return Promise.reject(new EngineError("QUEUE_FULL", 429));
    return new Promise((resolve, reject) => {
      this.queue.push({ params, resolve, reject });
      this.emit("status", this.status());
      this.pump();
    });
  }

  async pump() {
    if (this.busy) return;
    const job = this.queue.shift();
    if (!job) return;
    // 依頼元が接続を切っていたら、処理せずに次へ（無駄にCPUを使わない）
    if (job.params.isCancelled?.()) {
      job.reject(new EngineError("CANCELLED", 499));
      this.emit("status", this.status());
      if (this.queue.length) this.pump();
      else this.armIdle();
      return;
    }
    this.busy = true;
    this.clearIdle();
    this.emit("status", this.status());
    try {
      await this.ensureStarted();
      job.resolve(await this.complete(job.params));
    } catch (err) {
      // 内部の例外メッセージ（応答の一部を含みうる）は外に出さず、決まったコードにする
      job.reject(err instanceof EngineError ? err : new EngineError("ENGINE_ERROR"));
    } finally {
      this.busy = false;
      this.emit("status", this.status());
      if (this.queue.length) this.pump();
      else this.armIdle();
    }
  }

  clearIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  // 最後の依頼から一定時間たったら止める
  armIdle() {
    this.clearIdle();
    const minutes = Math.max(0.05, Number(this.getConfig().idleMinutes) || 10); // 画面では1〜120分で設定
    this.idleTimer = setTimeout(() => {
      if (!this.busy && this.queue.length === 0) this.stop();
    }, minutes * 60_000);
    this.idleTimer.unref?.();
  }

  ensureStarted() {
    if (this.state === "ready" && this.child) return Promise.resolve();
    if (!this.startPromise) {
      this.startPromise = this.start().finally(() => { this.startPromise = null; });
    }
    return this.startPromise;
  }

  async start() {
    const { llamaPath, modelPath, ctxSize } = this.getConfig();
    if (!llamaPath || !fs.existsSync(llamaPath)) {
      this.setState("error", "LLAMA_NOT_FOUND");
      throw new EngineError("LLAMA_NOT_FOUND", 503);
    }
    if (!modelPath || !fs.existsSync(modelPath)) {
      this.setState("error", "MODEL_NOT_FOUND");
      throw new EngineError("MODEL_NOT_FOUND", 503);
    }

    this.setState("starting", null);
    this.port = await freePort();
    this.secret = crypto.randomBytes(24).toString("base64url");
    const args = [
      "-m", modelPath,
      "-c", String(Number(ctxSize) || 8192),
      "--host", "127.0.0.1",
      "--port", String(this.port),
      "--alias", MODEL_ALIAS,
      // 他のアプリやWebサイトが直接使えないよう、毎回作る合言葉を付ける
      "--api-key", this.secret,
    ];
    let child;
    try {
      child = spawn(llamaPath, args, { windowsHide: true, stdio: "ignore" });
    } catch {
      this.setState("error", "LLAMA_START_FAILED");
      throw new EngineError("LLAMA_START_FAILED", 503);
    }
    this.child = child;

    let exited = false;
    child.on("exit", (code) => {
      exited = true;
      if (this.child === child) {
        this.child = null;
        // 自分で止めた場合は stopped、予期せず落ちた場合は error
        if (this.state !== "stopped") this.setState("error", `ENGINE_EXITED_${code}`);
      }
    });
    child.on("error", () => {
      exited = true;
      if (this.child === child) {
        this.child = null;
        this.setState("error", "LLAMA_START_FAILED");
      }
    });

    // 読み込みが終わるまで /health を確認する（読み込み中は 503 が返る）
    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (exited) throw new EngineError(this.lastError || "LLAMA_START_FAILED", 503);
      try {
        const res = await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(2000) });
        if (res.ok) {
          // 同じポートを別のプログラムに先に取られていないか、毎回作る合言葉で確かめる
          const auth = await fetch(`http://127.0.0.1:${this.port}/v1/models`, {
            headers: { Authorization: `Bearer ${this.secret}` },
            signal: AbortSignal.timeout(2000),
          });
          if (!auth.ok) {
            this.stop();
            this.setState("error", "ENGINE_IDENTITY_MISMATCH");
            throw new EngineError("ENGINE_IDENTITY_MISMATCH", 503);
          }
          this.setState("ready", null);
          return;
        }
      } catch (err) {
        if (err instanceof EngineError) throw err;
        // まだ起動していない
      }
      await sleep(500);
    }
    this.stop();
    this.setState("error", "ENGINE_START_TIMEOUT");
    throw new EngineError("ENGINE_START_TIMEOUT", 503);
  }

  stop() {
    this.clearIdle();
    const child = this.child;
    this.child = null;
    this.port = null;
    this.secret = null;
    if (child) {
      try { child.kill(); } catch { /* すでに終了している */ }
    }
    if (this.state !== "stopped") this.setState("stopped", null);
  }

  async complete(params) {
    const prompt = buildPrompt(params);
    let res;
    try {
      res = await fetch(`http://127.0.0.1:${this.port}/v1/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.secret}` },
        body: JSON.stringify({
          model: MODEL_ALIAS,
          prompt,
          temperature: 0,
          max_tokens: params.maxTokens || 2048,
          stop: STOP_TOKENS,
          stream: false,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new EngineError(err.name === "TimeoutError" ? "ENGINE_TIMEOUT" : "ENGINE_UNREACHABLE", 503);
    }
    if (!res.ok) throw new EngineError(`ENGINE_HTTP_${res.status}`, 502);
    const data = await res.json();
    let out = data?.choices?.[0]?.text;
    if (typeof out !== "string") throw new EngineError("ENGINE_BAD_RESPONSE", 502);
    for (const stop of STOP_TOKENS) {
      const i = out.indexOf(stop);
      if (i !== -1) out = out.slice(0, i);
    }
    return out.trim();
  }
}

module.exports = { Engine, EngineError, buildPrompt };
