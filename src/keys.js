// 接続アプリごとの合言葉（APIキー）。
// 合言葉そのものは保存せず、ハッシュ値と末尾4文字だけを保存する。
"use strict";

const crypto = require("crypto");

function hash(key) {
  return crypto.createHash("sha256").update(key, "utf8").digest("hex");
}

class KeyManager {
  // store.data は [{ id, name, hash, last4, createdAt, lastUsedAt }]
  constructor(store) {
    this.store = store;
  }

  list() {
    return this.store.data.map(({ id, name, last4, createdAt, lastUsedAt }) => ({
      id, name, last4, createdAt, lastUsedAt,
    }));
  }

  // 新しい合言葉を発行する。戻り値の key はこのときしか取り出せない
  issue(name) {
    const cleanName = String(name || "").trim().slice(0, 40);
    if (!cleanName) throw new Error("NAME_REQUIRED");
    const key = `sts_${crypto.randomBytes(24).toString("base64url")}`;
    const entry = {
      id: crypto.randomUUID(),
      name: cleanName,
      hash: hash(key),
      last4: key.slice(-4),
      createdAt: Date.now(),
      lastUsedAt: null,
    };
    this.store.data.push(entry);
    try {
      this.store.save();
    } catch (e) {
      this.store.data = this.store.data.filter((k) => k !== entry); // 保存できなければ発行しなかったことにする
      throw e;
    }
    return { key, entry: { id: entry.id, name: entry.name, last4: entry.last4 } };
  }

  revoke(id) {
    const before = this.store.data.length;
    this.store.data = this.store.data.filter((k) => k.id !== id);
    if (this.store.data.length !== before) this.store.save();
  }

  // 合言葉が正しければ、そのアプリの登録情報を返す。違えば null
  verify(key) {
    if (typeof key !== "string" || !key.startsWith("sts_") || key.length > 100) return null;
    const h = Buffer.from(hash(key), "hex");
    for (const entry of this.store.data) {
      const e = Buffer.from(entry.hash, "hex");
      // 一致するまでの時間差から推測されないよう、比較時間を一定にする
      if (e.length === h.length && crypto.timingSafeEqual(e, h)) {
        entry.lastUsedAt = Date.now();
        this.store.markDirty();
        return entry;
      }
    }
    return null;
  }

  // 最終利用時刻は頻繁に変わるので、まとめて保存する（変わったときだけ）
  flush() {
    this.store.saveIfDirty();
  }
}

module.exports = { KeyManager };
