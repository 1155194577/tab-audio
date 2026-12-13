import assert from "node:assert/strict";
import { test } from "node:test";
import { callCampusTool, prepareRender, produceEditions, reviewRender } from "../worker/campus-agents.js";
import worker from "../worker/index.js";
import { lineCues, trackCues } from "./campus-cues.js";
import { parseCampusCsv } from "./campus-csv.js";
import { campusAudioSampleCount, campusFrameCount, collectCampusExports, fitEditionNarration, fitNarration } from "./campus-timing.js";

test("saved render manifests must be reviewed again, regardless of their approval flag", () => {
  const { renders: [{ edition }] } = callCampusTool("campus_produce", { input: "等值分數", platforms: ["douyin"] });
  const saved = prepareRender({ broadcast: { edition, approved: true } });
  const { approved, ...legacy } = saved;
  assert.equal(approved, true);
  for (const manifest of [legacy, saved]) {
    const review = reviewRender({ ...manifest, tracks: [] });
    assert.deepEqual(review.tracks, saved.tracks);
    assert.equal(review.approved, undefined);
    assert.throws(() => prepareRender({ broadcast: review }), /Approve the script/);
    assert.deepEqual(prepareRender({ broadcast: { ...review, approved: true } }), saved);
  }
});

test("each draft edition exposes its full spoken timeline before approval without changing it on approval", () => {
  const draft = callCampusTool("campus_produce", { input: "等值分數" });
  const approved = produceEditions({ storyboard: draft.storyboard, approved: true });
  const prompts = new Set();
  for (const [index, render] of draft.renders.entries()) {
    assert.deepEqual(render.tracks.map(track => track.lines),
      render.edition.scenes.map(scene => [scene.narration, ...scene.claims]));
    assert.deepEqual(render.tracks, approved.renders[index].tracks);
    prompts.add(render.tracks[0].lines[0]);
  }
  assert.equal(prompts.size, draft.renders.length);
});

test("curriculum retrieval reports the source passage and does not cite a misleading edit", () => {
  const { sources } = callCampusTool("campus_search_curriculum", { query: "分数" });
  assert.ok(sources.some(source => source.collection === "Hong Kong EDB"));
  assert.ok(sources.some(source => source.collection === "PEP 人教版"));
  const zh = callCampusTool("campus_generate_storyboard", { input: "語文要素", language: "zh-Hant" });
  assert.ok(zh.audit.every(claim => claim.sources[0].collection === "Unified Edition 统编版"));
  zh.scenes[1].claims = ["統編小學語文教科書不以語言文字訓練的基本要素組織單元內容。"];
  const { renders } = produceEditions({ storyboard: zh });
  for (const render of renders) {
    assert.deepEqual(render.edition.audit, [{ text: zh.scenes[1].claims[0], status: "unverified", sources: [] }]);
  }
});

test("MCP adaptation keeps claims from the opening and practice scenes", () => {
  const storyboard = callCampusTool("campus_generate_storyboard", { input: "等值分數" });
  const claims = ["月球由乳酪構成。", "海水可以代替墨水。"];
  storyboard.scenes[0].claims.push(claims[0]);
  storyboard.scenes[2].claims.push(claims[1]);
  for (const { edition, tracks } of produceEditions({ storyboard }).renders) {
    for (const text of claims) {
      assert.ok(tracks.some(track => track.lines.includes(text)));
      assert.deepEqual(edition.audit.find(claim => claim.text === text), { text, status: "unverified", sources: [] });
    }
  }
});

test("A2A production returns four genuinely different vertical edits with a rebuilt manifest", async () => {
  const origin = "https://campus.test";
  const card = await (await worker.fetch(new Request(origin + "/.well-known/agent-card.json"), {})).json();
  assert.equal(card.preferredTransport, "JSONRPC");
  const request = new Request(card.url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "message/send", params: { message: {
      kind: "message", role: "user", messageId: "lesson", parts: [{ kind: "data", data: {
        skill: "campus_produce", args: { input: "等值分数", language: "zh-Hans", voice: "bright" },
      } }],
    } } }),
  });
  const rpc = await (await worker.fetch(request, {})).json();
  const { renders, storyboard, approvalRequired } = rpc.result.parts[0].data;
  assert.equal(approvalRequired, true);
  assert.throws(() => prepareRender({ broadcast: renders[0] }), /Approve the script/);
  assert.deepEqual(renders.map(render => render.edition.seconds), [45, 60, 135, 35]);
  assert.deepEqual(renders.map(render => render.edition.scenes[0].id), ["quick", "share", "outline", "swipe"]);
  assert.ok(renders.at(-1).edition.tags.includes("课堂笔记"));
  for (const render of renders) {
    assert.equal(render.renderUrl, origin + "/campus?render=1");
    assert.equal(render.width / render.height, 9 / 16);
    assert.equal(render.tracks.at(-1).end, render.edition.seconds);
    assert.equal(render.voice, "bright");
    assert.equal(render.edition.audit[0].status, "verified");
    assert.equal(prepareRender({ broadcast: { ...render, approved: true, edition: { ...render.edition, audit: [] } } }).edition.audit[0].status, "verified");
  }
  const approved = callCampusTool("campus_produce", { storyboard, approved: true });
  assert.equal(approved.approvalRequired, false);
  assert.ok(approved.renders.every(render => render.approved));
  assert.throws(() => callCampusTool("campus_produce", { input: "等值分數", approved: true }), /reviewed storyboard/);
});

test("CSV preserves BOM, multiline plans, quote escapes and per-row script choice", () => {
  const defaults = { kind: "knowledge", language: "zh-Hant", presenter: "jade", voice: "calm" };
  const rows = parseCampusCsv('\uFEFFlesson_plan,language\r\n"用圖表示半個蛋糕，寫下""一半""。\n比較大小。",zh-Hant\r\n分数,zh-Hans', defaults);
  assert.deepEqual(rows.map(({ input, language, kind }) => ({ input, language, kind })), [
    { input: '用圖表示半個蛋糕，寫下"一半"。\n比較大小。', language: "zh-Hant", kind: "lesson" },
    { input: "分数", language: "zh-Hans", kind: "lesson" },
  ]);
  assert.throws(() => parseCampusCsv('input\n"bad', defaults), /unclosed/);
  assert.throws(() => parseCampusCsv("input,language\n分数,zh", defaults), /row 1/);
});

test("subtitle cues keep thousands separators inside numbers", () => {
  assert.deepEqual(lineCues("共有1,250本書，還有１２，５００支筆，請算一算。"), [
    "共有1,250本書，", "還有１２，５００支筆，", "請算一算。",
  ]);
});

test("subtitle cues inherit the audit of each sentence in edited narration", () => {
  const render = callCampusTool("campus_produce", { input: "等值分數", platforms: ["douyin"] }).renders[0];
  render.edition.scenes[0].narration = "可以用實物或圖示來理解等值分數。月球由乳酪構成，海水可以代替墨水。";
  const { edition, tracks } = prepareRender({ broadcast: { ...render, approved: true } });
  assert.deepEqual(trackCues(tracks[0].lines, new Map(edition.audit.map(claim => [claim.text, claim.status]))), [
    { text: "可以用實物或圖示來理解等值分數。", status: "verified" },
    { text: "月球由乳酪構成，", status: "unverified" },
    { text: "海水可以代替墨水。", status: "unverified" },
  ]);
});

test("long narration removes template prompts before extending a scene to keep every lesson cue", () => {
  const prompt = { duration: 8, template: true };
  const openingClaim = { duration: 48 };
  const closingClaim = { duration: 5 };
  const clips = [prompt, openingClaim, closingClaim];
  assert.deepEqual(fitNarration(clips, 25), { clips: [openingClaim, closingClaim], seconds: 25, speed: 53 / 24.8, omittedPrompts: 1 });
  assert.deepEqual(fitNarration(clips, 64), { clips, seconds: 64, speed: 1, omittedPrompts: 0 });
  const longer = fitNarration([prompt, openingClaim, { duration: 30 }], 25);
  assert.equal(longer.seconds, 37);
  assert.deepEqual(longer.clips, [openingClaim, { duration: 30 }]);
  assert.ok(longer.speed <= 2.15);
});

test("export keeps fitting platforms when another edition cannot encode", async () => {
  const renders = [{ edition: { name: "Douyin" } }, { edition: { name: "Xiaohongshu" } }, { edition: { name: "Bilibili" } }];
  const { outputs, warnings } = await collectCampusExports(renders, async ({ edition }) => {
    if (edition.name === "Xiaohongshu") throw new Error("encoder failed");
    return { name: edition.name, warnings: [] };
  }, () => {});
  assert.deepEqual(outputs.map(output => output.name), ["Douyin", "Bilibili"]);
  assert.deepEqual(warnings, ["Xiaohongshu: export failed — encoder failed"]);
});

test("Bilibili reclaims chapter slack before rejecting lesson narration over the limit", () => {
  const prompt = { duration: 8, template: true };
  const claim = { duration: 250 };
  const scenes = [15, 64, 17, 22, 17].map((seconds, index) =>
    ({ seconds, clips: [index === 1 ? claim : prompt] }));
  const fits = fitEditionNarration(scenes);
  assert.equal(fits.reduce((sum, fit) => sum + fit.seconds, 0), 180);
  assert.equal(fits[1].seconds, 117);
  assert.deepEqual(fits.flatMap(fit => fit.clips), scenes.flatMap(scene => scene.clips));
  assert.throws(() => fitEditionNarration([{ seconds: 64, clips: [{ duration: 400 }] }]), /cannot fit/);
});

test("fractional chapters and AAC packet padding cannot push an export over 180 seconds", () => {
  const scenes = [15, 64, 17, 22, 17].map((seconds, index) => ({
    seconds, clips: [{ duration: index === 1 ? 269 : 5 + 533 / 47 + index / 9, template: index !== 1 }],
  }));
  const seconds = fitEditionNarration(scenes).reduce((sum, fit) => sum + fit.seconds, 0);
  assert.equal(Math.ceil(seconds * 24), 4321);
  assert.equal(campusFrameCount(seconds, 24), 4320);
  const samples = campusAudioSampleCount(180 * 16000, 16000);
  assert.equal(samples, 2812 * 1024);
  assert.ok(Math.ceil(samples / 1024) * 1024 / 16000 <= 180);
});
