import io
import wave

import numpy as np
from fastapi.testclient import TestClient

from scorer import server


def wav(rate=16_000):
    data = io.BytesIO()
    with wave.open(data, "wb") as output:
        output.setparams((1, 2, rate, 0, "NONE", ""))
        output.writeframes(b"\x00\x40" * 256)
    return data.getvalue()


def test_score_decodes_wav_and_passes_prompt_and_scale(monkeypatch):
    monkeypatch.delenv("JEV_SCORER_TOKEN", raising=False)
    output = {"probs": [0, 0, 0.25, 0.75, 0], "expected": 2.75, "rating": 37.5}

    def predict(samples, question, scale):
        np.testing.assert_array_equal(samples, np.full(256, 0.5))
        assert question == "Rate this join"
        assert scale == [0, 10, 30, 40, 100]
        return output

    monkeypatch.setattr(server, "predict", predict)
    response = TestClient(server.app).post(
        "/score", params={"question": "Rate this join", "scale": "0,10,30,40,100"},
        headers={"Content-Type": "audio/wav"}, content=wav(),
    )
    assert response.status_code == 200
    assert response.json() == output


def test_score_rejects_wrong_rate_and_requires_configured_token(monkeypatch):
    monkeypatch.setenv("JEV_SCORER_TOKEN", "test-token")
    client = TestClient(server.app)
    headers = {"Content-Type": "audio/wav"}
    assert client.post("/score", headers=headers, content=wav()).status_code == 401
    headers["Authorization"] = "Bearer test-token"
    assert client.post("/score", headers=headers, content=wav(8000)).status_code == 422
