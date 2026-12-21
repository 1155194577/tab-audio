import unittest
from unittest.mock import patch

import httpx
from modal.exception import FunctionTimeoutError, OutputExpiredError, TimeoutError as ModalTimeoutError

from app import create_api, generate, poll_job


class ApiTests(unittest.IsolatedAsyncioTestCase):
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
            self.assertIn("SaveImage", (await client.get("/nodes", headers=auth)).json()["nodes"])
            with patch("app.install_model.spawn") as spawn:
                response = await client.post("/models/install", headers=auth, json={"id": ["bad"]})
                self.assertEqual(response.status_code, 400)
                spawn.aio.assert_not_called()


class JobTests(unittest.TestCase):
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
