from pathlib import PurePosixPath
import re


NODES = {
    "CheckpointLoaderSimple", "UNETLoader", "CLIPLoader", "DualCLIPLoader",
    "VAELoader", "CLIPTextEncode", "EmptyLatentImage", "EmptySD3LatentImage",
    "KSampler", "KSamplerAdvanced", "VAEDecode", "VAEDecodeTiled",
    "ModelSamplingSD3", "ModelSamplingAuraFlow", "ModelSamplingDiscrete",
    "FluxGuidance", "LoraLoader", "LoraLoaderModelOnly", "WanImageToVideo",
    "EmptyHunyuanLatentVideo", "CreateVideo", "SaveImage", "SaveVideo",
    "ImageOnlyCheckpointLoader", "CLIPVisionEncode", "EmptyLatentHunyuan3Dv2", "EmptyImage",
    "Hunyuan3Dv2Conditioning", "VAEDecodeHunyuan3D", "VoxelToMesh", "SaveGLB",
}
MODEL_INPUTS = {"ckpt_name", "unet_name", "clip_name", "clip_name1", "clip_name2", "clip_name3", "clip_name4", "vae_name", "lora_name"}
OUTPUT_NODES = {"image": ("SaveImage", "images"), "video": ("SaveVideo", "video"), "3d": ("SaveGLB", "mesh")}
OUTPUT_CLASSES = {node for node, _ in OUTPUT_NODES.values()}


def upstream_nodes(graph, output_id):
    visited = set()
    pending = [output_id]
    while pending:
        node_id = pending.pop()
        if node_id not in visited and node_id in graph:
            visited.add(node_id)
            pending.extend(value[0] for value in graph[node_id]["inputs"].values() if isinstance(value, list))
    return visited


def summarize_node_errors(response, graph):
    errors = response.get("node_errors", {})
    ancestors = {
        output_id: upstream_nodes(graph, output_id)
        for output_id in {output for error in errors.values() for output in error["dependent_outputs"]}
    }
    summaries = []
    for node_id, error in errors.items():
        skipped = ", ".join(sorted({output for output in error["dependent_outputs"] if node_id in ancestors[output]}))
        if not skipped:
            continue
        messages = "; ".join(dict.fromkeys(reason["message"][:240] for reason in error["errors"]))
        summaries.append(f"Skipped output nodes {skipped} (node {node_id}: {messages}).")
    return summaries


def workflow_for_run(kind, graph, pack_nodes=frozenset()):
    if kind not in OUTPUT_NODES or not isinstance(graph, dict) or not 1 <= len(graph) <= 100:
        raise ValueError("Provide a ComfyUI API-format workflow with 1–100 nodes.")
    nodes = {}
    output_count = 0
    output_node, connector = OUTPUT_NODES[kind]
    for node_id, node in graph.items():
        if not re.fullmatch(r"[\w:.-]{1,80}", node_id, re.ASCII) or not isinstance(node, dict):
            raise ValueError("Invalid workflow node.")
        name = node.get("class_type")
        inputs = node.get("inputs")
        if not isinstance(name, str) or (name not in NODES and name not in pack_nodes):
            raise ValueError("The workflow contains an unsupported node. Only built-in and installed catalog nodes are allowed.")
        if not isinstance(inputs, dict):
            raise ValueError("Every workflow node needs an inputs object.")
        if name in OUTPUT_CLASSES:
            if name != output_node:
                raise ValueError(f"Use {output_node} for {kind} generation.")
            output_count += 1
            inputs = {connector: inputs.get(connector), "filename_prefix": "ComfyUI"}
        for key, value in inputs.items():
            if isinstance(value, list):
                if (key in MODEL_INPUTS or len(value) != 2 or not isinstance(value[0], str)
                        or value[0] not in graph or type(value[1]) is not int or not 0 <= value[1] <= 20):
                    raise ValueError("Invalid workflow link.")
            elif type(value) not in (str, int, float, bool):
                raise ValueError("Node inputs must be values or API-format links.")
            if key in MODEL_INPUTS:
                allowed_suffix = r"(?:safetensors|gguf)" if name in pack_nodes else "safetensors"
                if (not isinstance(value, str) or not re.fullmatch(rf"[\w./ -]+\.{allowed_suffix}", value)
                        or any(part in ("", ".", "..") for part in value.split("/"))
                        or PurePosixPath(value).is_absolute()):
                    raise ValueError("Model inputs must name a supported model file in the model volume.")
        if name == "SaveVideo":
            inputs.update({"format": "mp4", "format.codec": "h264"})
        nodes[node_id] = {"class_type": name, "inputs": inputs}
    if not 1 <= output_count <= 8:
        raise ValueError(f"Include 1–8 {output_node} output nodes.")
    return nodes
