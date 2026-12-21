# ComfyUI in the video editor

In `/video/editor`, choose **Effects → ComfyUI workflows…** (on mobile, open the application menu first). Use a starter workflow, or load a ComfyUI **Export (API Format)** JSON file. The **Graph** tab renders an interactive node-and-wire canvas where you can drag nodes, pan/zoom, add or delete nodes, drag ports to connect or disconnect wires, and edit prompt text, seeds, and parameters in the side inspector. Everything stays synced with the **API JSON** tab. Save JSON to keep a copy.

**Run workflow** requires a signed-in Tab Audio account and uses one shared AI allowance credit when queued. The editor imports the resulting PNGs or H.264 MP4s and adds each to a new track at the playhead position captured when you clicked Run. The original project must remain open. Closing the dialog does not stop the run; leaving the editor stops the browser's polling, not the Modal job.

The Cloudflare Worker serves the editor. Loading or editing the workflow does not call Modal or start a GPU. Running it submits one job to a CPU-only Modal API; only generation runs on an L4 (image) or an L40S (video). The job API binds each signed job ID to its submitting account. Outputs are kept privately in a separate Modal Volume for 24 hours, then pruned hourly. Imported media is saved by OpenReel like a local import.

## Operator setup

1. With Python 3.11 or newer, install the pinned Modal deployment CLI and authenticate:

   ```sh
   cd modal/comfyui
   python -m pip install -r requirements.txt
   modal setup
   ```

2. Create a long random token using your secret manager. Set it as `COMFY_MODAL_TOKEN` in the Modal secret named `tab-audio-comfyui` and as a Cloudflare Worker secret of the same key. Do not expose it in the browser or commit it. Use separate deployments/secrets if enabling generation in preview.

3. Create the model Volume and upload checkpoints. The starter workflows use these files; download them to an operator machine (not inside Git), review their licenses, then upload the exact filenames:

   | Download | Path in `tab-audio-comfy-models` |
   | --- | --- |
   | [SD 1.5](https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-v1-5/resolve/main/v1-5-pruned-emaonly.safetensors) | `checkpoints/v1-5-pruned-emaonly.safetensors` |
   | [Wan 2.1 T2V 1.3B](https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files/diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors) | `diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors` |
   | [Wan text encoder](https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors) | `text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors` |
   | [Wan VAE](https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files/vae/wan_2.1_vae.safetensors) | `vae/wan_2.1_vae.safetensors` |

   For example, after downloading SD 1.5:

   ```sh
   modal volume create tab-audio-comfy-models
   modal volume put tab-audio-comfy-models /path/to/v1-5-pruned-emaonly.safetensors /checkpoints/v1-5-pruned-emaonly.safetensors
   ```

   Repeat the upload with the listed paths for video. Runtime model access is read-only. The app creates the output Volume if needed.

4. From `modal/comfyui`, run `modal deploy app.py`. Set `COMFY_MODAL_URL` as a Cloudflare Worker secret to the HTTPS URL shown for the `api` function. Redeploy the Worker using its usual deployment; without both Cloudflare secrets, editing still works but Run reports that generation is not configured.

5. Sign in and run each starter workflow against a disposable project. Check that the expected GPU runs and returns to zero after the job, and that each output appears on the timeline. The backend allows selected built-in and installed catalog nodes, local model files, and up to eight outputs totaling 100 MiB. GPU jobs have no external network access; arbitrary workflows cannot use hosted API nodes or load source images/videos. Each GPU function is capped at two containers; image jobs time out after 10 minutes and video or 3D jobs after 15. Monitor Modal usage and configure billing controls before enabling generation for public accounts.

## Backend HTTP API

The Modal endpoint publishes OpenAPI 3.1 at `/openapi.json`. All other routes require the operator's Bearer token and a stable 64-character hex `X-Comfy-Owner` from a trusted proxy. Never share the Modal token with end users. Poll `POST /jobs`, `POST /jobs/image-to-3d`, `POST /models/install`, and `POST /nodes/install` jobs at `GET /jobs/{job}` with the same owner on every request. Installs return no output files. Workflow requests can use `image`, `video`, or `3d`; output downloads support single byte ranges.

To generate a model from one photo, send the **raw image bytes** to `POST /jobs/image-to-3d` with `Content-Type: image/png`, `image/jpeg`, or `image/webp`. The image must be still, at most 4 MiB and 16 megapixels. The endpoint returns the same `202 {"job":"…"}` response as `POST /jobs`. Poll with the same owner and download output 0 from `/jobs/{job}/outputs/0`: a self-contained GLB with an embedded base-color texture. The GLB is private, capped at 32 MiB, and expires after 24 hours. A single well-lit object with a clear background works best; unseen surfaces are inferred.

This dedicated route does not enable external inputs on arbitrary ComfyUI workflows. It runs TripoSR on an L4, using xatlas for UVs and baking the predicted surface color into the GLB. Its separate GPU image builds with pinned TripoSR weights, DINO configuration, and background-removal weights, so no new Worker secret or model-volume upload is required. Model downloads happen at image build time; GPU jobs have no network access and uploads are not written to the output volume. On deployment, verify the GPU path by posting a disposable product photo, polling for completion, and opening the GLB to check that it contains an embedded color texture.

`GET /catalog` lists pinned Flux and Hunyuan3D 2.1 checkpoints, supported model folders, and vetted node packs. Catalog weights are checksum-verified and shared. For public Hugging Face resolve URLs, submit `{ "url": "…", "folder": "…" }` to `/models/install`; only `.safetensors` and `.gguf` are accepted (25 GiB per file, 50 GiB per owner). In workflows, refer to private files as `account/<folder>/<filename>` (the install result and inventory include the leading model folder for reference). Reserve the `account/` namespace for private files when uploading shared models. The trusted proxy must enforce account-level rate limits. ComfyUI-GGUF is the only installable custom pack; its dependencies are built into the GPU image, and ComfyUI loads the pinned pack from the node Volume when it starts. The built-in Hunyuan3D workflow does not need a custom pack. TRELLIS, Gaussian splat generation, and MiniMax remain unsupported.

From `modal/comfyui`, run `python -m pip install -r requirements-test.txt` and `python -m unittest` to test without deploying.

## Cost estimate (USD)

[Modal's public rates](https://modal.com/pricing) list L4 at $0.000206/s ($0.7416/hr) and L40S at $0.000553/s ($1.9908/hr). Using one physical CPU core (2 vCPU, $0.0000131/s) and the configured memory ($0.00000222/GiB/s):

| Example | GPU only | Estimated GPU + CPU + RAM | 100 runs |
| --- | ---: | ---: | ---: |
| Image, L4, 16 GiB, 30 billed seconds | $0.00618 | `30 × (0.000206 + 0.0000131 + 16 × 0.00000222)` = **$0.00764** | **$0.76** |
| Video, L40S, 32 GiB, 120 billed seconds | $0.06636 | `120 × (0.000553 + 0.0000131 + 32 × 0.00000222)` = **$0.07646** | **$7.65** |

These are examples, not measured runtimes. Use actual billed time including startup, model loading and billed idle time. API CPU time, egress (listed at $0.04/GiB outside included usage), free credits, and Volume storage are excluded. Modal lists 1 TiB/month of included Volume storage, then $0.09/GiB-month (e.g., 50 GiB beyond the included amount is $4.50/month). There is **$0 in Modal compute while only editing**; Cloudflare hosting remains subject to the account's plan.
