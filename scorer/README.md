# Jev-Tiny CPU scorer

This optional service uses the native Jev Score head via a pinned community
INT8 ONNX export. The original and converted weights are **CC BY-NC-SA 4.0**;
they are not bundled with tab-audio. Use the prototype only for noncommercial
evaluation and review the model terms before distributing or deploying it.

From the repository root, using Python 3.10+:

```sh
python3 -m venv "$HOME/.venvs/tab-audio-jev"
. "$HOME/.venvs/tab-audio-jev/bin/activate"
mkdir -p "$HOME/.cache/tab-audio-jev"
cd "$HOME/.cache/tab-audio-jev"
git clone https://github.com/QwenAudio/Qwen-Audio-Jev sdk
git -C sdk checkout --detach abc15703fac4f10cb3b5b8e4596360e93bf1e102
git clone https://huggingface.co/spaces/ahmadw/Qwen-Audio-Jev-Tiny-ONNX runtime
git -C runtime checkout --detach fbee0b143da67aad8238cfe509b9d156460b8bb4
cd -
python -m pip install -r scorer/requirements.txt "$HOME/.cache/tab-audio-jev/sdk"
export JEV_ONNX_MODEL="$HOME/.cache/tab-audio-jev/model"
export PYTHONPATH="$HOME/.cache/tab-audio-jev/runtime${PYTHONPATH:+:$PYTHONPATH}"
hf download ahmadw/Qwen-Audio-3.1-Jev-Tiny-ONNX-INT8 \
  --revision cd8c9050f7287a2e173518183be47252e2ea4bd3 \
  --local-dir "$JEV_ONNX_MODEL"
python -m uvicorn scorer.server:app --host 127.0.0.1 --port 8767 --limit-concurrency 8
```

The model download is about 1 GB. The first request loads the model; keep one
server process running to reuse its four-thread CPU sessions.

```sh
ffmpeg -i samples/demo.wav -ss 7 -t 4 -ar 16000 -ac 1 -c:a pcm_s16le /tmp/jev-demo.wav
curl --fail-with-body -H 'Content-Type: audio/wav' --data-binary @/tmp/jev-demo.wav \
  http://127.0.0.1:8767/score
```

`POST /score` accepts a mono 16 kHz PCM16 WAV body (201 samples through 30
seconds). Optional query parameters: `question` (up to 300 characters) and
`scale` (five strictly increasing comma-separated numbers, default
`1,2,3,4,5`). The response contains five ordered probabilities (`probs`),
their expected zero-based index (`expected`), and the expected value on the
chosen scale (`rating`). The service processes the WAV in memory.

For non-loopback operation, set `JEV_SCORER_TOKEN` and put the service behind
HTTPS and access controls. Keep it private and use the same token on the Worker.
To run the mocked API tests without weights: install `pytest` and `httpx` in
the venv and run `python -m pytest scorer` from the repository root.
