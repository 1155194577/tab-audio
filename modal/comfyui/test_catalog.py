import hashlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.request import Request

from catalog import DownloadRedirect, download_model


class CatalogTests(unittest.TestCase):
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
