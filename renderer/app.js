// 管理画面の動き。データの表示には textContent だけを使い、HTMLとして解釈させない。
"use strict";

const $ = (id) => document.getElementById(id);
const api = window.sts;
let state = null;
let currentTab = "status";
let editingIndex = -1;

const LANG_OPTIONS = [
  ["", "全言語"], ["ja", "日本語"], ["en", "英語"], ["ko", "韓国語"], ["zh-hans", "中国語(簡)"],
  ["zh-hant", "中国語(繁)"], ["fr", "フランス語"], ["de", "ドイツ語"], ["es", "スペイン語"],
  ["it", "イタリア語"], ["ru", "ロシア語"], ["th", "タイ語"], ["vi", "ベトナム語"], ["id", "インドネシア語"],
  ["ar", "アラビア語"], ["hi", "ヒンディー語"], ["nl", "オランダ語"], ["pl", "ポーランド語"],
  ["tl", "タガログ語"], ["ms", "マレー語"],
];
const LANG_NAME = Object.fromEntries(LANG_OPTIONS);
const SOURCE_LANG_OPTIONS = [["", "自動"], ...LANG_OPTIONS.slice(1)];

// 表の「言語」列で使う短い名前（例：英 → 日）
const LANG_SHORT = {
  ja: "日", en: "英", ko: "韓", "zh-hans": "中簡", "zh-hant": "中繁", fr: "仏", de: "独", es: "西",
  it: "伊", ru: "露", th: "タイ", vi: "越", id: "尼", ar: "亜", hi: "印", nl: "蘭", pl: "波", tl: "比", ms: "馬",
};
function langPair(t) {
  const from = t.sourceLang ? LANG_SHORT[t.sourceLang] || t.sourceLang : "自動";
  const to = t.lang ? LANG_SHORT[t.lang] || t.lang : "全";
  return `${from} → ${to}`;
}

const ENGINE_TEXT = {
  stopped: "停止中（依頼が来たら起動）",
  starting: "起動中…（モデルを読み込んでいます）",
  ready: "動作中（すぐ翻訳できます）",
  error: "エラー",
};

const ERROR_TEXT = {
  LLAMA_NOT_FOUND: "llama-server が見つかりません。設定タブで確認してください。",
  MODEL_NOT_FOUND: "モデルファイルが見つかりません。設定タブで .gguf ファイルを選んでください。",
  LLAMA_START_FAILED: "翻訳エンジンを起動できませんでした。llama-server のファイルを確認してください。",
  ENGINE_START_TIMEOUT: "翻訳エンジンの起動に時間がかかりすぎたため、中止しました。",
  PORT_IN_USE: "窓口のポート番号が他のアプリに使われています。設定タブで番号を変えてください。",
  SERVER_FAILED: "窓口を開けませんでした。",
};

// ---------- 共通 ----------

let toastTimer = null;
function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2500);
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const c of children) node.append(c);
  return node;
}

// 確認・お知らせ用の小さな画面。戻り値は OK なら true
function modal({ title, text, okLabel = "OK", cancel = true, keyValue = null }) {
  return new Promise((resolve) => {
    $("modalTitle").textContent = title;
    $("modalText").textContent = text;
    $("modalOk").textContent = okLabel;
    $("modalCancel").classList.toggle("hidden", !cancel);
    const keyInput = $("modalKey");
    keyInput.classList.toggle("hidden", keyValue === null);
    keyInput.value = keyValue || "";
    $("modal").classList.remove("hidden");
    const close = (result) => {
      $("modal").classList.add("hidden");
      keyInput.value = ""; // 合言葉を画面に残さない
      $("modalOk").onclick = $("modalCancel").onclick = null;
      document.removeEventListener("keydown", onKey, true);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === "Escape") { e.stopPropagation(); close(false); }
    };
    document.addEventListener("keydown", onKey, true);
    $("modalOk").onclick = () => close(true);
    $("modalCancel").onclick = () => close(false);
  });
}

async function run(action, successMessage) {
  try {
    const result = await action();
    if (successMessage) toast(successMessage);
    return result;
  } catch (err) {
    toast(String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    return undefined;
  }
}

function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  document.querySelectorAll(".page").forEach((p) => p.classList.toggle("hidden", p.id !== `page-${tab}`));
}

// ---------- 描画 ----------

function renderStatus() {
  const { status, serverError, config, endpoint, stats } = state;
  let label, color;
  if (status.paused) { label = "一時停止中"; color = "#888"; }
  else if (serverError || status.state === "error") { label = "エラー"; color = "#dc2626"; }
  else if (status.busy || status.state === "starting") { label = "翻訳中"; color = "#4a8ce0"; }
  else { label = "受付中"; color = "#28a745"; }
  $("stateText").textContent = label;
  $("stateDot").style.background = color;
  $("pauseButton").textContent = status.paused ? "再開" : "一時停止";
  // 一時停止は赤、再開は緑
  $("pauseButton").classList.toggle("red", !status.paused);
  $("pauseButton").classList.toggle("green", status.paused);

  const queued = status.queued ? `（順番待ち ${status.queued} 件）` : "";
  $("engineText").textContent = (ENGINE_TEXT[status.state] || status.state) + queued;
  $("modelText").textContent = config.modelPath ? config.modelPath.split(/[\\/]/).pop() : "未設定";
  $("endpointText").textContent = endpoint;

  const errorCode = serverError || status.lastError;
  $("errorText").textContent = errorCode ? ERROR_TEXT[errorCode] || `エラー：${errorCode}` : "";

  $("totalText").textContent = `${stats.total} 件`;
  const list = $("byAppList");
  list.replaceChildren(
    ...Object.entries(stats.byApp).map(([name, count]) =>
      el("div", { className: "row" }, [
        el("span", { className: "k", textContent: `　${name}` }),
        el("span", { className: "v", textContent: `${count} 件` }),
      ])
    )
  );
  $("rejectedText").textContent = `${stats.rejected} 件`;
}

function formatTime(ms) {
  if (!ms) return "未使用";
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return sameDay ? `最終利用 ${hm}` : `最終利用 ${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

function renderKeys() {
  const list = $("keyList");
  if (state.keys.length === 0) {
    list.replaceChildren(el("p", { className: "muted small empty", textContent: "接続アプリはまだありません。" }));
    return;
  }
  list.replaceChildren(
    ...state.keys.map((k) => {
      const revoke = el("button", { className: "btn small secondary danger", textContent: "取り消し" });
      revoke.onclick = async () => {
        const ok = await modal({
          title: `「${k.name}」の合言葉を取り消しますか？`,
          text: "取り消すと、このアプリからは翻訳できなくなります。もう一度使うには、新しい合言葉を発行してアプリに設定し直してください。",
          okLabel: "取り消す",
        });
        if (ok) await run(() => api.revokeKey(k.id), "取り消しました");
      };
      return el("div", { className: "card keyItem" }, [
        el("div", { className: "row" }, [el("span", { className: "name", textContent: k.name }), revoke]),
        el("div", { className: "row" }, [
          el("span", { className: "muted small mono", textContent: `合言葉 sts_••••••••${k.last4}` }),
          el("span", { className: "muted small", textContent: formatTime(k.lastUsedAt) }),
        ]),
      ]);
    })
  );
}

function renderGlossary() {
  const body = $("termBody");
  $("termEmpty").classList.toggle("hidden", state.glossary.length > 0);
  body.replaceChildren(
    ...state.glossary.map((t, i) => {
      const del = el("button", { className: "delButton", textContent: "×", title: "削除" });
      del.onclick = async (e) => {
        e.stopPropagation();
        const ok = await modal({ title: "この語句を削除しますか？", text: `${t.source} → ${t.target}`, okLabel: "削除する" });
        if (ok) {
          if (editingIndex === i) cancelEdit();
          await run(() => api.glossaryRemove(i), "削除しました");
        }
      };
      const tr = el("tr", { className: i === editingIndex ? "editing" : "", title: "クリックで編集" }, [
        el("td", { textContent: t.source }),
        el("td", { textContent: t.target }),
        el("td", { textContent: langPair(t), title: `${t.sourceLang ? LANG_NAME[t.sourceLang] || t.sourceLang : "自動"} → ${LANG_NAME[t.lang] ?? t.lang}` }),
        el("td", {}, [del]),
      ]);
      tr.onclick = () => startEdit(i);
      return tr;
    })
  );
}

function renderSettings(force) {
  const c = state.config;
  // 入力中の欄は上書きしない
  const set = (id, value) => {
    const input = $(id);
    if (force || document.activeElement !== input) input.value = value;
  };
  set("modelPath", c.modelPath);
  set("customLlamaPath", c.customLlamaPath);
  set("idleMinutes", c.idleMinutes);
  set("port", c.port);
  document.querySelectorAll('input[name="llamaMode"]').forEach((r) => (r.checked = r.value === c.llamaMode));
  $("autoStart").checked = c.autoStart;
  $("secretGuard").checked = c.secretGuard;
  $("bundledState").textContent = state.bundledLlamaFound ? "（同梱あり）" : "（見つかりません）";
  $("llamaVersion").textContent = state.bundledLlamaFound ? state.bundledLlamaVersion || "版の記録なし" : "なし";
  $("electronVersion").textContent = state.electronVersion || "";
  const custom = c.llamaMode === "custom";
  $("customLlamaPath").disabled = !custom;
  $("llamaBrowse").disabled = !custom;
}

function render(force = false) {
  if (!state) return;
  $("version").textContent = `ver ${state.version}`;
  renderStatus();
  renderKeys();
  renderGlossary();
  renderSettings(force);
}

// ---------- 辞書の編集 ----------

function startEdit(i) {
  editingIndex = i;
  const t = state.glossary[i];
  $("termSource").value = t.source;
  $("termTarget").value = t.target;
  $("termSourceLang").value = t.sourceLang || "";
  $("termLang").value = t.lang;
  $("termSaveLabel").textContent = "語句を更新";
  $("termCancel").classList.remove("hidden");
  renderGlossary();
  $("termTarget").focus();
}

function cancelEdit() {
  editingIndex = -1;
  $("termSource").value = "";
  $("termTarget").value = "";
  $("termSourceLang").value = "";
  $("termLang").value = "";
  $("termSaveLabel").textContent = "語句を追加";
  $("termCancel").classList.add("hidden");
  renderGlossary();
}

async function saveTerm() {
  const term = {
    source: $("termSource").value,
    sourceLang: $("termSourceLang").value,
    target: $("termTarget").value,
    lang: $("termLang").value,
  };
  if (!term.source.trim() || !term.target.trim()) {
    toast("原語と訳語を入力してください");
    $(term.source.trim() ? "termTarget" : "termSource").focus();
    return;
  }
  const wasEditing = editingIndex >= 0;
  const ok = await run(
    () => (wasEditing ? api.glossaryUpdate(editingIndex, term) : api.glossaryUpsert(term)),
    wasEditing ? "更新しました" : "追加しました"
  );
  if (ok !== undefined) {
    cancelEdit();
    $("termSource").focus();
  }
}

async function issueKey() {
  const name = $("keyName").value.trim();
  if (!name) {
    toast("アプリの名前を入力してください");
    $("keyName").focus();
    return;
  }
  const result = await run(() => api.issueKey(name));
  if (!result) return;
  $("keyName").value = "";
  const copy = await modal({
    title: `「${name}」の合言葉`,
    text: "この合言葉は今だけ表示します。コピーして、アプリの設定に貼り付けてください。",
    okLabel: "コピーして閉じる",
    cancel: true,
    keyValue: result.key,
  });
  if (copy) {
    if (await api.copyIssuedKey()) toast("コピーしました（貼り付けたら、クリップボードの履歴からも消しておくと安心です）");
  } else {
    await api.forgetIssuedKey();
  }
}

async function importGlossary() {
  const format = $("ioFormat").value;
  const mode = $("ioMode").value;
  if (mode === "replace" && state.glossary.length > 0) {
    const ok = await modal({
      title: "辞書を置き換えますか？",
      text: `今の辞書（${state.glossary.length} 件）を消してから読み込みます。必要なら先に書き出しておいてください。`,
      okLabel: "置き換える",
    });
    if (!ok) return;
  }
  const result = await run(() => api.glossaryImport(format, mode));
  if (result) {
    cancelEdit();
    const notes = [];
    if (result.skipped) notes.push(`${result.skipped} 件は形式が合わず飛ばしました`);
    if (result.truncated) notes.push("辞書の上限（1万件）に達したため、途中で止めました");
    toast(`${result.imported} 件読み込みました${notes.length ? `（${notes.join("。")}）` : ""}`);
  }
}

async function exportGlossary() {
  const file = await run(() => api.glossaryExport($("ioFormat").value));
  if (file) toast("書き出しました");
}

// ---------- 設定の保存 ----------

async function saveConfig(partial) {
  const next = await run(() => api.saveConfig(partial), "保存しました");
  if (next) {
    state = next;
  }
  render(true);
}

// ---------- イベント ----------

function bind() {
  document.querySelectorAll(".tab").forEach((b) => (b.onclick = () => switchTab(b.dataset.tab)));
  $("pauseButton").onclick = () => api.setPaused(!state.status.paused);
  $("hideButton").onclick = () => api.hideWindow();
  $("issueButton").onclick = issueKey;
  $("keyName").addEventListener("keydown", (e) => { if (e.key === "Enter") issueKey(); });

  $("termLang").replaceChildren(...LANG_OPTIONS.map(([v, n]) => el("option", { value: v, textContent: n })));
  $("termSourceLang").replaceChildren(...SOURCE_LANG_OPTIONS.map(([v, n]) => el("option", { value: v, textContent: n })));
  $("termSave").onclick = saveTerm;
  $("termCancel").onclick = cancelEdit;
  for (const id of ["termSource", "termTarget"]) {
    $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") saveTerm(); });
  }
  $("importButton").onclick = importGlossary;
  $("exportButton").onclick = exportGlossary;

  // ファイルの選択と保存はメインプロセスが行う（画面からはパスを送らない）
  const choose = async (kind) => {
    const next = await run(() => api.chooseFile(kind));
    if (next) {
      state = next;
      render(true);
      toast("保存しました");
    }
  };
  $("modelBrowse").onclick = () => choose("model");
  $("llamaBrowse").onclick = () => choose("llama");
  document.querySelectorAll('input[name="llamaMode"]').forEach((r) => (r.onchange = () => saveConfig({ llamaMode: r.value })));
  $("idleMinutes").onchange = () => saveConfig({ idleMinutes: $("idleMinutes").value });
  $("port").onchange = () => saveConfig({ port: $("port").value });
  $("autoStart").onchange = () => saveConfig({ autoStart: $("autoStart").checked });
  $("secretGuard").onchange = () => saveConfig({ secretGuard: $("secretGuard").checked });

  document.querySelectorAll("a[data-link]").forEach((a) => {
    a.onclick = (e) => {
      e.preventDefault();
      api.openLink(a.dataset.link);
    };
  });

  // キーボードショートカット
  document.addEventListener("keydown", (e) => {
    if (!$("modal").classList.contains("hidden")) return;
    if (!e.ctrlKey) {
      if (e.key === "Escape" && editingIndex >= 0) cancelEdit();
      return;
    }
    const key = e.key.toLowerCase();
    const tabs = ["status", "keys", "glossary", "settings"];
    if (["1", "2", "3", "4"].includes(key)) { e.preventDefault(); switchTab(tabs[Number(key) - 1]); }
    else if (key === "w") { e.preventDefault(); api.hideWindow(); }
    else if (key === "p") { e.preventDefault(); api.setPaused(!state.status.paused); }
    else if (key === "n" && currentTab === "keys") { e.preventDefault(); issueKey(); }
    else if (key === "n" && currentTab === "glossary") { e.preventDefault(); saveTerm(); }
    else if (key === "i" && currentTab === "glossary") { e.preventDefault(); importGlossary(); }
    else if (key === "e" && currentTab === "glossary") { e.preventDefault(); exportGlossary(); }
  });
}

bind();
api.onState((s) => {
  state = s;
  render();
});
api.getState().then((s) => {
  state = s;
  render(true);
});
