import { citeClaim, topicClaims } from "./campus-curriculum.js";

export const languages = ["zh-Hant", "zh-Hans"];
export const presenters = ["jade", "indigo", "sunset"];
export const voices = ["calm", "bright"];
export const profiles = {
  douyin: { name: "抖音 · Douyin", seconds: 45, layout: "rapid", color: "#FF526A" },
  wechat: { name: "視頻號 / 视频号 · WeChat Channels", seconds: 60, layout: "share", color: "#77DC9C" },
  bilibili: { name: "Bilibili", seconds: 135, layout: "chapters", color: "#73CCFF" },
  xiaohongshu: { name: "小紅書 / 小红书 · Xiaohongshu", seconds: 35, layout: "cards", color: "#FFAF98" },
};
export const platformIDs = Object.keys(profiles);

export class CampusError extends Error {}

const copy = {
  "zh-Hant": {
    start: ["今日一題", "先想一想：你會怎樣向同學解釋這個主題？", "引起注意"],
    lesson: ["概念拆解", "現在讀出要點，再用你自己的話重說一次。", "重點卡"],
    practice: ["動手試試", "把其中一個詞圈起來。畫一張圖，或找一句話支持你的解釋。", "練習卡"],
    quick: ["三秒挑戰", "先別看答案。你能用一句話說出重點嗎？", "快切提問"],
    beat: ["看清重點", "把每個要點和剛才的猜想對照一下。", "快切重點"],
    exit: ["留言複述", "關掉畫面，試著複述一次。", "快速回顧"],
    share: ["家校共學", "請家人一起看這一題。先各說一個想法，再交換答案。", "家校開場"],
    discuss: ["一起說一說", "請家人問你：你從哪裡找到這個要點？輪流說出理由。", "親子問答"],
    takeaway: ["帶走一張知識卡", "把最清楚的一個要點寫在卡上。下次用這張卡考考家人。", "分享知識卡"],
    outline: ["第一章｜課前預測", "先寫下你對這個主題的猜想，再想想需要哪些證據。", "章節卡"],
    detail: ["第二章｜讀懂要點", "逐項閱讀要點，找出它們與課前猜想的關係。", "章節卡與要點"],
    model: ["第三章｜示範思路", "拿出紙筆。左邊寫要點，右邊寫例子或證據，再用箭嘴連起來。", "示範步驟"],
    exercise: ["第四章｜獨立練習", "暫停一下，試做一個自己的例子。你能解釋它為甚麼符合這個要點嗎？", "練習章節"],
    review: ["第五章｜自我檢查", "回到課前寫下的猜想。你改了哪一句？找出讓你改變想法的理由。", "回顧章節"],
    swipe: ["收藏這張筆記", "給自己留一張圖解筆記。先看標題，再掃讀重點。", "封面筆記"],
    visual: ["重點圖解", "每讀一個要點，就配一個簡圖或符號。", "可收藏圖卡"],
    save: ["下一次這樣複習", "遮住重點，用圖片提醒自己，再把要點完整地說出來。", "收藏提醒"],
    tags: ["課堂筆記", "學習方法", "老師分享"],
  },
  "zh-Hans": {
    start: ["今日一题", "先想一想：你会怎样向同学解释这个主题？", "引起注意"],
    lesson: ["概念拆解", "现在读出要点，再用你自己的话重说一次。", "重点卡"],
    practice: ["动手试试", "把其中一个词圈起来。画一张图，或找一句话支持你的解释。", "练习卡"],
    quick: ["三秒挑战", "先别看答案。你能用一句话说出重点吗？", "快切提问"],
    beat: ["看清重点", "把每个要点和刚才的猜想对照一下。", "快切重点"],
    exit: ["留言复述", "关掉画面，试着复述一次。", "快速回顾"],
    share: ["家校共学", "请家人一起看这一题。先各说一个想法，再交换答案。", "家校开场"],
    discuss: ["一起说一说", "请家人问你：你从哪里找到这个要点？轮流说出理由。", "亲子问答"],
    takeaway: ["带走一张知识卡", "把最清楚的一个要点写在卡上。下次用这张卡考考家人。", "分享知识卡"],
    outline: ["第一章｜课前预测", "先写下你对这个主题的猜想，再想想需要哪些证据。", "章节卡"],
    detail: ["第二章｜读懂要点", "逐项阅读要点，找出它们与课前猜想的关系。", "章节卡与要点"],
    model: ["第三章｜示范思路", "拿出纸笔。左边写要点，右边写例子或证据，再用箭头连起来。", "示范步骤"],
    exercise: ["第四章｜独立练习", "暂停一下，试做一个自己的例子。你能解释它为什么符合这个要点吗？", "练习章节"],
    review: ["第五章｜自我检查", "回到课前写下的猜想。你改了哪一句？找出让你改变想法的理由。", "回顾章节"],
    swipe: ["收藏这张笔记", "给自己留一张图解笔记。先看标题，再扫读重点。", "封面笔记"],
    visual: ["重点图解", "每读一个要点，就配一个简图或符号。", "可收藏图卡"],
    save: ["下一次这样复习", "遮住重点，用图片提醒自己，再把要点完整地说出来。", "收藏提醒"],
    tags: ["课堂笔记", "学习方法", "老师分享"],
  },
};

const clip = (text, count) => Array.from(text).slice(0, count).join("");
const scenes = (words, id, seconds, claims = []) => {
  const [title, narration, visual] = words[id];
  return { id, title, narration, visual, seconds, claims };
};
export const splitClaims = text => text.match(/[^。！？!?\n]+[。！？!?]?/gu)?.flatMap(part =>
  part.split(/\.(?=\s|$)|[；;]/u).map(value => value.trim()).filter(Boolean)) ?? [];

export const isTemplateNarration = (scene, language) => scene.narration === copy[language][scene.id]?.[1];

export function auditScenes(scenes, language) {
  const texts = scenes.flatMap(scene => [
    ...scene.claims,
    ...(isTemplateNarration(scene, language) ? [] : [scene.narration]),
  ]);
  return [...new Set(texts.flatMap(splitClaims))].map(citeClaim);
}

export function createStoryboard({ input, language = "zh-Hant", kind = "knowledge" }) {
  if (typeof input !== "string" || !input.trim() || input.length > 1200 || !languages.includes(language) ||
      !["knowledge", "lesson", "textbook"].includes(kind)) throw new CampusError("Enter 1–1200 characters and select an input type and language.");
  const clean = input.trim();
  const indexed = kind === "knowledge" ? topicClaims(clean, language) : [];
  const claims = (indexed.length ? indexed : splitClaims(clean)).map(citeClaim);
  if (!claims.length) throw new CampusError("The input has no usable text.");
  const first = clean.split(/[\n。！？!?]/u).find(value => value.trim())?.trim() ?? clean;
  const title = clip(first, 30);
  const words = copy[language];
  return {
    title, language, kind,
    scenes: [scenes(words, "start", 5), scenes(words, "lesson", 34, claims.map(item => item.text)), scenes(words, "practice", 6)],
    audit: claims,
  };
}

const sequences = {
  douyin: [["quick", 3], ["beat", 37], ["exit", 5]],
  wechat: [["share", 8], ["lesson", 36], ["discuss", 8], ["takeaway", 8]],
  bilibili: [["outline", 15], ["detail", 64], ["model", 17], ["exercise", 22], ["review", 17]],
  xiaohongshu: [["swipe", 5], ["visual", 25], ["save", 5]],
};

export function adaptPlatform({ storyboard, platform }) {
  if (!Object.hasOwn(profiles, platform) || !languages.includes(storyboard?.language) ||
      typeof storyboard.title !== "string" || !storyboard.title.trim() || storyboard.title.length > 60 ||
      !Array.isArray(storyboard.scenes) || !storyboard.scenes.length || storyboard.scenes.length > 12) {
    throw new CampusError("A valid storyboard and platform are required.");
  }
  const words = copy[storyboard.language], profile = profiles[platform];
  const draft = storyboard.scenes.find(scene => scene?.id === "lesson");
  if (!draft || typeof draft.narration !== "string" || !Array.isArray(draft.claims) ||
      draft.claims.some(text => typeof text !== "string") || draft.claims.length > 100 ||
      draft.claims.join("").length + draft.narration.length > 1600) throw new CampusError("Invalid storyboard narration or claims.");
  const claims = draft.claims.flatMap(text => splitClaims(text));
  const edited = draft.narration.trim() !== words.lesson[1] ? splitClaims(draft.narration) : [];
  const imported = storyboard.scenes.flatMap(scene => {
    if (!scene || !["start", "practice"].includes(scene.id)) return [];
    const { claims = [], narration } = scene;
    if (typeof narration !== "string" || narration.length > 300 || !Array.isArray(claims) ||
        claims.length > 100 || claims.some(text => typeof text !== "string" || text.length > 1200)) {
      throw new CampusError("Invalid storyboard narration or claims.");
    }
    return [...claims.flatMap(splitClaims), ...(narration.trim() !== words[scene.id][1] ? splitClaims(narration) : [])];
  });
  // Canonical teaching prompts contain no factual assertions. All user-edited lines are audited.
  const audited = [...new Set([...claims, ...edited, ...imported])];
  if (audited.length > 100 || audited.join("").length > 1600) throw new CampusError("Too many storyboard claims to adapt.");
  const body = ["beat", "lesson", "detail", "visual"];
  const coverCopy = `${storyboard.title}｜${words[sequences[platform][0][0]][0]}`;
  return {
    platform, ...profile, title: storyboard.title, language: storyboard.language, coverCopy,
    tags: platform === "xiaohongshu" ? words.tags : [words.lesson[0]],
    scenes: sequences[platform].map(([id, seconds]) => scenes(words, id, seconds, body.includes(id) ? audited : [])),
    audit: audited.map(citeClaim),
  };
}
