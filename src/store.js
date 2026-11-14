// 設定・合言葉・辞書・件数をJSONファイルに保存する小さな仕組み。
// 原文や訳文はここには一切渡さない（保存しない）。
"use strict";

const fs = require("fs");
const path = require("path");

class JsonStore {
  constructor(dir, name, defaults) {
    this.file = path.join(dir, name);
    this.defaults = defaults;
    this.data = this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, "utf8");
      const parsed = JSON.parse(raw);
      // 配列の既定値（辞書など）はそのまま、オブジェクトは既定値と合成する
      if (Array.isArray(this.defaults)) return Array.isArray(parsed) ? parsed : [...this.defaults];
      return { ...this.defaults, ...parsed };
    } catch {
      return Array.isArray(this.defaults) ? [...this.defaults] : { ...this.defaults };
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // 書き込み途中で落ちても壊れないよう、一時ファイルに書いてから置き換える
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { JsonStore };
