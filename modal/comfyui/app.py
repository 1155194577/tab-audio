import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid

import modal
from modal.exception import FunctionTimeoutError, OutputExpiredError, TimeoutError as ModalTimeoutError


app = modal.App("tab-audio-comfyui")
comfy_dir = "/opt/ComfyUI"
comfy_tag = "v0.48.0"
comfy_sha256 = "f0d3e71f5b14e497b7eb999597ecbf5fa03200613437133b26b7c9528ed83cbc"
models = modal.Volume.from_name("tab-audio-comfy-models", create_if_missing=True)
outputs = modal.Volume.from_name("tab-audio-comfy-outputs", create_if_missing=True)
output_dir = Path("/job-outputs")
model_dir = Path("/models")
retention = 24 * 60 * 60
cutoff = 100 * 1024 * 1024
content_types = {"image": ("*.png", "image/png"), "video": ("*.mp4", "video/mp4")}
api_image = modal.Image.debian_slim(python_version="3.12").pip_install("fastapi==0.135.1")
gpu_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("curl", "ffmpeg", "libgl1", "libglib2.0-0")
    .run_commands(
        f"mkdir -p {comfy_dir}",
        f"curl -fsSL https://codeload.github.com/Comfy-Org/ComfyUI/tar.gz/refs/tags/{comfy_tag} -o /tmp/comfy.tgz",
        f"echo '{comfy_sha256}  /tmp/comfy.tgz' | sha256sum -c -",
        f"tar -xf /tmp/comfy.tgz --strip-components=1 -C {comfy_dir} && rm /tmp/comfy.tgz",
    )
    .pip_install("torch==2.10.0", "torchvision==0.25.0", index_url="https://download.pytorch.org/whl/cu128")
    .run_commands(f"pip install -r {comfy_dir}/requirements.txt && rm -rf {comfy_dir}/models")
    .add_local_python_source("workflow")
)


def comfy_request(path, payload=None):
    request = urllib.request.Request(
        "http://127.0.0.1:8188" + path,
        data=json.dumps(payload).encode() if payload is not None else None,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=5) as response:
        return json.load(response)


def generate(kind, graph, job_folder):
    try:
        return generate_media(kind, graph, job_folder)
    except (TimeoutError, ModalTimeoutError) as error:
        raise RuntimeError("ComfyUI generation timed out.") from error


def generate_media(kind, graph, job_folder):
    from workflow import summarize_node_errors

    with tempfile.TemporaryDirectory() as working:
        work = Path(working)
        with (work / "comfy.log").open("wb") as log:
            process = subprocess.Popen([
                "python", "main.py", "--listen", "127.0.0.1", "--port", "8188",
                "--disable-auto-launch", "--disable-all-custom-nodes", "--disable-partner-nodes",
                "--disable-metadata", "--input-directory", str(work / "input"),
                "--output-directory", str(work / "output"), "--temp-directory", str(work / "temp"),
            ], cwd=comfy_dir, stdout=log, stderr=subprocess.STDOUT)
            try:
                for _ in range(90):
                    if process.poll() is not None:
                        raise RuntimeError("ComfyUI could not start.")
                    try:
                        comfy_request("/system_stats")
                        break
                    except OSError:
                        time.sleep(1)
                else:
                    raise RuntimeError("ComfyUI did not start in time.")
                try:
                    queued = comfy_request("/prompt", {"prompt": graph})
                except urllib.error.HTTPError as error:
                    if error.code != 400:
                        raise
                    with error:
                        queued = json.load(error)
                node_errors = summarize_node_errors(queued, graph)
                prompt_id = queued.get("prompt_id")
                if not prompt_id:
                    return {"status": "failed", "error": "ComfyUI rejected the workflow. Check node inputs and installed models.",
                            "node_errors": node_errors}
                while process.poll() is None:
                    result = comfy_request(f"/history/{prompt_id}").get(prompt_id)
                    if result:
                        if result.get("status", {}).get("status_str") != "success":
                            return {"status": "failed", "error": "ComfyUI could not run the workflow. Check models and try smaller settings.",
                                    "node_errors": node_errors}
                        break
                    time.sleep(1)
                else:
                    raise RuntimeError("ComfyUI stopped before finishing.")
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()

        pattern, mime = content_types[kind]
        files = sorted((work / "output").glob(pattern))
        if not 1 <= len(files) <= 8 or sum(p.stat().st_size for p in files) > cutoff:
            return {"status": "failed", "error": "Generate 1–8 outputs totaling at most 100 MiB.", "node_errors": node_errors}
        destination = output_dir / job_folder
        destination.mkdir()
        media = []
        for index, source in enumerate(files):
            shutil.copyfile(source, destination / str(index))
            media.append({"name": source.name, "type": mime})
        outputs.commit()
        return {"status": "completed", "folder": job_folder, "outputs": media, "node_errors": node_errors}


gpu_options = dict(image=gpu_image, cpu=1, min_containers=0, max_containers=2, scaledown_window=2,
                   volumes={f"{comfy_dir}/models": models.with_mount_options(read_only=True),
                            str(output_dir): outputs}, block_network=True)


@app.function(gpu="L4", memory=16384, timeout=600, **gpu_options)
def generate_image(graph, job_folder):
    models.reload()
    return generate("image", graph, job_folder)


@app.function(gpu="L40S", memory=32768, timeout=900, **gpu_options)
def generate_video(graph, job_folder):
    models.reload()
    return generate("video", graph, job_folder)


@app.function(image=api_image.add_local_python_source("catalog"), timeout=3600, max_containers=1,
              volumes={str(model_dir): models})
def install_model(model_id):
    from catalog import download_model

    models.reload()
    try:
        download_model(model_id, model_dir)
    except (OSError, ValueError):
        return {"status": "failed", "error": "The pinned model download failed. Try again later."}
    models.commit()
    return {"status": "completed"}


def sign(token, owner, call_id, expires):
    return hmac.new(token, f"{owner}:{call_id}:{expires}".encode(), hashlib.sha256).hexdigest()


def poll_job(call_id):
    try:
        return modal.FunctionCall.from_id(call_id).get(timeout=0)
    except (FunctionTimeoutError, OutputExpiredError):
        return {"status": "failed", "error": "Generation timed out or the job expired."}
    except (TimeoutError, ModalTimeoutError):
        return {"status": "running"}
    except Exception:
        return {"status": "failed", "error": "Generation stopped or the job expired."}


@app.function(image=api_image.add_local_python_source("workflow", "catalog"),
              secrets=[modal.Secret.from_name("tab-audio-comfyui", required_keys=["COMFY_MODAL_TOKEN"])])
@modal.asgi_app()
def api():
    return create_api(os.environ["COMFY_MODAL_TOKEN"].encode())


def create_api(token):
    from fastapi import FastAPI, HTTPException, Request
    from fastapi.responses import JSONResponse, StreamingResponse
    from catalog import MODELS, catalog
    from workflow import NODES, workflow_for_run

    web = FastAPI(title="Tab Audio ComfyUI Backend", version="1.1.0", docs_url=None, redoc_url=None)
    openapi = web.openapi

    def backend_openapi():
        schema = openapi()
        schema.setdefault("components", {})["securitySchemes"] = {
            "ServiceToken": {"type": "http", "scheme": "bearer"},
            "JobOwner": {"type": "apiKey", "in": "header", "name": "X-Comfy-Owner",
                         "description": "A 64-character lowercase hex account identifier supplied by the trusted proxy."},
        }
        schema["security"] = [{"ServiceToken": [], "JobOwner": []}]
        return schema

    web.openapi = backend_openapi

    def owner_of(request):
        received = request.headers.get("Authorization", "").encode()
        owner = request.headers.get("X-Comfy-Owner", "")
        if not hmac.compare_digest(received, b"Bearer " + token) or not re.fullmatch(r"[a-f0-9]{64}", owner):
            raise HTTPException(401, "Unauthorized.")
        return owner

    def result_for(job, request):
        owner = owner_of(request)
        match = re.fullmatch(r"(fc-[A-Z0-9]+)\.(\d{10})\.([a-f0-9]{64})", job)
        if not match:
            raise HTTPException(404, "Job not found.")
        call_id, expires, signature = match.groups()
        if not hmac.compare_digest(sign(token, owner, call_id, expires), signature) or int(expires) <= time.time():
            raise HTTPException(404, "Job not found or expired.")
        return poll_job(call_id)

    @web.exception_handler(HTTPException)
    async def http_error(request, error):
        return JSONResponse({"error": error.detail}, status_code=error.status_code)

    async def bounded_json(request, limit):
        try:
            body = bytearray()
            async for chunk in request.stream():
                if len(body) + len(chunk) > limit:
                    raise HTTPException(413, "Request body is too large.")
                body.extend(chunk)
            return json.loads(body)
        except (ValueError, RecursionError) as error:
            raise HTTPException(400, "Invalid JSON request.") from error

    def submit(owner, call, expires):
        return {"job": f"{call.object_id}.{expires}.{sign(token, owner, call.object_id, expires)}"}

    job_response = {202: {"description": "Queued", "content": {"application/json": {"schema": {
        "type": "object", "required": ["job"], "properties": {"job": {"type": "string"}},
    }}}}}

    @web.post("/jobs", status_code=202, responses=job_response, openapi_extra={
        "requestBody": {"required": True, "content": {"application/json": {"schema": {
            "type": "object", "required": ["kind", "workflow"], "properties": {
                "kind": {"enum": ["image", "video"]}, "workflow": {"type": "object"},
            },
        }}}},
    })
    async def queue(request: Request):
        owner = owner_of(request)
        payload = await bounded_json(request, 256 * 1024)
        try:
            kind = payload.get("kind") if isinstance(payload, dict) else None
            if kind not in ("image", "video"):
                raise ValueError("Choose image or video.")
            graph = workflow_for_run(kind, payload.get("workflow"))
        except (ValueError, RecursionError) as error:
            raise HTTPException(400, str(error)) from error
        expires = str(int(time.time()) + retention)
        folder = expires + "-" + uuid.uuid4().hex
        function = generate_image if kind == "image" else generate_video
        call = await function.spawn.aio(graph, folder)
        return submit(owner, call, expires)

    async def installed_models():
        entries = await models.listdir.aio("/", recursive=True)
        return sorted(entry.path.strip("/") for entry in entries if entry.path.endswith(".safetensors"))

    @web.get("/models")
    async def list_models(request: Request):
        owner_of(request)
        return {"models": await installed_models()}

    @web.get("/nodes")
    def list_nodes(request: Request):
        owner_of(request)
        return {"nodes": sorted(NODES)}

    @web.get("/catalog")
    async def list_catalog(request: Request):
        owner_of(request)
        return {"entries": catalog(set(await installed_models()))}

    @web.post("/models/install", status_code=202, responses=job_response, openapi_extra={
        "requestBody": {"required": True, "content": {"application/json": {"schema": {
            "type": "object", "required": ["id"], "properties": {"id": {"enum": sorted(MODELS)}},
        }}}},
    })
    async def queue_model(request: Request):
        owner = owner_of(request)
        body = await bounded_json(request, 2048)
        model_id = body.get("id") if isinstance(body, dict) else None
        if not isinstance(model_id, str) or model_id not in MODELS:
            raise HTTPException(400, "Choose an installable model from the catalog.")
        expires = str(int(time.time()) + retention)
        call = await install_model.spawn.aio(model_id)
        return submit(owner, call, expires)

    @web.get("/jobs/{job}")
    def status(job: str, request: Request):
        return {key: value for key, value in result_for(job, request).items() if key != "folder"}

    @web.get("/jobs/{job}/outputs/{index}", response_class=StreamingResponse, responses={
        200: {"content": {kind: {"schema": {"type": "string", "format": "binary"}}
                          for _, kind in content_types.values()}},
    })
    def output(job: str, index: int, request: Request):
        result = result_for(job, request)
        if result["status"] != "completed" or not 0 <= index < len(result.get("outputs", [])):
            raise HTTPException(404, "Output not found.")
        return StreamingResponse(outputs.read_file.aio(f"/{result['folder']}/{index}"),
                                 media_type=result["outputs"][index]["type"])

    return web


@app.function(schedule=modal.Period(hours=1))
def prune_outputs():
    now = time.time()
    for entry in outputs.listdir("/"):
        name = entry.path.strip("/")
        if re.fullmatch(r"\d{10}-[a-f0-9]{32}", name) and int(name[:10]) <= now:
            outputs.remove_file("/" + name, recursive=True)
