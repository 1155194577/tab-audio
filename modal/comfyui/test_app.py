import subprocess
import sys
import unittest
from io import BytesIO
from unittest.mock import AsyncMock, patch

import httpx
from modal.exception import FunctionTimeoutError, OutputExpiredError, TimeoutError as ModalTimeoutError
from PIL import Image

from app import create_api, generate, poll_job, sign
from image_to_3d import IMAGE_LIMIT


class ApiTests(unittest.IsolatedAsyncioTestCase):
    async def test_single_image_job_validates_upload_and_uses_existing_owner_scoped_outputs(self):
        transport = httpx.ASGITransport(app=create_api(b"local-fixture"))
        auth = {"Authorization": "Bearer local-fixture", "X-Comfy-Owner": "1" * 64, "Content-Type": "image/png"}
        source = BytesIO()
        Image.new("RGB", (8, 8), "blue").save(source, format="PNG")
        png = source.getvalue()
        route = "/jobs/image-to-3d"
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            with patch("app.generate_image_to_3d.spawn") as spawn:
                spawn.aio = AsyncMock()
                spawn.aio.return_value.object_id = "fc-TEST"
                jpeg = BytesIO()
                Image.new("RGB", (32, 32), "blue").save(jpeg, format="JPEG")
                truncated = await client.post(route, headers={**auth, "Content-Type": "image/jpeg"},
                                             content=jpeg.getvalue()[:-12])
                self.assertEqual(truncated.status_code, 400)
                spec = (await client.get("/openapi.json")).json()
                self.assertEqual(set(spec["paths"][route]["post"]["requestBody"]["content"]),
                                 {"image/png", "image/jpeg", "image/webp"})
                self.assertEqual((await client.post(route, content=png)).status_code, 401)
                self.assertEqual((await client.post(route, headers=auth, content=b"not an image")).status_code, 400)
                self.assertEqual((await client.post(route, headers=auth, content=b"0" * (IMAGE_LIMIT + 1))).status_code, 413)
                self.assertEqual((await client.post(route, headers={**auth, "Content-Type": "image/jpeg"},
                                                    content=png)).status_code, 400)
                spawn.aio.assert_not_called()
                response = await client.post(route, headers=auth, content=png)
                self.assertEqual(response.status_code, 202)
                sent, media_type, folder = spawn.aio.call_args.args
                self.assertEqual((sent, media_type), (png, "image/png"))
                self.assertRegex(folder, r"^\d{10}-[0-9a-f]{32}$")
                job = response.json()["job"]
            result = {"status": "completed", "folder": folder,
                      "outputs": [{"name": "model.glb", "type": "model/gltf-binary", "size": 4}]}

            async def read_file(_):
                yield b"glTF"

            with patch("app.poll_job", return_value=result), patch("app.outputs.read_file") as read:
                read.aio = read_file
                job_path = f"/jobs/{job}"
                self.assertEqual((await client.get(job_path, headers=auth)).json()["outputs"], result["outputs"])
                output = await client.get(job_path + "/outputs/0", headers=auth)
                self.assertEqual((output.headers["content-type"], output.content), ("model/gltf-binary", b"glTF"))
                other = {**auth, "X-Comfy-Owner": "2" * 64}
                self.assertEqual((await client.get(job_path + "/outputs/0", headers=other)).status_code, 404)

    async def test_output_byte_ranges(self):
        token = b"local-fixture"
        owner = "1" * 64
        expires = "9999999999"
        job = f"fc-TEST.{expires}.{sign(token, owner, 'fc-TEST', expires)}"
        auth = {"Authorization": "Bearer local-fixture", "X-Comfy-Owner": owner}
        transport = httpx.ASGITransport(app=create_api(token))

        async def read_file(_):
            yield b"abcd"
            yield b"efgh"

        result = {"status": "completed", "folder": "fixture",
                  "outputs": [{"type": "video/mp4", "size": 8}]}
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            with patch("app.poll_job", return_value=result), patch("app.outputs.read_file") as read:
                read.aio = read_file
                path = f"/jobs/{job}/outputs/0"
                for header, body, content_range in (
                    ("bytes=2-4", b"cde", "bytes 2-4/8"),
                    ("bytes=-2", b"gh", "bytes 6-7/8"),
                    ("bytes=7-", b"h", "bytes 7-7/8"),
                ):
                    response = await client.get(path, headers={**auth, "Range": header})
                    self.assertEqual((response.status_code, response.content), (206, body))
                    self.assertEqual(response.headers["content-range"], content_range)
                    self.assertEqual(int(response.headers["content-length"]), len(body))
                response = await client.get(path, headers={**auth, "Range": "bytes=8-"})
                self.assertEqual(response.status_code, 416)
                self.assertEqual(response.headers["content-range"], "bytes */8")

    async def test_openapi_and_catalog_route_contract(self):
        transport = httpx.ASGITransport(app=create_api(b"local-fixture"))
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            spec = (await client.get("/openapi.json")).json()
            self.assertTrue(spec["openapi"].startswith("3.1."))
            self.assertEqual(spec["security"], [{"ServiceToken": [], "JobOwner": []}])
            self.assertIn("workflow", spec["paths"]["/jobs"]["post"]["requestBody"]["content"]
                          ["application/json"]["schema"]["properties"])
            self.assertEqual((await client.get("/nodes")).status_code, 401)
            auth = {"Authorization": "Bearer local-fixture", "X-Comfy-Owner": "1" * 64}
            with patch("app.packs.listdir") as listdir:
                listdir.aio = AsyncMock(return_value=[])
                self.assertIn("SaveImage", (await client.get("/nodes", headers=auth)).json()["nodes"])
            with patch("app.install_model.spawn") as spawn:
                response = await client.post("/models/install", headers=auth, json={"id": ["bad"]})
                self.assertEqual(response.status_code, 400)
                spawn.aio.assert_not_called()
                url = "https://huggingface.co/owner/repo/resolve/main/model.gguf"
                spawn.aio = AsyncMock()
                spawn.aio.return_value.object_id = "fc-TEST"
                response = await client.post("/models/install", headers=auth, json={"url": url, "folder": "clip"})
                self.assertEqual(response.status_code, 202)
                spawn.aio.assert_awaited_once_with(None, "1" * 64, url, "clip")
            with patch("app.install_node_pack.spawn") as spawn:
                spawn.aio = AsyncMock()
                spawn.aio.return_value.object_id = "fc-TEST"
                self.assertEqual((await client.post("/nodes/install", headers=auth, json={"id": "unknown"})).status_code, 400)
                self.assertEqual((await client.post("/nodes/install", headers=auth, json={"id": "gguf"})).status_code, 202)
                spawn.aio.assert_awaited_once_with("gguf")


class JobTests(unittest.TestCase):
    def test_existing_workers_can_import_app_without_image_to_3d(self):
        subprocess.run([sys.executable, "-c", "import sys; sys.modules['image_to_3d'] = None; import app"], check=True)

    @patch("app.subprocess.Popen")
    @patch("app.comfy_request")
    @patch("app.modal.FunctionCall.from_id")
    def test_gpu_http_read_timeout_is_a_failed_job(self, from_id, request, popen):
        popen.return_value.poll.return_value = None
        for responses in (({}, TimeoutError), ({}, {"prompt_id": "prompt"}, TimeoutError)):
            with self.subTest(responses=responses):
                request.side_effect = responses
                with self.assertRaisesRegex(RuntimeError, "ComfyUI generation timed out") as timeout:
                    generate("image", {}, "job")
                self.assertIsInstance(timeout.exception.__cause__, TimeoutError)
                from_id.return_value.get.side_effect = timeout.exception
                self.assertEqual(poll_job("fc-failed")["status"], "failed")

    @patch("app.modal.FunctionCall.from_id")
    def test_pending_call_is_not_a_failed_job(self, from_id):
        get = from_id.return_value.get
        get.side_effect = [TimeoutError, {"status": "completed"}]
        self.assertEqual(poll_job("fc-pending"), {"status": "running"})
        get.assert_called_once_with(timeout=0)
        self.assertEqual(poll_job("fc-pending"), {"status": "completed"})

    @patch("app.modal.FunctionCall.from_id")
    def test_modal_pending_timeout_is_not_a_failed_job(self, from_id):
        from_id.return_value.get.side_effect = ModalTimeoutError
        self.assertEqual(poll_job("fc-pending"), {"status": "running"})

    @patch("app.modal.FunctionCall.from_id")
    def test_expired_and_execution_timed_out_calls_still_fail(self, from_id):
        for error in (OutputExpiredError, FunctionTimeoutError):
            with self.subTest(error=error):
                from_id.return_value.get.side_effect = error
                self.assertEqual(poll_job("fc-failed")["status"], "failed")
