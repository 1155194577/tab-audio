import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const overrides = JSON.parse(readFileSync(new URL("../scripts/openreel-zh-CN.json", import.meta.url), "utf8"));
const placeholders = text => (text.match(/\{\w+\}/g) ?? []).sort();

test("Chinese editor copy uses editing terminology and localizes integrated controls", () => {
  assert.equal(overrides["{name} on {length} clip(s)"], "{length} 个片段已应用 {name}");
  assert.equal(overrides["Unmute {name}"], "取消静音：{name}");
  assert.equal(overrides.Dialogue, "对白");
  assert.equal(overrides["Pad Before"], "静音段开头保留时长");
  assert.equal(overrides["Pad After"], "静音段末尾保留时长");
  assert.equal(overrides["Cloud sync"], "云端同步");
  assert.equal(overrides["Sign in"], "登录");
});

test("Chinese editor copy covers workflow controls and the API feedback error", () => {
  assert.equal(overrides["Delete node {id}"], "删除节点 {id}");
  assert.equal(overrides.Unlink, "断开连接");
  assert.equal(overrides["Tickets are temporarily unavailable."], "反馈服务暂不可用。");
});

test("Chinese editor copy covers silence analysis and account restoration", () => {
  assert.equal(overrides.Analyze, "分析");
  assert.equal(overrides["Analyzing..."], "正在分析…");
  assert.equal(overrides["Re-analyze"], "重新分析");
  assert.equal(overrides["Retry account check"], "重新检查账号");
});

test("Chinese editor copy covers background noise removal and the ComfyUI inspector caption", () => {
  assert.equal(overrides["Background Noise Removal"], "去除背景噪声");
  assert.equal(overrides["Background Noise Removal (Active)"], "去除背景噪声（已启用）");
  assert.equal(overrides["Background Noise Removal (Configured)"], "去除背景噪声（已配置）");
  assert.equal(overrides["+{count} more in inspector"], "另有 {count} 项可在检查器中查看");
});

test("Chinese editor copy covers the sharing menu, viewer downloads and export completion", () => {
  assert.equal(overrides["Share & back up"], "分享与备份");
  assert.equal(overrides["Download footage shared with this room."], "下载共享到此房间的素材。");
  assert.equal(overrides["Saved {filename}"], "已保存 {filename}");
});

test("Chinese editor overrides preserve interpolation placeholders", () => {
  for (const [source, translation] of Object.entries(overrides)) {
    assert.match(translation, /\p{Script=Han}/u, source);
    assert.deepEqual(placeholders(translation), placeholders(source), source);
  }
});
