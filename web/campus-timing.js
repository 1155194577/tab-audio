const maxNarrationSpeed = 2.15;

export function fitNarration(clips, room) {
  let time = 0;
  let count = 0;
  for (const clip of clips) {
    if (time + clip > room * maxNarrationSpeed) break;
    time += clip;
    count++;
  }
  return { count, speed: Math.max(1, time / room), omitted: clips.length - count };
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
