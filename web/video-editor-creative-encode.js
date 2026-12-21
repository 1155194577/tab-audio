import { BufferTarget, canEncodeVideo, CanvasSource, Mp4OutputFormat, Output } from "mediabunny";

function clipFile(bytes, name, extension, type) {
  return new File([bytes], `${(name || "Creative clip").replace(/\.(?:mp4|webm)$/i, "")}.${extension}`, { type });
}

async function encodeWebm({ canvas, fps, seconds, paint, onProgress, signal, name }) {
  const mimeType = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
    .find(type => globalThis.MediaRecorder?.isTypeSupported(type));
  if (!mimeType || !canvas.captureStream) throw new Error("This browser cannot record MP4 or WebM canvas clips.");

  const stream = canvas.captureStream(fps);
  try {
    return await new Promise((resolve, reject) => {
      const recorder = new MediaRecorder(stream, { mimeType });
      const parts = [];
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      };
      const fail = error => {
        cleanup();
        reject(error);
        if (recorder.state !== "inactive") recorder.stop();
      };
      const abort = () => fail(signal.reason);
      recorder.ondataavailable = event => {
        if (event.data.size) parts.push(event.data);
      };
      recorder.onerror = event => fail(event.error);
      recorder.onstop = () => {
        cleanup();
        if (!parts.length) reject(new Error("No video was recorded."));
        else resolve(clipFile(new Blob(parts), name, "webm", "video/webm"));
      };

      let started;
      let previousFrame = -1;
      const draw = () => {
        try {
          signal?.throwIfAborted();
          const elapsed = previousFrame < 0 ? 0 : (performance.now() - started) / 1000;
          if (elapsed >= seconds && previousFrame >= 0) {
            recorder.stop();
            return;
          }
          const frame = Math.floor(elapsed * fps);
          if (frame !== previousFrame) {
            paint(Math.min(frame / fps, seconds));
            if (frame % Math.ceil(fps) === 0) onProgress?.(Math.min(elapsed / seconds, 1));
            previousFrame = frame;
          }
          if (recorder.state !== "inactive") {
            timer = setTimeout(draw, Math.max(0, Math.min(seconds, (frame + 1) / fps) * 1000 + started - performance.now()));
          }
        } catch (error) {
          fail(error);
        }
      };
      signal?.throwIfAborted();
      recorder.start();
      started = performance.now();
      signal?.addEventListener("abort", abort, { once: true });
      draw();
    });
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
}

export async function encodeCanvasClip({ canvas, fps, seconds, paint, onProgress, signal, name }) {
  if (!canvas?.width || !canvas?.height || !Number.isFinite(fps) || fps <= 0 ||
      !Number.isFinite(seconds) || seconds <= 0 || typeof paint !== "function") {
    throw new Error("A canvas, paint callback, positive frame rate and duration are required.");
  }
  signal?.throwIfAborted();
  const supported = await canEncodeVideo("avc", { width: canvas.width, height: canvas.height, frameRate: fps });
  signal?.throwIfAborted();
  if (!supported) {
    const file = await encodeWebm({ canvas, fps, seconds, paint, onProgress, signal, name });
    signal?.throwIfAborted();
    onProgress?.(1);
    return file;
  }

  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat(), target });
  const picture = new CanvasSource(canvas, { codec: "avc", bitrate: 1_600_000, keyFrameInterval: 2 });
  output.addVideoTrack(picture, { frameRate: fps });
  try {
    await output.start();
    const frameCount = Math.ceil(seconds * fps);
    for (let frame = 0; frame < frameCount; frame++) {
      signal?.throwIfAborted();
      const time = frame / fps;
      const sampleTime = frameCount > 1 ? (frame / (frameCount - 1)) * seconds : 0;
      paint(sampleTime);
      signal?.throwIfAborted();
      await picture.add(time, Math.min(1 / fps, seconds - time));
      if (frame % Math.ceil(fps) === 0) onProgress?.(frame / frameCount);
    }
    signal?.throwIfAborted();
    await output.finalize();
  } catch (error) {
    await output.cancel();
    throw error;
  }
  signal?.throwIfAborted();
  onProgress?.(1);
  return clipFile(target.buffer, name, "mp4", "video/mp4");
}
