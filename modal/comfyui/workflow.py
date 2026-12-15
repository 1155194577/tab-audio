from pathlib import PurePosixPath
import re


NODES = {
    "CheckpointLoaderSimple", "UNETLoader", "CLIPLoader", "DualCLIPLoader",
    "VAELoader", "CLIPTextEncode", "EmptyLatentImage", "EmptySD3LatentImage",
    "KSampler", "KSamplerAdvanced", "VAEDecode", "VAEDecodeTiled",
    "ModelSamplingSD3", "ModelSamplingAuraFlow", "ModelSamplingDiscrete",
    "FluxGuidance", "LoraLoader", "LoraLoaderModelOnly", "WanImageToVideo",
    "EmptyHunyuanLatentVideo", "CreateVideo", "SaveImage", "SaveVideo",
}
MODEL_INPUTS = {"ckpt_name", "unet_name", "clip_name", "clip_name1", "clip_name2", "vae_name", "lora_name"}
OUTPUT_NODES = {"image": "SaveImage", "video": "SaveVideo"}


def summarize_node_errors(response):
    summaries = []
    for node_id, error in response.get("node_errors", {}).items():
        skipped = ", ".join(sorted(set(error["dependent_outputs"])))
        messages = "; ".join(dict.fromkeys(reason["message"][:240] for reason in error["errors"]))
        summaries.append(f"Skipped output nodes {skipped} (node {node_id}: {messages}).")
    return summaries


def workflow_for_run(kind, graph):
    if kind not in OUTPUT_NODES or not isinstance(graph, dict) or not 1 <= len(graph) <= 100:
        raise ValueError("Provide a ComfyUI API-format workflow with 1–100 nodes.")
    nodes = {}
    output_count = 0
    for node_id, node in graph.items():
        if not re.fullmatch(r"[\w:.-]{1,80}", node_id, re.ASCII) or not isinstance(node, dict):
            raise ValueError("Invalid workflow node.")
        name = node.get("class_type")
        inputs = node.get("inputs")
        if not isinstance(name, str) or name not in NODES:
            raise ValueError("The workflow contains an unsupported node. Custom and online API nodes are disabled.")
        if not isinstance(inputs, dict):
            raise ValueError("Every workflow node needs an inputs object.")
        if name in OUTPUT_NODES.values():
            if name != OUTPUT_NODES[kind]:
                raise ValueError(f"Use {OUTPUT_NODES[kind]} for {kind} generation.")
            output_count += 1
            connector = "images" if kind == "image" else "video"
            inputs = {connector: inputs.get(connector), "filename_prefix": "ComfyUI"}
        for key, value in inputs.items():
            if isinstance(value, list):
                if (key in MODEL_INPUTS or len(value) != 2 or not isinstance(value[0], str)
                        or value[0] not in graph or type(value[1]) is not int or not 0 <= value[1] <= 20):
                    raise ValueError("Invalid workflow link.")
            elif type(value) not in (str, int, float, bool):
                raise ValueError("Node inputs must be values or API-format links.")
            if key in MODEL_INPUTS:
                if (not isinstance(value, str) or not re.fullmatch(r"[\w./ -]+\.safetensors", value)
                        or any(part in ("", ".", "..") for part in value.split("/"))
                        or PurePosixPath(value).is_absolute()):
                    raise ValueError("Model inputs must name a .safetensors file in the model volume.")
        if name == "SaveVideo":
            inputs.update({"format": "mp4", "format.codec": "h264"})
        nodes[node_id] = {"class_type": name, "inputs": inputs}
    if not 1 <= output_count <= 8:
        raise ValueError(f"Include 1–8 {OUTPUT_NODES[kind]} output nodes.")
    return nodes
