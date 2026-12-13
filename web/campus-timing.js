const maxNarrationSpeed = 2.15;
const maxVideoSeconds = 180;
const aacFrameSamples = 1024;
const padding = 0.2;
const duration = clips => clips.reduce((sum, clip) => sum + clip.duration, 0);
const minimum = clips => Math.max(1, duration(clips) / maxNarrationSpeed + padding);
const speedFor = (clips, seconds) => Math.max(1, duration(clips) / (seconds - padding));

export function fitNarration(clips, seconds) {
  const kept = minimum(clips) <= seconds ? clips : clips.filter(clip => !clip.template);
  const fittedSeconds = Math.max(seconds, Math.ceil(minimum(kept)));
  return {
    clips: kept, seconds: fittedSeconds, speed: speedFor(kept, fittedSeconds),
    omittedPrompts: clips.length - kept.length,
  };
}

export function fitEditionNarration(scenes, cap = maxVideoSeconds) {
  const fits = scenes.map(({ clips, seconds }) => fitNarration(clips, seconds));
  let excess = fits.reduce((sum, fit) => sum + fit.seconds, 0) - cap;
  if (excess <= 0) return fits;
  const reclaimSlack = () => {
    for (const fit of fits) {
      const reclaimed = Math.min(excess, Math.max(0, fit.seconds - minimum(fit.clips)));
      fit.seconds -= reclaimed;
      excess -= reclaimed;
      if (excess <= 0) break;
    }
  };
  reclaimSlack();
  if (excess > 0) {
    for (const fit of fits) {
      const lesson = fit.clips.filter(clip => !clip.template);
      fit.omittedPrompts += fit.clips.length - lesson.length;
      fit.clips = lesson;
    }
    reclaimSlack();
  }
  if (excess > 1e-9) throw new Error("Lesson narration cannot fit in a 3-minute video. Shorten the script and try again.");
  return fits.map(fit => ({ ...fit, speed: speedFor(fit.clips, fit.seconds) }));
}

export const campusFrameCount = (seconds, fps) =>
  Math.min(Math.ceil(seconds * fps), Math.floor(maxVideoSeconds * fps));

export const campusAudioSampleCount = (samples, sampleRate) =>
  Math.min(samples, Math.floor(maxVideoSeconds * sampleRate / aacFrameSamples) * aacFrameSamples);

export async function collectCampusExports(renders, encode, onProgress) {
  const warnings = [];
  const outputs = [];
  for (const [index, render] of renders.entries()) {
    try {
      const output = await encode(render, progress => onProgress((index + progress) / renders.length));
      outputs.push(output);
      warnings.push(...output.warnings);
    } catch (error) {
      warnings.push(`${render.edition.name}: export failed — ${error instanceof Error ? error.message : String(error)}`);
    }
    onProgress((index + 1) / renders.length);
  }
  if (!outputs.length) throw new Error(warnings.join("\n"));
  return { outputs, warnings };
}
