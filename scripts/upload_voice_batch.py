"""Upload WAV files to Tab Audio without passing base64 audio through the agent's context."""

import argparse
import base64
import json
import os
from pathlib import Path
import urllib.request

MAX_FILE = 8 * 1024 * 1024
MAX_BATCH = 16 * 1024 * 1024


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wav", type=Path, nargs="+", help="Local WAV files, 1–4 per batch")
    parser.add_argument("--glossary", action="append", default=[], help="Expected name or term (repeatable)")
    parser.add_argument("--endpoint", default="https://tab-audio.1155194577.workers.dev/mcp")
    args = parser.parse_args()
    key = os.environ.get("TAB_AUDIO_API_KEY")
    if not key:
        parser.error("Set the TAB_AUDIO_API_KEY environment variable.")
    if not 1 <= len(args.wav) <= 4:
        parser.error("Choose 1–4 WAV files.")
    files = []
    size = 0
    for path in args.wav:
        try:
            with path.open("rb") as f:
                wav = f.read(MAX_FILE + 1)
        except OSError as error:
            parser.error(str(error))
        size += len(wav)
        if len(wav) > MAX_FILE or size > MAX_BATCH:
            parser.error("Limit: 8 MiB per file and 16 MiB per batch.")
        files.append({"name": path.name, "wav_base64": base64.b64encode(wav).decode("ascii")})

    def rpc(method, params=None, notification=False):
        payload = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            payload["params"] = params
        if not notification:
            payload["id"] = 1
        request = urllib.request.Request(args.endpoint, json.dumps(payload).encode(), headers={
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18",
        })
        request.add_unredirected_header("Authorization", f"Bearer {key}")
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                if notification and response.status == 202:
                    return
                body = json.load(response)
        except (OSError, ValueError) as error:
            parser.exit(1, f"Upload request failed: {error}\n")
        if "error" in body:
            parser.exit(1, f"{body['error']['message']}\n")
        result = body["result"]
        if result.get("isError"):
            parser.exit(1, f"{result['content'][0]['text']}\n")
        return result

    rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                       "clientInfo": {"name": "tab-audio-batch", "version": "1.0"}})
    rpc("notifications/initialized", notification=True)
    uploaded = rpc("tools/call", {
        "name": "upload_audio_batch", "arguments": {"files": files, "glossary": args.glossary},
    })
    print(json.dumps(uploaded["structuredContent"], indent=2))


if __name__ == "__main__":
    main()
