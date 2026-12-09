// 今日の翻訳件数（アプリ別）と、断った依頼の件数だけを数える。
// 原文・訳文・送り元の内容は記録しない。
"use strict";

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

class Stats {
  constructor(store) {
    this.store = store; // { date, byApp: { [appName]: count }, rejected }
    this.rollover();
  }

  rollover() {
    if (this.store.data.date !== today()) {
      this.store.data = { date: today(), byApp: {}, rejected: 0 };
      this.store.markDirty();
    }
    // アプリ名に "constructor" などが来ても表示が崩れないよう、プロトタイプのない入れ物にする
    if (Object.getPrototypeOf(this.store.data.byApp) !== null) {
      this.store.data.byApp = Object.assign(Object.create(null), this.store.data.byApp);
    }
  }

  addTranslation(appName, count = 1) {
    this.rollover();
    this.store.data.byApp[appName] = (this.store.data.byApp[appName] || 0) + count;
    this.store.markDirty();
  }

  addRejected() {
    this.rollover();
    this.store.data.rejected += 1;
    this.store.markDirty();
  }

  snapshot() {
    this.rollover();
    const byApp = this.store.data.byApp;
    const total = Object.values(byApp).reduce((a, b) => a + b, 0);
    return { date: this.store.data.date, total, byApp: { ...byApp }, rejected: this.store.data.rejected };
  }

  flush() {
    this.store.saveIfDirty();
  }
}

module.exports = { Stats };
