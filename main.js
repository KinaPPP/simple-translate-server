// シンプル翻訳サーバー（Electron本体）
// タスクトレイに常駐し、LibreTranslate互換の窓口を自分のPC（127.0.0.1）だけで開く。
// 外部への通信は一切行わない（更新確認もしない）。
"use strict";

const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, dialog, shell, clipboard, session } = require("electron");
const fs = require("fs");
const path = require("path");
const { JsonStore } = require("./src/store");
const { KeyManager } = require("./src/keys");
const { Glossary } = require("./src/glossary");
const { Stats } = require("./src/stats");
const { Engine } = require("./src/engine");
const { createServer, listen } = require("./src/server");

const DEFAULT_CONFIG = {
  port: 5055,
  modelPath: "",
  llamaMode: "bundled", // "bundled"（同梱のCPU版） | "custom"（自分で用意したもの）
  customLlamaPath: "",
  idleMinutes: 10,
  ctxSize: 8192,
  autoStart: true,
  secretGuard: true,
};

// 画面から開いてよい外部リンク（ブラウザで開くだけで、アプリ自身は通信しない）
const ALLOWED_LINKS = new Set([
  "https://github.com/ggml-org/llama.cpp/releases",
  "https://huggingface.co/pfnet/plamo-3-translate-2b-GGUF",
  "https://plamo.preferredai.jp/info/plamo-community-license-ja",
  "https://github.com/KinaPPP/simple-translate-server",
]);

// 設定などの保存先を固定する（%APPDATA%\simple-translate-server）。
// 日本語のフォルダ名を避け、どの環境でも同じ場所になるようにする
app.setPath("userData", path.join(app.getPath("appData"), "simple-translate-server"));

// 二重起動を防ぐ（2回目に起動されたら管理画面を開くだけ）
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
}

let win = null;
let tray = null;
let server = null;
let serverError = null;
let config, keys, glossary, stats, engine;
let lastIssuedKey = null;

function bundledLlamaPath() {
  const exe = process.platform === "win32" ? "llama-server.exe" : "llama-server";
  return app.isPackaged
    ? path.join(process.resourcesPath, "llama", exe)
    : path.join(__dirname, "bin", "llama", exe);
}

function engineConfig() {
  const c = config.data;
  return {
    llamaPath: c.llamaMode === "custom" ? c.customLlamaPath : bundledLlamaPath(),
    modelPath: c.modelPath,
    idleMinutes: c.idleMinutes,
    ctxSize: c.ctxSize,
  };
}

async function startServer() {
  if (server) await new Promise((r) => server.close(r));
  server = createServer({
    port: config.data.port,
    keys,
    glossary,
    engine,
    stats,
    getConfig: () => config.data,
  });
  try {
    await listen(server, config.data.port);
    serverError = null;
  } catch (err) {
    server = null;
    serverError = err.code === "EADDRINUSE" ? "PORT_IN_USE" : "SERVER_FAILED";
  }
  pushState();
}

// ---------- 状態を画面とトレイに伝える ----------

// 同梱した llama-server の版（ビルド時に bin/llama/VERSION.txt に書いておく）
function bundledLlamaVersion() {
  try {
    return fs.readFileSync(path.join(path.dirname(bundledLlamaPath()), "VERSION.txt"), "utf8").trim().slice(0, 40);
  } catch {
    return "";
  }
}

function stateSnapshot() {
  const c = config.data;
  return {
    version: app.getVersion(),
    config: c,
    bundledLlamaFound: fs.existsSync(bundledLlamaPath()),
    bundledLlamaVersion: bundledLlamaVersion(),
    electronVersion: process.versions.electron,
    status: engine.status(),
    serverError,
    endpoint: `http://127.0.0.1:${c.port}`,
    stats: stats.snapshot(),
    keys: keys.list(),
    glossary: glossary.list(),
  };
}

let pushTimer = null;
function pushState() {
  // 短時間に何度も変わっても、画面の更新はまとめて1回にする
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    updateTray();
    if (win && !win.isDestroyed()) win.webContents.send("state", stateSnapshot());
  }, 100);
}

function trayState() {
  const s = engine.status();
  if (engine.paused) return "paused";
  if (serverError || s.state === "error") return "error";
  if (s.busy || s.state === "starting") return "busy";
  return "ready";
}

const TRAY_LABELS = {
  ready: () => (engine.status().state === "ready" ? "受付中（エンジン起動中）" : "受付中（待機・省メモリ）"),
  busy: () => "翻訳中",
  paused: () => "一時停止中",
  error: () => (serverError === "PORT_IN_USE" ? `ポート${config.data.port}が使用中です` : "エラー（管理画面で確認）"),
};

function trayIcon(state) {
  return nativeImage.createFromPath(path.join(__dirname, "assets", `tray-${state}.png`));
}

function updateTray() {
  if (!tray) return;
  const state = trayState();
  tray.setImage(trayIcon(state));
  tray.setToolTip(`シンプル翻訳サーバー：${TRAY_LABELS[state]()}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: TRAY_LABELS[state](), enabled: false },
      { type: "separator" },
      { label: "一時停止", type: "checkbox", checked: engine.paused, click: (item) => setPaused(item.checked) },
      { label: "管理画面を開く", click: () => showWindow() },
      { type: "separator" },
      { label: "終了", click: () => quit() },
    ])
  );
}

function setPaused(paused) {
  engine.setPaused(paused);
  pushState();
}

// ---------- 管理画面 ----------

function createWindow() {
  win = new BrowserWindow({
    width: 460,
    height: 640,
    useContentSize: true,
    resizable: false, // 画面の大きさは固定
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: "シンプル翻訳サーバー",
    backgroundColor: "#e8e8e8",
    icon: path.join(__dirname, "assets", "icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, "renderer", "index.html"));

  // 画面内のリンクで別ページに移動したり、新しいウィンドウを開いたりさせない
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  // 右クリックメニュー（入力欄や選択した文字の上で、切り取り・コピー・貼り付けを使えるようにする）
  win.webContents.on("context-menu", (_e, params) => {
    const f = params.editFlags;
    const items = [];
    if (params.isEditable) {
      items.push(
        { label: "切り取り", role: "cut", enabled: f.canCut },
        { label: "コピー", role: "copy", enabled: f.canCopy },
        { label: "貼り付け", role: "paste", enabled: f.canPaste },
        { type: "separator" },
        { label: "すべて選択", role: "selectAll", enabled: f.canSelectAll }
      );
    } else if (params.selectionText.trim()) {
      items.push({ label: "コピー", role: "copy" });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });

  // ×ボタンでは終了せず、トレイに隠す
  win.on("close", (e) => {
    if (!app.isQuitting) {
      e.preventDefault();
      win.hide();
    }
  });
}

function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  win.show();
  win.focus();
  pushState();
}

function applyAutoStart() {
  if (process.platform !== "win32" && process.platform !== "darwin") return;
  // 開発版（npm start）では、動いているのは Electron の本体（node_modules の electron.exe）なので、
  // そのまま登録すると Windows の起動時に Electron の最初の画面だけが開いてしまう。
  // 開発版では登録せず、以前に登録されてしまったものがあれば取り消す
  if (!app.isPackaged) {
    app.setLoginItemSettings({ openAtLogin: false, args: ["--hidden"] });
    app.setLoginItemSettings({ openAtLogin: false });
    return;
  }
  app.setLoginItemSettings({ openAtLogin: !!config.data.autoStart, args: ["--hidden"] });
}

async function quit() {
  app.isQuitting = true;
  engine.stop();
  keys.flush();
  stats.flush();
  if (server) server.close();
  app.quit();
}

// ---------- 画面からの操作 ----------

// 設定の値を確かめる。ファイルのパス（モデル・llama-server）は、画面からは受け付けず、
// メインプロセスが自分で開いたファイル選択の結果だけを保存する（choose-file を参照）
function validateConfig(partial, base = config.data) {
  const next = { ...base };
  if ("port" in partial) {
    const port = Number(partial.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("ポート番号は1024〜65535で指定してください。");
    next.port = port;
  }
  if ("idleMinutes" in partial) {
    const m = Number(partial.idleMinutes);
    if (!Number.isFinite(m) || m < 1 || m > 120) throw new Error("停止までの時間は1〜120分で指定してください。");
    next.idleMinutes = Math.round(m);
  }
  if ("llamaMode" in partial) next.llamaMode = partial.llamaMode === "custom" ? "custom" : "bundled";
  if ("autoStart" in partial) next.autoStart = !!partial.autoStart;
  if ("secretGuard" in partial) next.secretGuard = !!partial.secretGuard;
  return next;
}

function isModelFile(p) {
  return typeof p === "string" && /\.gguf$/i.test(p);
}

function isLlamaExe(p) {
  if (typeof p !== "string" || !p) return false;
  const name = path.basename(p).toLowerCase();
  return process.platform === "win32" ? name === "llama-server.exe" : name === "llama-server";
}

// 保存されていた設定を、起動時にも確かめる（ファイルを書き換えられていた場合に備える）
function sanitizeLoadedConfig(data) {
  let next;
  try {
    next = validateConfig(
      { port: data.port, idleMinutes: data.idleMinutes, llamaMode: data.llamaMode, autoStart: data.autoStart, secretGuard: data.secretGuard },
      { ...DEFAULT_CONFIG }
    );
  } catch {
    next = { ...DEFAULT_CONFIG };
  }
  next.modelPath = isModelFile(data.modelPath) ? data.modelPath : "";
  next.customLlamaPath = isLlamaExe(data.customLlamaPath) ? data.customLlamaPath : "";
  next.ctxSize = DEFAULT_CONFIG.ctxSize;
  return next;
}

// IPCの送り元が、この管理画面であることを確かめる
function fromOwnWindow(event) {
  const url = event.senderFrame && event.senderFrame.url;
  return !!url && url.startsWith("file://") && url.endsWith("/renderer/index.html");
}

function registerIpc() {
  const handle = (channel, fn) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!fromOwnWindow(event)) throw new Error("FORBIDDEN");
      return fn(event, ...args);
    });

  handle("get-state", () => stateSnapshot());

  handle("set-paused", (_e, paused) => setPaused(!!paused));

  handle("save-config", async (_e, partial) => {
    const before = config.data;
    const next = validateConfig(partial || {});
    config.data = next;
    config.save();
    // エンジンに関わる設定が変わったら、次の依頼で新しい設定で起動し直す
    if (before.llamaMode !== next.llamaMode) engine.stop();
    if (before.port !== next.port) await startServer();
    if (before.autoStart !== next.autoStart) applyAutoStart();
    pushState();
    return stateSnapshot();
  });

  handle("choose-file", async (_e, kind) => {
    const isModel = kind === "model";
    const filters = isModel
      ? [{ name: "GGUFモデル", extensions: ["gguf"] }]
      : [{ name: "llama-server", extensions: process.platform === "win32" ? ["exe"] : ["*"] }];
    const r = await dialog.showOpenDialog(win, { properties: ["openFile"], filters });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    if (isModel) {
      if (!isModelFile(file)) throw new Error("モデルは .gguf ファイルを選んでください。");
      config.data.modelPath = file;
    } else {
      if (!isLlamaExe(file)) throw new Error("llama-server.exe を選んでください。");
      // 選んだプログラムは、翻訳の依頼が来たときにこのアプリが起動する。念のため確かめてもらう
      const ok = await dialog.showMessageBox(win, {
        type: "warning",
        buttons: ["実行を許可する", "やめる"],
        defaultId: 1,
        cancelId: 1,
        title: "シンプル翻訳サーバー",
        message: "このプログラムを翻訳エンジンとして実行します。よろしいですか？",
        detail: `${file}\n\n信頼できる配布元（llama.cpp の公式リリースなど）から入手したものだけを選んでください。`,
      });
      if (ok.response !== 0) return null;
      config.data.customLlamaPath = file;
    }
    config.save();
    engine.stop(); // 次の依頼で、新しいファイルで起動し直す
    pushState();
    return stateSnapshot();
  });

  handle("issue-key", (_e, name) => {
    const result = keys.issue(name);
    lastIssuedKey = result.key;
    pushState();
    return result;
  });

  handle("revoke-key", (_e, id) => {
    keys.revoke(String(id));
    pushState();
  });

  handle("glossary-upsert", (_e, term) => {
    glossary.upsert(term);
    pushState();
  });

  handle("glossary-update", (_e, index, term) => {
    glossary.update(Number(index), term);
    pushState();
  });

  handle("glossary-remove", (_e, index) => {
    glossary.remove(Number(index));
    pushState();
  });

  const FORMATS = {
    tbx: { name: "TBX", extensions: ["tbx", "xml"] },
    csv: { name: "CSV", extensions: ["csv"] },
    json: { name: "JSON", extensions: ["json"] },
    md: { name: "Markdown", extensions: ["md"] },
  };

  handle("glossary-import", async (_e, format, mode) => {
    if (!FORMATS[format]) throw new Error("UNKNOWN_FORMAT");
    const r = await dialog.showOpenDialog(win, { properties: ["openFile"], filters: [FORMATS[format]] });
    if (r.canceled) return null;
    const file = r.filePaths[0];
    if (fs.statSync(file).size > 2 * 1024 * 1024) throw new Error("ファイルが大きすぎます（2MBまで）。");
    const result = glossary.import(fs.readFileSync(file, "utf8"), format, mode === "replace" ? "replace" : "merge");
    pushState();
    return result;
  });

  handle("glossary-export", async (_e, format) => {
    if (!FORMATS[format]) throw new Error("UNKNOWN_FORMAT");
    const r = await dialog.showSaveDialog(win, {
      defaultPath: `glossary.${FORMATS[format].extensions[0]}`,
      filters: [FORMATS[format]],
    });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, glossary.export(format), "utf8");
    return r.filePath;
  });

  // 画面から任意の文字列は受け取らず、直前に発行した合言葉だけをコピーする
  handle("copy-issued-key", () => {
    if (!lastIssuedKey) return false;
    clipboard.writeText(lastIssuedKey);
    lastIssuedKey = null;
    return true;
  });
  handle("forget-issued-key", () => {
    lastIssuedKey = null;
  });

  handle("open-link", (_e, url) => {
    if (ALLOWED_LINKS.has(url)) shell.openExternal(url);
  });

  handle("hide-window", () => win && win.hide());
}

// ---------- 起動 ----------

// 保存してあるファイルを読み込めなかったとき、どうするかを利用者に選んでもらう。
// 読めなかったファイルは上書きしないまま（保存を止めたまま）にしておき、
// 「もう一度読み込む」「新しく始める（元のファイルは別名で残してある）」「終了」から選ぶ。
// 戻り値：起動を続けてよければ true
const STORE_LABELS = {
  "config.json": "設定",
  "keys.json": "合言葉（接続アプリの登録）",
  "glossary.json": "用語集",
  "stats.json": "今日の件数",
};

function resolveStoreProblems(stores) {
  for (;;) {
    const broken = stores.filter((s) => s.locked);
    if (broken.length === 0) return true;
    const names = broken.map((s) => `・${STORE_LABELS[s.name] || s.name}`).join("\n");
    const backups = broken.map((s) => s.backupPath).filter(Boolean);
    const canStartFresh = broken.every((s) => s.backupPath);
    const detail = [
      "Windowsの起動直後などで、ファイルが一時的に開けなかった可能性があります。",
      "少し待ってから「もう一度読み込む」を押してください。",
      "",
      "読み込めなかったもの：",
      names,
      "",
      backups.length
        ? `元のファイルは、上書きせずに次の名前で残してあります：\n${backups.join("\n")}`
        : "元のファイルは、まだ上書きしていません。",
      canStartFresh
        ? "\n「新しく始める」を選ぶと、空の状態で起動します（合言葉は発行し直しが必要です）。"
        : "",
    ].join("\n");
    const buttons = canStartFresh ? ["もう一度読み込む", "新しく始める", "終了"] : ["もう一度読み込む", "終了"];
    const index = dialog.showMessageBoxSync({
      type: "warning",
      title: "シンプル翻訳サーバー",
      message: "保存してあるデータを読み込めませんでした",
      detail,
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1,
      noLink: true,
    });
    const choice = buttons[index];
    if (choice === "もう一度読み込む") {
      broken.forEach((s) => s.reload());
    } else if (choice === "新しく始める") {
      broken.forEach((s) => s.startFresh());
    } else {
      return false;
    }
  }
}

app.whenReady().then(async () => {
  const dir = app.getPath("userData");
  config = new JsonStore(dir, "config.json", DEFAULT_CONFIG);
  const keyStore = new JsonStore(dir, "keys.json", []);
  const glossaryStore = new JsonStore(dir, "glossary.json", []);
  const statsStore = new JsonStore(dir, "stats.json", {});
  if (!resolveStoreProblems([config, keyStore, glossaryStore, statsStore])) {
    app.exit(0);
    return;
  }
  config.data = sanitizeLoadedConfig(config.data);

  // カメラ・マイク・通知などの権限要求は、すべて断る（この画面には必要ない）
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  keys = new KeyManager(keyStore);
  glossary = new Glossary(glossaryStore);
  stats = new Stats(statsStore);
  engine = new Engine(engineConfig);
  engine.on("status", pushState);

  // 件数と最終利用時刻は、1分ごとにまとめて保存する（変わったときだけ）
  setInterval(() => {
    keys.flush();
    stats.flush();
    pushState();
  }, 60_000).unref();

  registerIpc();
  applyAutoStart();

  tray = new Tray(trayIcon("ready"));
  tray.on("double-click", () => showWindow());
  tray.on("click", () => showWindow());

  await startServer();

  // Windows起動時の自動起動（--hidden）ではトレイだけ。手動で起動したときは管理画面も開く
  if (!process.argv.includes("--hidden")) showWindow();
});

// 管理画面を閉じてもトレイに残す
app.on("window-all-closed", (e) => e.preventDefault());
app.on("before-quit", () => {
  app.isQuitting = true;
  if (engine) engine.stop();
});
