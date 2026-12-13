import { searchCurriculum } from "./campus-curriculum.js";
import { adaptPlatform, auditScenes, CampusError, createStoryboard, languages, platformIDs, presenters, profiles, voices } from "./campus-script.js";

const entry = (name, description, properties, required) => ({
  name, description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
});
const text = maxLength => ({ type: "string", minLength: 1, maxLength });
const select = values => ({ type: "string", enum: values });
const storyboard = { type: "object" };
const edition = { type: "object" };
const broadcast = { type: "object" };
const aspects = { presenter: select(presenters), voice: select(voices) };
const platforms = { type: "array", items: select(platformIDs), minItems: 1, maxItems: 4 };
const lesson = { input: text(1200), language: select(languages), kind: select(["knowledge", "lesson", "textbook"]) };

export const campusTools = [
  entry("campus_search_curriculum", "Search sampled EDB, PEP and Unified Edition sources by topic or exact claim. Returns links, locators and excerpts. A topic match is not evidence for a different factual claim.", { query: text(300) }, ["query"]),
  entry("campus_generate_storyboard", "Turn a knowledge point, lesson plan or textbook paragraph into a Chinese draft with claim-level citations.", lesson, ["input"]),
  entry("campus_adapt_platform", "Rework a storyboard for Douyin, WeChat Channels, Bilibili or Xiaohongshu. Edited narration is re-audited.", { storyboard, platform: select(platformIDs) }, ["storyboard", "platform"]),
  entry("campus_broadcast", "Prepare a personalized digital presenter and Mandarin TTS timeline. Its render page synthesizes narration locally.", { edition, ...aspects }, ["edition"]),
  entry("campus_render_vertical", "Produce a browser-renderable vertical video job with subtitle and cover metadata. Open its render URL, load the returned manifest, then preview or export MP4.", { broadcast }, ["broadcast"]),
  entry("campus_produce", "Orchestrate storyboard generation, platform adaptation, digital presenter and vertical media packaging for one or more platforms.", { ...lesson, ...aspects, platforms }, ["input"]),
];

const assert = (condition, message) => { if (!condition) throw new CampusError(message); };
const validString = (value, max) => typeof value === "string" && value.trim() && value.length <= max;

export function prepareBroadcast({ edition, presenter = "jade", voice = "calm" }) {
  assert(presenters.includes(presenter) && voices.includes(voice), "Unknown presenter or voice.");
  assert(edition && Object.hasOwn(profiles, edition.platform) && languages.includes(edition.language) &&
    validString(edition.title, 60) && validString(edition.coverCopy, 120) &&
    Array.isArray(edition.scenes) && edition.scenes.length >= 1 && edition.scenes.length <= 12 &&
    edition.seconds === profiles[edition.platform].seconds, "Invalid platform edition.");
  assert(edition.scenes.every(scene => scene && validString(scene.id, 40) && validString(scene.title, 80) &&
    validString(scene.narration, 300) && validString(scene.visual, 80) &&
    Number.isInteger(scene.seconds) && scene.seconds > 0 &&
    Array.isArray(scene.claims) && scene.claims.length <= 100 &&
    scene.claims.every(value => validString(value, 1200)) && scene.claims.join("").length <= 1600) &&
    edition.scenes.reduce((sum, scene) => sum + scene.seconds, 0) === edition.seconds, "Invalid scene timing or narration.");
  let start = 0;
  const tracks = edition.scenes.map(scene => {
    const track = { title: scene.title, start, end: start + scene.seconds, lines: [scene.narration, ...scene.claims] };
    start = track.end;
    return track;
  });
  const { platform, title, language, coverCopy, scenes, seconds } = edition;
  const tags = Array.isArray(edition.tags) ? edition.tags.slice(0, 8).filter(tag => validString(tag, 40)) : [];
  return {
    edition: { ...profiles[platform], platform, title, language, coverCopy, seconds, tags,
      scenes: scenes.map(({ id, title, narration, visual, seconds, claims }) => ({ id, title, narration, visual, seconds, claims })),
      audit: auditScenes(scenes, language) },
    presenter, voice, tracks,
  };
}

export function prepareRender({ broadcast }, origin = "") {
  const verified = prepareBroadcast(broadcast ?? {});
  return {
    version: 1, width: 720, height: 1280, fps: 24,
    bgm: { name: "Campus Study Loop", license: "Original synthesized music · royalty-free" },
    renderUrl: `${origin}/campus?render=1`,
    ...verified,
  };
}

export function callCampusTool(name, args, origin = "") {
  switch (name) {
    case "campus_search_curriculum":
      assert(validString(args.query, 300), "Enter a curriculum query.");
      return { sources: searchCurriculum(args.query) };
    case "campus_generate_storyboard":
      return createStoryboard(args);
    case "campus_adapt_platform":
      return adaptPlatform(args);
    case "campus_broadcast":
      return prepareBroadcast(args);
    case "campus_render_vertical":
      return prepareRender(args, origin);
    case "campus_produce": {
      const draft = createStoryboard(args);
      return produceEditions({ ...args, storyboard: draft }, origin);
    }
    default:
      throw new CampusError("Unknown Campus tool.");
  }
}

export function produceEditions({ storyboard, platforms = platformIDs, presenter, voice }, origin = "") {
  assert(Array.isArray(platforms) && platforms.length >= 1 && platforms.length <= 4, "Select one to four platforms.");
  const renders = [...new Set(platforms)].map(platform => {
    const edition = adaptPlatform({ storyboard, platform });
    return prepareRender({ broadcast: prepareBroadcast({ edition, presenter, voice }) }, origin);
  });
  return { storyboard: { ...storyboard, audit: renders[0].edition.audit }, renders };
}
