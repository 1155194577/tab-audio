export function transcribeEditorAudio(
  samples: Float32Array,
  options?: { language?: string; signal?: AbortSignal; onProgress?: (fraction: number) => void },
): Promise<{ text: string; timestamp: [number, number] }[]>;
