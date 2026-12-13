const maxNarrationSpeed = 2.15;

export function fitNarration(clips, seconds) {
  const room = seconds - 0.2;
  const duration = items => items.reduce((sum, clip) => sum + clip.duration, 0);
  const kept = duration(clips) <= room * maxNarrationSpeed ? clips : clips.filter(clip => !clip.template);
  const speechTime = duration(kept);
  const fittedSeconds = Math.max(seconds, Math.ceil(speechTime / maxNarrationSpeed + 0.2));
  return {
    clips: kept, seconds: fittedSeconds, speed: Math.max(1, speechTime / (fittedSeconds - 0.2)),
    omittedPrompts: clips.length - kept.length,
  };
}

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
