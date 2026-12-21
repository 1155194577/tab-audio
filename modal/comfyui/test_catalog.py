import hashlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.request import Request

from catalog import DownloadRedirect, download_model, download_user_model, model_source


class CatalogTests(unittest.TestCase):
    def test_model_url_and_account_quota(self):
        url = "https://huggingface.co/owner/repo/resolve/main/model.gguf"
        self.assertEqual(model_source(url.replace("/owner", ""), "clip"), "model.gguf")
        for bad in (url.replace(".gguf", ".pt"), url.replace("huggingface.co", "example.org")):
            with self.assertRaises(ValueError):
                model_source(bad, "clip")
        with self.assertRaises(ValueError):
            model_source(url, "../checkpoints")
        with self.assertRaisesRegex(ValueError, "GGUF models must go"):
            model_source(url, "checkpoints")
        model = b"GGUF\x03\x00\x00\x00" + bytes(24)
        with tempfile.TemporaryDirectory() as root, patch("catalog.build_opener") as opener, \
                patch("catalog.TENANT_LIMIT", len(model)):
            def response():
                stream = io.BytesIO(model)
                stream.headers = {"Content-Length": str(len(model))}
                return stream

            opener.return_value.open.side_effect = lambda *args, **kwargs: response()
            self.assertEqual(download_user_model(url, "clip", root), "clip/account/clip/model.gguf")
            self.assertEqual((Path(root) / "clip" / "account" / "clip" / "model.gguf").read_bytes(), model)
            with self.assertRaisesRegex(ValueError, "account limit"):
                download_user_model(url, "text_encoders", root)
            self.assertFalse((Path(root) / "text_encoders" / "account" / "text_encoders" / "model.gguf").exists())

    def test_account_download_has_a_distinct_workflow_name_from_shared_weights(self):
        model = b"\x02" + bytes(7) + b"{}"
        url = "https://huggingface.co/owner/repo/resolve/main/weights.safetensors"
        with tempfile.TemporaryDirectory() as root, patch("catalog.build_opener") as opener:
            shared = Path(root) / "checkpoints" / "weights.safetensors"
            shared.parent.mkdir()
            shared.write_bytes(b"shared")
            account = Path(root) / "tenants" / "owner"
            stream = io.BytesIO(model)
            stream.headers = {}
            opener.return_value.open.return_value = stream
            relative = download_user_model(url, "checkpoints", account)
            self.assertEqual(relative, "checkpoints/account/checkpoints/weights.safetensors")
            self.assertEqual((account / relative).read_bytes(), model)
            self.assertEqual(shared.read_bytes(), b"shared")

    def test_model_download_is_verified_before_publishing(self):
        good = b"known-model"
        test_model = ("Test", "Test", "revision", "test.safetensors", len(good), hashlib.sha256(good).hexdigest())
        with tempfile.TemporaryDirectory() as root, patch.dict("catalog.MODELS", {"test": test_model}), \
                patch("catalog.build_opener") as opener:
            target = Path(root) / "checkpoints" / "test.safetensors"
            for bad in (b"short", b"wrong-bytes", good + b"oversize"):
                opener.return_value.open.return_value = io.BytesIO(bad)
                with self.assertRaises(ValueError):
                    download_model("test", root)
                self.assertFalse(target.exists())
                self.assertEqual(list(target.parent.iterdir()), [])
            opener.return_value.open.return_value = io.BytesIO(good)
            download_model("test", root)
            self.assertEqual(target.read_bytes(), good)
            opener.reset_mock()
            download_model("test", root)
            opener.assert_not_called()

    def test_redirects_must_stay_on_approved_https_hosts(self):
        req = Request("https://huggingface.co/file")
        redirect = DownloadRedirect()
        self.assertEqual(redirect.redirect_request(req, None, 302, "", {}, "https://us.aws.cdn.hf.co/file").host,
                         "us.aws.cdn.hf.co")
        for url in ("http://huggingface.co/file", "https://huggingface.co.evil.test/file",
                    "https://user@huggingface.co/file", "https://huggingface.co:444/file"):
            with self.assertRaises(ValueError):
                redirect.redirect_request(req, None, 302, "", {}, url)
