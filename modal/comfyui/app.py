from contextlib import aclosing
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
packs = modal.Volume.from_name("tab-audio-comfy-node-packs", create_if_missing=True)
outputs = modal.Volume.from_name("tab-audio-comfy-outputs", create_if_missing=True)
output_dir = Path("/job-outputs")
model_dir = Path("/models")
retention = 24 * 60 * 60
cutoff = 100 * 1024 * 1024
pack_dir = Path("/node-packs")
gpu_pack_dir = Path(comfy_dir) / "custom_nodes"
content_types = {
    "image": {".png": "image/png"}, "video": {".mp4": "video/mp4"},
    "3d": {".glb": "model/gltf-binary", ".ply": "application/x-ply", ".splat": "application/x-splat"},
}
pillow = "Pillow==12.2.0"
api_image = modal.Image.debian_slim(python_version="3.12").pip_install("fastapi==0.135.1", pillow)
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
    .run_commands(f"pip install -r {comfy_dir}/requirements.txt && rm -rf {comfy_dir}/models",
                  # The node-packs volume mounts at custom_nodes, so the image
                  # must not ship anything there (Modal refuses non-empty mounts).
                  f"rm -rf {comfy_dir}/custom_nodes")
    .pip_install("gguf==0.17.1", "sentencepiece==0.2.1", "protobuf==6.33.0")
    .add_local_python_source("workflow", "catalog")
)
triposr_revision = "107cefdc244c39106fa830359024f6a2f1c78871"
triposr_sha256 = "bcb414550dcfcb9f5ea6a7b9c12f2bbff889f5b4a564a493178393360d9034ec"
triposr_weights = "5b521936b01fbe1890f6f9baed0254ab6351c04a"
dino_revision = "f205d5d8e640a89a2b8ef0369670dfc37cc07fc2"
image_to_3d_gpu = (
    modal.Image.from_registry("nvidia/cuda:12.8.1-devel-ubuntu22.04", add_python="3.12")
    .apt_install("build-essential", "curl", "git", "libegl1", "libegl-mesa0", "libgl1", "libgl1-mesa-dri", "libgomp1")
    .pip_install("torch==2.10.0", index_url="https://download.pytorch.org/whl/cu128")
    .pip_install(
        pillow, "numpy==2.2.6", "omegaconf==2.3.0", "einops==0.8.1", "transformers==4.51.3",
        "huggingface-hub==0.36.0", "trimesh==4.8.3", "rembg[cpu]==2.0.67", "imageio==2.37.0",
        "xatlas==0.0.11", "moderngl==5.12.0", "cmake==3.31.6", "ninja==1.11.1.4",
        "scikit-build-core==1.2.1", "pybind11==2.13.6",
    )
    .env({
        "CC": "gcc", "CXX": "g++", "CUDA_HOME": "/usr/local/cuda", "TORCH_CUDA_ARCH_LIST": "8.9",
        "CMAKE_ARGS": "-DCMAKE_CUDA_ARCHITECTURES=89", "CMAKE_BUILD_PARALLEL_LEVEL": "2",
    })
    .run_commands(
        "pip install --no-build-isolation --no-deps "
        "git+https://github.com/tatsy/torchmcubes.git@a9ac95aa329957ba646e7bb057f825f5dfa77f38",
        "mkdir -p /opt/triposr /opt/triposr-weights",
        f"curl -fsSL https://codeload.github.com/VAST-AI-Research/TripoSR/tar.gz/{triposr_revision} -o /tmp/triposr.tgz",
        f"echo '{triposr_sha256}  /tmp/triposr.tgz' | sha256sum -c -",
        "tar -xf /tmp/triposr.tgz --strip-components=1 -C /opt/triposr && rm /tmp/triposr.tgz",
        "sed -i 's/create_context(standalone=True)/create_context(standalone=True, backend=\"egl\")/'"
        " /opt/triposr/tsr/bake_texture.py",
    )
    .env({"HF_HOME": "/opt/texture-hf", "U2NET_HOME": "/opt/texture-rembg"})
    .run_commands(
        "python -c \"from huggingface_hub import hf_hub_download; "
        f"[hf_hub_download('stabilityai/TripoSR', f, revision='{triposr_weights}', "
        "local_dir='/opt/triposr-weights') for f in ('config.yaml', 'model.ckpt')]; "
        f"hf_hub_download('facebook/dino-vitb16', 'config.json', revision='{dino_revision}')\"",
        "mkdir -p /opt/texture-hf/hub/models--facebook--dino-vitb16/refs && "
        f"printf %s {dino_revision} > /opt/texture-hf/hub/models--facebook--dino-vitb16/refs/main",
        "python -c \"import rembg; rembg.new_session('u2netp')\"",
    )
    .env({"HF_HUB_OFFLINE": "1", "LIBGL_ALWAYS_SOFTWARE": "1", "PYTHONPATH": "/opt/triposr"})
    .add_local_python_source("image_to_3d")
)


def comfy_request(path, payload=None):
    request = urllib.request.Request(
        "http://127.0.0.1:8188" + path,
        data=json.dumps(payload).encode() if payload is not None else None,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=5) as response:
        return json.load(response)


def generate(kind, graph, job_folder, owner=None):
    try:
        return generate_media(kind, graph, job_folder, owner)
    except (TimeoutError, ModalTimeoutError) as error:
        raise RuntimeError("ComfyUI generation timed out.") from error


def generate_media(kind, graph, job_folder, owner=None):
    from catalog import MODEL_FOLDERS, PACKS
    from workflow import summarize_node_errors

    with tempfile.TemporaryDirectory() as working:
        work = Path(working)
        extra_args = []
        ready = [pack["directory"] for pack in PACKS.values() if (gpu_pack_dir / pack["directory"] / ".installed").is_file()]
        if ready:
            extra_args.extend(["--whitelist-custom-nodes", *ready])
        if owner:
            paths = {folder: folder for folder in MODEL_FOLDERS if folder != "clip"}
            paths["base_path"] = f"{comfy_dir}/models/tenants/{owner}"
            paths["is_default"] = True
            paths["text_encoders"] = "text_encoders\nclip"
            config = work / "model-paths.yaml"
            config.write_text(json.dumps({"account": paths}))
            extra_args.extend(["--extra-model-paths-config", str(config)])
        with (work / "comfy.log").open("wb") as log:
            process = subprocess.Popen([
                "python", "main.py", "--listen", "127.0.0.1", "--port", "8188",
                "--disable-auto-launch", "--disable-all-custom-nodes", "--disable-partner-nodes",
                "--disable-metadata", "--input-directory", str(work / "input"),
                "--output-directory", str(work / "output"), "--temp-directory", str(work / "temp"),
                *extra_args,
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

        formats = content_types[kind]
        files = sorted(p for p in (work / "output").rglob("*")
                       if p.suffix in formats and p.is_file() and not p.is_symlink())
        if not 1 <= len(files) <= 8 or sum(p.stat().st_size for p in files) > cutoff:
            return {"status": "failed", "error": "Generate 1–8 outputs totaling at most 100 MiB.", "node_errors": node_errors}
        destination = output_dir / job_folder
        destination.mkdir()
        media = []
        for index, source in enumerate(files):
            shutil.copyfile(source, destination / str(index))
            media.append({"name": source.name, "type": formats[source.suffix], "size": source.stat().st_size})
        outputs.commit()
        return {"status": "completed", "folder": job_folder, "outputs": media, "node_errors": node_errors}


gpu_options = dict(image=gpu_image, cpu=1, min_containers=0, max_containers=2, scaledown_window=2,
                   volumes={f"{comfy_dir}/models": models.with_mount_options(read_only=True),
                            str(gpu_pack_dir): packs.with_mount_options(read_only=True),
                            str(output_dir): outputs}, block_network=True)


@app.function(gpu="L4", memory=16384, timeout=600, **gpu_options)
def generate_image(graph, job_folder, owner=None):
    models.reload()
    packs.reload()
    return generate("image", graph, job_folder, owner)


@app.function(gpu="L40S", memory=32768, timeout=900, **gpu_options)
def generate_video(graph, job_folder, owner=None):
    models.reload()
    packs.reload()
    return generate("video", graph, job_folder, owner)


@app.function(gpu="L40S", memory=32768, timeout=900, **gpu_options)
def generate_3d(graph, job_folder, owner):
    models.reload()
    packs.reload()
    return generate("3d", graph, job_folder, owner)


@app.function(image=image_to_3d_gpu, gpu="L4", cpu=2, memory=16384, timeout=900, max_containers=2,
              volumes={str(output_dir): outputs}, block_network=True)
def generate_image_to_3d(source, media_type, job_folder):
    from image_to_3d import GLB_LIMIT, textured_glb

    try:
        glb = textured_glb(source, media_type)
    except ValueError as error:
        return {"status": "failed", "error": str(error)}
    if len(glb) > GLB_LIMIT:
        return {"status": "failed", "error": "The textured model is larger than 32 MiB."}
    destination = output_dir / job_folder
    destination.mkdir()
    (destination / "0").write_bytes(glb)
    outputs.commit()
    return {"status": "completed", "folder": job_folder,
            "outputs": [{"name": "textured-model.glb", "type": "model/gltf-binary", "size": len(glb)}]}


@app.function(image=api_image.add_local_python_source("catalog"), timeout=3600, max_containers=1,
              volumes={str(model_dir): models})
def install_model(model_id, owner=None, url=None, folder=None):
    from catalog import download_model, download_user_model

    models.reload()
    try:
        if model_id is not None:
            download_model(model_id, model_dir)
            result = {}
        else:
            result = {"model": download_user_model(url, folder, model_dir / "tenants" / owner)}
    except ValueError as error:
        return {"status": "failed", "error": str(error)}
    except OSError:
        return {"status": "failed", "error": "Could not download the model. Verify that it is public and try again."}
    models.commit()
    return {"status": "completed", **result}


@app.function(image=api_image.add_local_python_source("catalog"), timeout=120, max_containers=1,
              volumes={str(pack_dir): packs})
def install_node_pack(pack_id):
    from catalog import install_pack

    packs.reload()
    try:
        install_pack(pack_id, pack_dir)
    except (OSError, ValueError):
        return {"status": "failed", "error": "The pinned custom-node package could not be installed."}
    packs.commit()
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


@app.function(image=api_image.add_local_python_source("workflow", "catalog", "image_to_3d"),
              secrets=[modal.Secret.from_name("tab-audio-comfyui", required_keys=["COMFY_MODAL_TOKEN"])])
@modal.asgi_app()
def api():
    return create_api(os.environ["COMFY_MODAL_TOKEN"].encode())


def create_api(token):
    from fastapi import FastAPI, HTTPException, Request
    from fastapi.concurrency import run_in_threadpool
    from fastapi.responses import JSONResponse, StreamingResponse
    from catalog import MODEL_FOLDERS, MODEL_SUFFIXES, MODELS, PACKS, catalog, model_source
    from image_to_3d import FORMATS, IMAGE_LIMIT, validate_image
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

    async def bounded_bytes(request, limit):
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > limit:
                raise HTTPException(413, "Request body is too large.")
            body.extend(chunk)
        return bytes(body)

    async def bounded_json(request, limit):
        try:
            return json.loads(await bounded_bytes(request, limit))
        except (ValueError, RecursionError) as error:
            raise HTTPException(400, "Invalid JSON request.") from error

    def submit(owner, call, expires):
        return {"job": f"{call.object_id}.{expires}.{sign(token, owner, call.object_id, expires)}"}

    async def installed_packs():
        entries = await packs.listdir.aio("/", recursive=True)
        paths = {entry.path.strip("/") for entry in entries}
        return {key for key, pack in PACKS.items() if f"{pack['directory']}/.installed" in paths}

    async def pack_nodes():
        return {node for key in await installed_packs() for node in PACKS[key]["nodes"]}

    job_response = {202: {"description": "Queued", "content": {"application/json": {"schema": {
        "type": "object", "required": ["job"], "properties": {"job": {"type": "string"}},
    }}}}}

    @web.post("/jobs", status_code=202, responses=job_response, openapi_extra={
        "requestBody": {"required": True, "content": {"application/json": {"schema": {
            "type": "object", "required": ["kind", "workflow"], "properties": {
                "kind": {"enum": ["image", "video", "3d"]}, "workflow": {"type": "object"},
            },
        }}}},
    })
    async def queue(request: Request):
        owner = owner_of(request)
        payload = await bounded_json(request, 256 * 1024)
        try:
            kind = payload.get("kind") if isinstance(payload, dict) else None
            if kind not in ("image", "video", "3d"):
                raise ValueError("Choose image, video, or 3D.")
            graph = workflow_for_run(kind, payload.get("workflow"), await pack_nodes())
        except (ValueError, RecursionError) as error:
            raise HTTPException(400, str(error)) from error
        expires = str(int(time.time()) + retention)
        folder = expires + "-" + uuid.uuid4().hex
        function = {"image": generate_image, "video": generate_video, "3d": generate_3d}[kind]
        call = await function.spawn.aio(graph, folder, owner)
        return submit(owner, call, expires)

    @web.post("/jobs/image-to-3d", status_code=202, responses=job_response, openapi_extra={
        "requestBody": {"required": True, "content": {
            media_type: {"schema": {"type": "string", "format": "binary"}} for media_type in FORMATS
        }},
    })
    async def queue_image_to_3d(request: Request):
        owner = owner_of(request)
        media_type = request.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
        if media_type not in FORMATS:
            raise HTTPException(400, "Send one PNG, JPEG, or WebP image.")
        source = await bounded_bytes(request, IMAGE_LIMIT)
        try:
            await run_in_threadpool(validate_image, source, media_type)
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        expires = str(int(time.time()) + retention)
        folder = expires + "-" + uuid.uuid4().hex
        call = await generate_image_to_3d.spawn.aio(source, media_type, folder)
        return submit(owner, call, expires)

    async def installed_models(owner=None):
        entries = await models.listdir.aio("/", recursive=True)
        prefix = f"tenants/{owner}/"
        names = set()
        for entry in entries:
            path = entry.path.strip("/")
            if not path.endswith(MODEL_SUFFIXES):
                continue
            if not path.startswith("tenants/"):
                names.add(path)
            elif owner and path.startswith(prefix):
                names.add(path[len(prefix):])
        return sorted(names)

    @web.get("/models")
    async def list_models(request: Request):
        return {"models": await installed_models(owner_of(request))}

    @web.get("/nodes")
    async def list_nodes(request: Request):
        owner_of(request)
        return {"nodes": sorted(NODES | await pack_nodes())}

    @web.get("/catalog")
    async def list_catalog(request: Request):
        owner_of(request)
        return {"entries": catalog(set(await installed_models()), await installed_packs()), "model_folders": MODEL_FOLDERS}

    @web.post("/nodes/install", status_code=202, responses=job_response, openapi_extra={
        "requestBody": {"required": True, "content": {"application/json": {"schema": {
            "type": "object", "required": ["id"], "properties": {"id": {"enum": sorted(PACKS)}},
        }}}},
    })
    async def queue_pack(request: Request):
        owner = owner_of(request)
        body = await bounded_json(request, 2048)
        pack_id = body.get("id") if isinstance(body, dict) else None
        if not isinstance(pack_id, str) or pack_id not in PACKS:
            raise HTTPException(400, "Choose a vetted custom-node pack from the catalog.")
        expires = str(int(time.time()) + retention)
        call = await install_node_pack.spawn.aio(pack_id)
        return submit(owner, call, expires)

    @web.post("/models/install", status_code=202, responses=job_response, openapi_extra={
        "requestBody": {"required": True, "content": {"application/json": {"schema": {
            "oneOf": [
                {"type": "object", "required": ["id"], "properties": {"id": {"enum": sorted(MODELS)}},
                 "additionalProperties": False},
                {"type": "object", "required": ["url", "folder"], "properties": {
                    "url": {"type": "string", "format": "uri"}, "folder": {"enum": list(MODEL_FOLDERS)},
                }, "additionalProperties": False},
            ],
        }}}},
    })
    async def queue_model(request: Request):
        owner = owner_of(request)
        body = await bounded_json(request, 4096)
        if isinstance(body, dict) and set(body) == {"id"} and isinstance(body["id"], str) and body["id"] in MODELS:
            args = (body["id"],)
        elif isinstance(body, dict) and set(body) == {"url", "folder"}:
            try:
                model_source(body["url"], body["folder"])
            except ValueError as error:
                raise HTTPException(400, str(error)) from error
            args = (None, owner, body["url"], body["folder"])
        else:
            raise HTTPException(400, "Specify a catalog model ID or a Hugging Face URL and model folder.")
        expires = str(int(time.time()) + retention)
        call = await install_model.spawn.aio(*args)
        return submit(owner, call, expires)

    @web.get("/jobs/{job}")
    def status(job: str, request: Request):
        return {key: value for key, value in result_for(job, request).items() if key != "folder"}

    output_formats = {mime: {"schema": {"type": "string", "format": "binary"}}
                      for formats in content_types.values() for mime in formats.values()}

    @web.get("/jobs/{job}/outputs/{index}", response_class=StreamingResponse, responses={
        200: {"content": output_formats},
        206: {"description": "Partial media file", "content": output_formats},
        416: {"description": "Unsatisfiable byte range"},
    }, openapi_extra={"parameters": [{"name": "Range", "in": "header", "schema": {"type": "string"}}]})
    async def output(job: str, index: int, request: Request):
        result = result_for(job, request)
        if result["status"] != "completed" or not 0 <= index < len(result.get("outputs", [])):
            raise HTTPException(404, "Output not found.")
        item = result["outputs"][index]
        path = f"/{result['folder']}/{index}"
        size = item.get("size")
        if size is None:
            entries = await outputs.listdir.aio(path)
            if not entries:
                raise HTTPException(404, "Output not found.")
            size = entries[0].size
        headers = {"Accept-Ranges": "bytes", "Content-Length": str(size)}
        byte_range = request.headers.get("range")
        if not byte_range:
            return StreamingResponse(outputs.read_file.aio(path), headers=headers, media_type=item["type"])
        match = re.fullmatch(r"bytes=([0-9]{0,20})-([0-9]{0,20})", byte_range)
        start, end = size, size - 1
        if match:
            first, last = match.groups()
            if first:
                start = int(first)
                end = min(end, int(last)) if last else end
            elif last:
                start = max(0, size - int(last))
        if start > end:
            return JSONResponse({"error": "Unsatisfiable byte range."}, status_code=416,
                                headers={"Accept-Ranges": "bytes", "Content-Range": f"bytes */{size}"})
        headers.update({"Content-Length": str(end - start + 1), "Content-Range": f"bytes {start}-{end}/{size}"})

        async def partial():
            offset = 0
            async with aclosing(outputs.read_file.aio(path)) as stream:
                async for chunk in stream:
                    end_offset = offset + len(chunk)
                    if end_offset > start:
                        yield chunk[max(0, start - offset):end + 1 - offset]
                    if end_offset > end:
                        break
                    offset = end_offset

        return StreamingResponse(partial(), status_code=206, headers=headers, media_type=item["type"])

    return web


@app.function(schedule=modal.Period(hours=1))
def prune_outputs():
    now = time.time()
    for entry in outputs.listdir("/"):
        name = entry.path.strip("/")
        if re.fullmatch(r"\d{10}-[a-f0-9]{32}", name) and int(name[:10]) <= now:
            outputs.remove_file("/" + name, recursive=True)
