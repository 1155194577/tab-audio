const jobsPath = "/api/video-editor-comfy/jobs";
const jobPattern = /^[\w.-]{1,180}$/;
const node = (class_type, inputs) => ({ class_type, inputs });

export const comfyExamples = {
  image: {
    "1": node("CheckpointLoaderSimple", { ckpt_name: "v1-5-pruned-emaonly.safetensors" }),
    "2": node("CLIPTextEncode", { clip: ["1", 1], text: "A paper sailboat on a still lake, watercolor illustration" }),
    "3": node("CLIPTextEncode", { clip: ["1", 1], text: "text, watermark, blurry" }),
    "4": node("EmptyLatentImage", { width: 512, height: 512, batch_size: 1 }),
    "5": node("KSampler", { model: ["1", 0], positive: ["2", 0], negative: ["3", 0], latent_image: ["4", 0], seed: 42, steps: 20, cfg: 7, sampler_name: "euler", scheduler: "normal", denoise: 1 }),
    "6": node("VAEDecode", { samples: ["5", 0], vae: ["1", 2] }),
    "7": node("SaveImage", { images: ["6", 0], filename_prefix: "ComfyUI" }),
  },
  video: {
    "1": node("UNETLoader", { unet_name: "wan2.1_t2v_1.3B_fp16.safetensors", weight_dtype: "default" }),
    "2": node("CLIPLoader", { clip_name: "umt5_xxl_fp8_e4m3fn_scaled.safetensors", type: "wan", device: "default" }),
    "3": node("VAELoader", { vae_name: "wan_2.1_vae.safetensors" }),
    "4": node("CLIPTextEncode", { clip: ["2", 0], text: "A paper sailboat drifting across a still lake, watercolor animation" }),
    "5": node("CLIPTextEncode", { clip: ["2", 0], text: "text, watermark, blurry" }),
    "6": node("WanImageToVideo", { positive: ["4", 0], negative: ["5", 0], vae: ["3", 0], width: 832, height: 480, length: 33, batch_size: 1 }),
    "7": node("ModelSamplingSD3", { model: ["1", 0], shift: 5 }),
    "8": node("KSampler", { model: ["7", 0], positive: ["6", 0], negative: ["6", 1], latent_image: ["6", 2], seed: 42, steps: 20, cfg: 6, sampler_name: "uni_pc", scheduler: "simple", denoise: 1 }),
    "9": node("VAEDecode", { samples: ["8", 0], vae: ["3", 0] }),
    "10": node("CreateVideo", { images: ["9", 0], fps: 16 }),
    "11": node("SaveVideo", { video: ["10", 0], filename_prefix: "ComfyUI", format: "mp4" }),
  },
};

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);

export function parseComfyWorkflow(source) {
  if (new TextEncoder().encode(source).length > 256 * 1024) throw new Error("Workflows must be under 256 KiB.");
  const graph = JSON.parse(source);
  if (!object(graph) || !Object.keys(graph).length || Object.keys(graph).length > 100 ||
      Object.entries(graph).some(([id, node]) => !/^[\w:.-]{1,80}$/.test(id) ||
        !object(node) || typeof node.class_type !== "string" || !node.class_type || !object(node.inputs))) {
    throw new Error("Use ComfyUI’s Export (API Format), not the regular canvas workflow JSON.");
  }
  return graph;
}

const pause = (ms, signal) => new Promise((resolve, reject) => {
  signal.throwIfAborted();
  const timer = setTimeout(() => {
    signal.removeEventListener("abort", abort);
    resolve();
  }, ms);
  function abort() {
    clearTimeout(timer);
    reject(signal.reason);
  }
  signal.addEventListener("abort", abort, { once: true });
});

async function request(fetch, path, signal, options) {
  const response = await fetch(jobsPath + path, { redirect: "manual", signal, ...options });
  if (response.status === 401) throw new Error("Sign in to Tab Audio using the editor’s account button.");
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || "ComfyUI generation is unavailable.");
  }
  return response;
}

export async function runComfyWorkflow(fetch, kind, workflow, signal, interval = 4000) {
  const { job } = await (await request(fetch, "", signal, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, workflow }),
  })).json();
  if (typeof job !== "string" || !jobPattern.test(job)) throw new Error("ComfyUI returned an invalid job.");
  const deadline = Date.now() + 25 * 60_000;
  while (Date.now() < deadline) {
    await pause(interval, signal);
    const result = await (await request(fetch, "/" + job, signal)).json();
    const warnings = Array.isArray(result.node_errors) ? result.node_errors.filter(error => typeof error === "string") : [];
    if (result.status === "completed" && Array.isArray(result.outputs) && result.outputs.length > 0 && result.outputs.length <= 8) {
      return { job, outputs: result.outputs, warnings };
    }
    if (result.status === "failed") {
      throw new Error([result.error || "ComfyUI generation failed.", ...warnings].join(" "));
    }
    if (result.status !== "running") throw new Error("ComfyUI returned an invalid status.");
  }
  throw new Error("ComfyUI did not finish in time.");
}

export async function comfyOutput(fetch, job, index, output, signal) {
  const response = await request(fetch, `/${job}/outputs/${index}`, signal);
  const blob = await response.blob();
  const extension = blob.type === "image/png" ? "png" : blob.type === "video/mp4" ? "mp4" : "";
  if (!extension || blob.type !== output.type || !blob.size || blob.size > 100 * 1024 * 1024) {
    throw new Error("ComfyUI returned an invalid media file.");
  }
  const name = typeof output.name === "string" && /^[\w.-]{1,100}$/.test(output.name) && output.name.endsWith("." + extension)
    ? output.name : `ComfyUI-${index + 1}.${extension}`;
  return new File([blob], name, { type: blob.type });
}
