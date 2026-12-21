import hashlib
from io import BytesIO
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile
from urllib.parse import unquote, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, build_opener
from zipfile import ZipFile


MODELS = {
    "flux-schnell": (
        "Flux.1 Schnell", "Flux-1-Schnell", "d31e04067066d92c55ece2b01748dcc337725d7a",
        "flux1-schnell-fp8.safetensors", 17236328572,
        "ead426278b49030e9da5df862994f25ce94ab2ee4df38b556ddddb3db093bf72",
    ),
    "flux-dev": (
        "Flux.1 Dev", "Flux-1-Dev", "10cf201a3d49f7ff4de84d6a97d6a32cdfa8cb86",
        "flux1-dev-fp8.safetensors", 17246524772,
        "8e91b68084b53a7fc44ed2a3756d821e355ac1a7b6fe29be760c1db532f3d88a",
    ),
    "hunyuan3d": (
        "Hunyuan3D 2.1 checkpoint", "Hunyuan-3D-2.1", "d28dcff0eb85a3740955e24cb1d53def66591278",
        "hunyuan_3d_v2.1.safetensors", 7365943290,
        "5f21e98a6cb99b13b5e224abaee33929570fff7af2b6a0060001559a04ba9d72",
    ),
}
PACKS = {
    "gguf": {
        "directory": "ComfyUI-GGUF", "repo": "city96/ComfyUI-GGUF",
        "commit": "6ea2651e7df66d7585f6ffee804b20e92fb38b8a",
        "sha256": "aad273a0b774684285b4496f6edff7e2293bd29d71ef89926d6861bfdf4947ac",
        "nodes": {"UnetLoaderGGUF", "UnetLoaderGGUFAdvanced", "CLIPLoaderGGUF", "DualCLIPLoaderGGUF",
                  "TripleCLIPLoaderGGUF", "QuadrupleCLIPLoaderGGUF"},
    },
}
HF_HOSTS = {
    "huggingface.co", "us.aws.cdn.hf.co", "eu.aws.cdn.hf.co", "cas-bridge.xethub.hf.co",
    "cdn-lfs.huggingface.co", "cdn-lfs-us-1.huggingface.co", "cdn-lfs-eu-1.huggingface.co",
}
MODEL_FOLDERS = ("checkpoints", "diffusion_models", "loras", "vae", "text_encoders", "clip",
                 "clip_vision", "controlnet", "embeddings", "upscale_models")
GGUF_FOLDERS = ("diffusion_models", "text_encoders", "clip")
MAX_MODEL = 25 * 1024**3
TENANT_LIMIT = 50 * 1024**3
MODEL_SUFFIXES = (".safetensors", ".gguf")


def model_source(url, folder):
    if not isinstance(url, str) or len(url) > 2048 or folder not in MODEL_FOLDERS:
        raise ValueError("Choose a supported model folder and a Hugging Face resolve URL.")
    parsed = urlsplit(url)
    parts = unquote(parsed.path).split("/")[1:]
    resolve = 2 if len(parts) >= 5 and parts[2] == "resolve" else 1
    if (parsed.scheme != "https" or parsed.netloc != "huggingface.co" or parsed.fragment
            or parsed.query not in ("", "download=true") or len(parts) < resolve + 3 or parts[resolve] != "resolve"
            or any(not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9._-]{0,179}", part) for part in parts)
            or not parts[-1].endswith(MODEL_SUFFIXES)):
        raise ValueError("Use a public Hugging Face resolve URL ending in .safetensors or .gguf.")
    filename = parts[-1]
    if filename.endswith(".gguf") and folder not in GGUF_FOLDERS:
        raise ValueError("GGUF models must go in diffusion_models, text_encoders, or clip.")
    return filename


def looks_like_model(filename, data):
    if filename.endswith(".gguf"):
        return len(data) >= 24 and data.startswith(b"GGUF") and int.from_bytes(data[4:8], "little") in (2, 3)
    return len(data) >= 9 and 2 <= int.from_bytes(data[:8], "little") <= 100_000_000 and data[8:9] == b"{"


def download_user_model(url, folder, root):
    filename = model_source(url, folder)
    root = Path(root)
    relative = Path(folder) / "account" / folder / filename
    target = root / relative
    if target.exists():
        raise ValueError("A model with that name is already installed in this folder.")
    used = sum(p.stat().st_size for p in root.rglob("*") if p.suffix in MODEL_SUFFIXES and p.is_file())
    limit = min(MAX_MODEL, TENANT_LIMIT - used)
    target.parent.mkdir(parents=True, exist_ok=True)
    opener = build_opener(ProxyHandler({}), DownloadRedirect())
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        partial = Path(temp) / "download"
        with opener.open(url, timeout=60) as response, partial.open("wb") as file:
            length = response.headers.get("Content-Length")
            if length is not None and (not length.isdecimal() or not 0 < int(length) <= limit):
                raise ValueError("Model exceeds the 25 GiB file or 50 GiB account limit.")
            chunk = response.read(1024 * 1024)
            if not looks_like_model(filename, chunk):
                raise ValueError("The download does not look like the requested model format.")
            size = 0
            while chunk:
                size += len(chunk)
                if size > limit:
                    raise ValueError("Model exceeds the 25 GiB file or 50 GiB account limit.")
                file.write(chunk)
                chunk = response.read(1024 * 1024)
            if length is not None and size != int(length):
                raise ValueError("The download ended before the declared size.")
        os.replace(partial, target)
    return relative.as_posix()


def catalog(installed, installed_packs=()):
    entries = [
        {"id": key, "name": name, "kind": "model", "size": size, "installable": True,
         "installed": f"checkpoints/{filename}" in installed, "url": f"https://huggingface.co/Comfy-Org/{repo}",
         "note": ("Official ComfyUI repackage for the built-in Hunyuan3D workflow."
                  if key == "hunyuan3d" else "Large FP8 checkpoint. Check its license and GPU requirements before use.")}
        for key, (name, repo, _, filename, size, _) in MODELS.items()
    ]
    entries.extend({
        "id": key, "name": pack["directory"], "kind": "node", "installed": key in installed_packs,
        "installable": True, "url": f"https://github.com/{pack['repo']}/tree/{pack['commit']}",
        "note": "Pinned GGUF model loaders for diffusion models and text encoders.",
    } for key, pack in PACKS.items())
    for key, name, url, note in (
        ("trellis", "TRELLIS", "https://github.com/microsoft/TRELLIS",
         "Requires a reviewed 3D workflow runtime and mesh outputs; not supported here yet."),
        ("gaussian-splat", "Gaussian Splatting nodes", "https://github.com/graphdeco-inria/gaussian-splatting",
         "Requires a reviewed node pack to generate splats. The studio can preview supported splat outputs."),
        ("minimax", "MiniMax Hailuo", "https://platform.minimax.io/",
         "Hosted video generation, not downloadable model weights. Requires provider credentials and online nodes."),
    ):
        entries.append({"id": key, "name": name, "kind": "integration", "url": url, "note": note,
                        "installable": False, "installed": False})
    return entries


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def install_pack(pack_id, root):
    pack = PACKS[pack_id]
    root = Path(root)
    destination = root / pack["directory"]
    if (destination / ".installed").is_file():
        return
    cap = 12 * 1024**2
    url = f"https://codeload.github.com/{pack['repo']}/zip/{pack['commit']}"
    with build_opener(ProxyHandler({}), NoRedirect()).open(url, timeout=30) as response:
        data = response.read(cap + 1)
    if len(data) > cap or hashlib.sha256(data).hexdigest() != pack["sha256"]:
        raise ValueError("Custom node archive did not match the pinned release.")
    with ZipFile(BytesIO(data)) as archive, tempfile.TemporaryDirectory(dir=root) as temp:
        stage = Path(temp) / "pack"
        stage.mkdir()
        expanded = 0
        for member in archive.infolist():
            parts = member.filename.rstrip("/").split("/")
            if len(parts) == 1 and member.is_dir():
                continue
            if (len(parts) < 2 or parts[0] != f"{pack['directory']}-{pack['commit']}"
                    or any(not re.fullmatch(r"[A-Za-z0-9_. -]+", part) or part in (".", "..") for part in parts[1:])
                    or stat.S_ISLNK(member.external_attr >> 16)):
                raise ValueError("Custom node archive contains an invalid path.")
            expanded += member.file_size
            if expanded > cap:
                raise ValueError("Custom node archive exceeds its unpacked size limit.")
            if not member.is_dir():
                target = stage.joinpath(*parts[1:])
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(member) as source, target.open("xb") as out:
                    shutil.copyfileobj(source, out)
        if not (stage / "__init__.py").is_file():
            raise ValueError("Custom node package has no entry point.")
        (stage / ".installed").touch()
        os.replace(stage, destination)


class DownloadRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        url = urlsplit(newurl)
        if (url.scheme != "https" or url.hostname not in HF_HOSTS
                or url.netloc != url.hostname or url.fragment):
            raise ValueError("Model host redirected outside the download allowlist.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download_model(model_id, root):
    _, repo, revision, filename, expected_size, expected_digest = MODELS[model_id]
    target = Path(root) / "checkpoints" / filename
    target.parent.mkdir(exist_ok=True)
    if target.is_file() and target.stat().st_size == expected_size:
        with target.open("rb") as installed:
            if hashlib.file_digest(installed, "sha256").hexdigest() == expected_digest:
                return
    url = f"https://huggingface.co/Comfy-Org/{repo}/resolve/{revision}/{filename}"
    opener = build_opener(ProxyHandler({}), DownloadRedirect())
    size = 0
    digest = hashlib.sha256()
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        partial = Path(temp) / "download"
        with opener.open(url, timeout=60) as response, partial.open("wb") as file:
            for chunk in iter(lambda: response.read(1024 * 1024), b""):
                size += len(chunk)
                if size > expected_size:
                    raise ValueError("Model download exceeds its expected size.")
                digest.update(chunk)
                file.write(chunk)
        if size != expected_size or digest.hexdigest() != expected_digest:
            raise ValueError("Model download did not match the pinned checksum.")
        os.replace(partial, target)
