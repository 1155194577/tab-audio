"""JSONL worker for the upstream CPU SpeechTokenizer model."""

import contextlib
import json
import math
import sys


def run(config, weights):
    with contextlib.redirect_stdout(sys.stderr):
        import torch
        from speechtokenizer import SpeechTokenizer

        torch.set_num_threads(min(torch.get_num_threads(), 4))
        with open(config, encoding="utf-8") as source:
            settings = json.load(source)
        model = SpeechTokenizer(settings)
        model.load_state_dict(torch.load(weights, map_location="cpu", weights_only=True))
        model.eval()

    hop = math.prod(settings["strides"])
    send(dict(sample_rate=settings["sample_rate"], hop=hop,
              codebooks=settings["n_q"], vocabulary=settings["codebook_size"]))
    with torch.inference_mode():
        for line in sys.stdin:
            try:
                request = json.loads(line)
                with contextlib.redirect_stdout(sys.stderr):
                    if "encode" in request:
                        pcm = torch.tensor(request["encode"], dtype=torch.float32)
                        pcm = torch.nn.functional.pad(pcm, (0, -len(pcm) % hop))
                        result = model.encode(pcm.view(1, 1, -1))[:, 0, :].T.tolist()
                    else:
                        codes = torch.tensor(request["decode"], dtype=torch.long)
                        result = model.decode(codes.T.unsqueeze(1)).reshape(-1).tolist()
                send(result)
            except Exception as error:
                send({"error": str(error)})


def send(value):
    print(json.dumps(value, separators=(",", ":"), allow_nan=False), flush=True)


if __name__ == "__main__":
    try:
        run(*sys.argv[1:])
    except Exception as error:
        send({"error": str(error)})
