import hashlib
import os
from pathlib import Path
import tempfile
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, build_opener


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
}
HF_HOSTS = {
    "huggingface.co", "us.aws.cdn.hf.co", "eu.aws.cdn.hf.co", "cas-bridge.xethub.hf.co",
    "cdn-lfs.huggingface.co", "cdn-lfs-us-1.huggingface.co", "cdn-lfs-eu-1.huggingface.co",
}


def catalog(installed):
    entries = [
        {"id": key, "name": name, "kind": "model", "size": size, "installable": True,
         "installed": f"checkpoints/{filename}" in installed, "url": f"https://huggingface.co/Comfy-Org/{repo}",
         "note": "Large FP8 checkpoint. Check its license and GPU requirements before use."}
        for key, (name, repo, _, filename, size, _) in MODELS.items()
    ]
    for key, name, url, note in (
        ("hunyuan3d", "Hunyuan3D 2", "https://github.com/Tencent-Hunyuan/Hunyuan3D-2",
         "Requires a reviewed 3D workflow runtime and mesh outputs; not supported here yet."),
        ("trellis", "TRELLIS", "https://github.com/microsoft/TRELLIS",
         "Requires a reviewed 3D workflow runtime and mesh outputs; not supported here yet."),
        ("gaussian-splat", "Gaussian Splatting nodes", "https://github.com/graphdeco-inria/gaussian-splatting",
         "Requires a reviewed node pack and splat output support; not supported here yet."),
        ("minimax", "MiniMax Hailuo", "https://platform.minimax.io/",
         "Hosted video generation, not downloadable model weights. Requires provider credentials and online nodes."),
    ):
        entries.append({"id": key, "name": name, "kind": "integration", "url": url, "note": note,
                        "installable": False, "installed": False})
    return entries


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
