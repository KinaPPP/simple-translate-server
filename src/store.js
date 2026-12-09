// 設定・合言葉・辞書・件数をJSONファイルに保存する小さな仕組み。
// 原文や訳文はここには一切渡さない（保存しない）。
//
// 大事な約束：読み込めなかったファイルは、絶対に上書きしない。
// Windowsの起動直後などに、ウイルス対策ソフト等がファイルを一瞬つかんでいて読めないことがある。
// そのとき空の中身で起動して保存すると、登録済みの合言葉などが消えてしまうため、
//  - 何回か読み直す
//  - それでも読めなければ、元のファイルを「○○.broken-日時」として残し、保存を止める（locked）
//  - どうするかは起動時の確認（main.js）で利用者に選んでもらう
"use strict";

const fs = require("fs");
const path = require("path");

const READ_RETRIES = 10;
const READ_RETRY_MS = 300;

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

class JsonStore {
  constructor(dir, name, defaults, options = {}) {
    this.name = name;
    this.file = path.join(dir, name);
    this.defaults = defaults;
    this.retries = options.retries ?? READ_RETRIES;
    this.retryMs = options.retryMs ?? READ_RETRY_MS;
    this.loadError = null; // 読み込めなかったときの理由
    this.backupPath = null; // 読み込めなかったファイルを残した場所
    this.locked = false; // true の間は保存しない（元のファイルを守る）
    this.dirty = false; // 保存していない変更があるか
    this.data = this.load();
  }

  freshDefaults() {
    return Array.isArray(this.defaults) ? [...this.defaults] : { ...this.defaults };
  }

  // ファイルを1回読んで、形が正しければ中身を返す。読めない・形が違うときは例外
  readOnce() {
    const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
    if (Array.isArray(this.defaults)) {
      if (!Array.isArray(parsed)) throw new Error("UNEXPECTED_SHAPE");
      return parsed;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("UNEXPECTED_SHAPE");
    return { ...this.defaults, ...parsed };
  }

  load() {
    // まだファイルが無い（初めての起動）なら、既定値で始めてよい
    if (!fs.existsSync(this.file)) return this.freshDefaults();

    let lastError = null;
    for (let i = 0; i < this.retries; i++) {
      try {
        const data = this.readOnce();
        this.loadError = null;
        this.locked = false;
        return data;
      } catch (e) {
        lastError = e;
        if (i < this.retries - 1) sleepSync(this.retryMs);
      }
    }

    // 読めなかった。元のファイルを残して、保存を止める
    this.loadError = (lastError && (lastError.code || lastError.message)) || "UNKNOWN";
    this.locked = true;
    if (!this.backupPath) {
      const backup = `${this.file}.broken-${stamp()}`;
      try {
        fs.copyFileSync(this.file, backup, fs.constants.COPYFILE_EXCL);
        this.backupPath = backup;
      } catch {
        this.backupPath = null; // 残せなかった（ファイルが開けない等）
      }
    }
    return this.freshDefaults();
  }

  // もう一度読み込む。読めたら true（保存も再開する）
  reload() {
    this.data = this.load();
    return !this.locked;
  }

  // 読めなかったファイルを諦めて、空の状態から始める。
  // 元のファイルを別名で残せたときだけ許す（残せていなければ、上書きで失われるため）
  startFresh() {
    if (!this.locked) return true;
    if (!this.backupPath) return false;
    this.data = this.freshDefaults();
    this.locked = false;
    this.loadError = null;
    this.dirty = true;
    return true;
  }

  markDirty() {
    this.dirty = true;
  }

  save() {
    if (this.locked) throw new Error("STORE_LOCKED");
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // 書き込み途中で落ちても壊れないよう、一時ファイルに書いてから置き換える
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
    fs.renameSync(tmp, this.file);
    this.dirty = false;
  }

  // 変更があるときだけ保存する（定期保存用）。保存を止めている間は何もしない
  saveIfDirty() {
    if (this.locked || !this.dirty) return;
    try {
      this.save();
    } catch {
      // 保存に失敗しても、次の機会にもう一度試す（dirty のまま）
    }
  }
}

module.exports = { JsonStore };
