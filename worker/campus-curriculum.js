const edb = {
  collection: "Hong Kong EDB",
  title: "Supplement to Mathematics Education Key Learning Area Curriculum Guide: Learning Content of Primary Mathematics",
  url: "https://www.edb.gov.hk/attachment/en/curriculum-development/kla/ma/curr/pmc2017_en_20261125.pdf",
};
const pep = {
  collection: "PEP 人教版",
  title: "逐级递进，螺旋上升──小学阶段分数教学策略初探",
  url: "https://m.pep.com.cn/jyx/ydjx/201502/t20150203_1228906.shtml",
};
const unified = {
  collection: "Unified Edition 统编版",
  title: "认识和把握语文要素应树立整体观",
  url: "https://www.pep.com.cn/bks/xxyw/jzjd/202505/W020250531433423157588.pdf",
};
const unifiedQuestions = {
  collection: unified.collection,
  title: "基于编排意图分析的语文要素整体教学",
  url: "https://www.pep.com.cn/bks/zxxjcjx/jcb/202504/W020250417340824339798.pdf",
};

const entries = [
  ["edb-3n5-equivalent", edb, "3N5 Fractions (I), learning objective 2",
    "Students may learn the concept of equivalent fractions through the use of concrete objects or diagram representations.",
    "可以用實物或圖示來理解等值分數。", "可以用实物或图示来理解等值分数。",
    ["等值分數", "等值分数", "equivalent fractions", "分數", "分数"]],
  ["edb-3n5-compare", edb, "3N5 Fractions (I), learning objective 3",
    "compare the magnitude of fractions with the same denominator or numerator",
    "分母相同或分子相同時，可以比較分數的大小。", "分母相同或分子相同时，可以比较分数的大小。",
    ["比較分數", "比较分数", "分數", "分数"]],
  ["edb-4n6-mixed", edb, "4N6 Fractions (II), learning objective 1",
    "Students are required to recognise that a mixed number is the sum of a whole number and a proper fraction.",
    "帶分數是整數和真分數的和。", "带分数是整数和真分数的和。",
    ["帶分數", "带分数", "mixed numbers"]],
  ["pep-fractions-parts", pep, "（一）分数的定义 · 1．份数的定义",
    "单位 1平均分为若干份，表示这样的一份或几份的数叫做分数。",
    "把單位一平均分成若干份，表示這樣的一份或幾份的數叫做分數。", "把单位一平均分成若干份，表示这样的一份或几份的数叫做分数。",
    ["分數", "分数", "分數的意義", "分数的意义", "fractions"]],
  ["pep-fractions-quotient", pep, "（一）分数的定义 · 2．商的定义",
    "分数是两个正整数 a 除以 b 的商。",
    "兩個正整數相除的商可以用分數表示。", "两个正整数相除的商可以用分数表示。",
    ["分數與除法", "分数与除法", "分數", "分数"]],
  ["unified-language-elements", unified, "理念·观点 · 引言",
    "统编小学语文教科书以语言文字训练的基本要素作为组织单元内容的主线",
    "統編小學語文教科書以語言文字訓練的基本要素組織單元內容。", "统编小学语文教科书以语言文字训练的基本要素组织单元内容。",
    ["語文要素", "语文要素", "統編語文", "统编语文"]],
  ["unified-reading-questions", unifiedQuestions, "二、横向研习教科书编排脉络 · 四年级上册第二单元",
    "阅读时尝试从不同角度去思考，提出自己的问题",
    "統編語文四年級上冊第二單元鼓勵從不同角度閱讀並提出自己的問題。", "统编语文四年级上册第二单元鼓励从不同角度阅读并提出自己的问题。",
    ["閱讀提問", "阅读提问", "閱讀策略", "阅读策略", "語文要素", "语文要素"]],
];

export const curriculum = entries.map(([id, source, locator, excerpt, traditional, simplified, topics]) => ({
  id, ...source, locator, excerpt, text: { "zh-Hant": traditional, "zh-Hans": simplified }, topics,
}));

const normalize = text => text.normalize("NFKC").toLowerCase().trim()
  .replace(/[。.!！]$/u, "").replace(/\s+/gu, "");
const supported = new Map();
const topics = new Map();
for (const source of curriculum) {
  for (const text of [...Object.values(source.text), source.excerpt]) {
    const key = normalize(text);
    supported.set(key, [...new Set([...(supported.get(key) ?? []), source])]);
  }
  for (const topic of source.topics) {
    const key = normalize(topic);
    topics.set(key, [...(topics.get(key) ?? []), source]);
  }
}

export function citeClaim(text) {
  const sources = supported.get(normalize(text)) ?? [];
  return { text, status: sources.length ? "verified" : "unverified", sources };
}

export function searchCurriculum(query) {
  const key = normalize(query);
  return [...new Set([...(supported.get(key) ?? []), ...(topics.get(key) ?? []),
    ...curriculum.filter(source => [source.collection, source.title, source.locator, ...source.topics]
      .some(value => key && normalize(value).includes(key))),
  ])];
}

export function topicClaims(topic, language) {
  return (topics.get(normalize(topic)) ?? []).map(source => source.text[language]);
}
