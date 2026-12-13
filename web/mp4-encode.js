import { registerAacEncoder } from "@mediabunny/aac-encoder";
import { AudioBufferSource, BufferTarget, canEncodeAudio, canEncodeVideo, CanvasSource, Mp4OutputFormat, Output } from "mediabunny";

export async function encodeCanvasMp4({ canvas, audio, fps, seconds, frameCount = Math.ceil(seconds * fps), paint, onProgress }) {
  if (!(await canEncodeVideo("avc", { width: canvas.width, height: canvas.height, frameRate: fps }))) {
    throw new Error("This browser cannot encode H.264. Use an up-to-date Chrome or Edge to export MP4.");
  }
  if (!(await canEncodeAudio("aac", { sampleRate: audio.sampleRate, numberOfChannels: audio.numberOfChannels }))) registerAacEncoder();
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat(), target });
  const picture = new CanvasSource(canvas, { codec: "avc", bitrate: 1_600_000, keyFrameInterval: 2 });
  const sound = new AudioBufferSource({ codec: "aac", bitrate: 64_000 * audio.numberOfChannels });
  output.addVideoTrack(picture, { frameRate: fps });
  output.addAudioTrack(sound);
  await output.start();
  try {
    await Promise.all([
      sound.add(audio),
      (async () => {
        for (let frame = 0; frame < frameCount; frame++) {
          const time = frame / fps;
          paint(time);
          await picture.add(time, Math.min(1 / fps, seconds - time));
          if (frame % fps === 0) onProgress(frame / frameCount);
        }
      })(),
    ]);
    await output.finalize();
  } catch (error) {
    await output.cancel();
    throw error;
  }
  return new Uint8Array(target.buffer);
}
