import hmac
import io
import math
import os
from functools import lru_cache
from pathlib import Path
from threading import Lock
import wave

import numpy as np
from fastapi import FastAPI, HTTPException, Request
from starlette.concurrency import run_in_threadpool

SAMPLE_RATE = 16_000
MAX_FRAMES = 30 * SAMPLE_RATE
MAX_BYTES = 2 * MAX_FRAMES + 4096
QUESTION = "Rate the overall perceptual speech quality from 1 to 5."
LEVELS = ["Very poor", "Poor", "Fair", "Good", "Excellent"]
app = FastAPI()
inference_lock = Lock()


@lru_cache(maxsize=1)
def model():
    from jev_onnx.pipeline import JevOnnxPipeline

    model_dir = Path(os.environ["JEV_ONNX_MODEL"])
    return JevOnnxPipeline(model_dir, threads=4), model_dir


def predict(samples, question, scale):
    from jev_onnx.questions import build_question_pack
    from qwen_audio_jev.protocol import response_for

    with inference_lock:
        pipeline, model_dir = model()
        try:
            pack = build_question_pack("score", question, LEVELS, score_values=scale, model_dir=model_dir)
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        answer = response_for(pack.bundle["single"], pipeline.predict(samples, pack))["answers"]["q1"]
    return {
        "probs": [answer["probabilities"][str(i)] for i in range(len(LEVELS))],
        "expected": answer["score"],
        "rating": answer["mapped_score"],
    }


def read_wav(data):
    with wave.open(io.BytesIO(data)) as wav:
        if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, SAMPLE_RATE):
            raise ValueError("Use a mono 16 kHz PCM16 WAV.")
        frames = wav.getnframes()
        if not 201 <= frames <= MAX_FRAMES:
            raise ValueError("Audio must contain 201 samples to 30 seconds.")
        pcm = wav.readframes(frames)
        if len(pcm) != frames * 2:
            raise ValueError("Truncated WAV.")
        return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768


@app.post("/score")
async def score(request: Request, question: str = QUESTION, scale: str = "1,2,3,4,5"):
    token = os.environ.get("JEV_SCORER_TOKEN")
    if token and not hmac.compare_digest(
        request.headers.get("Authorization", "").encode(), f"Bearer {token}".encode()
    ):
        raise HTTPException(401, "Scorer authorization required.")
    if request.headers.get("Content-Type", "").split(";")[0].strip().lower() != "audio/wav":
        raise HTTPException(415, "Use audio/wav.")
    if not question.strip() or len(question) > 300:
        raise HTTPException(422, "Enter a question of 1 to 300 characters.")
    if len(scale) > 120:
        raise HTTPException(422, "Use five increasing numerical scale values.")
    try:
        values = [float(value) for value in scale.split(",")]
        if (len(values) != len(LEVELS)
                or not all(math.isfinite(value) for value in values)
                or any(a >= b for a, b in zip(values, values[1:]))):
            raise ValueError
    except ValueError:
        raise HTTPException(422, "Use five increasing numerical scale values.") from None

    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_BYTES:
            raise HTTPException(413, "WAV exceeds the size limit.")
        data.extend(chunk)
    try:
        samples = read_wav(data)
    except (ValueError, EOFError, wave.Error) as error:
        raise HTTPException(422, str(error) or "Invalid PCM16 WAV.") from None
    return await run_in_threadpool(predict, samples, question.strip(), values)
