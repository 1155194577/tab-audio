import hashlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from catalog import download_model


class PinnedModelTests(unittest.TestCase):
    def test_same_size_existing_file_is_replaced_when_checksum_differs(self):
        good = b"valid"
        model = ("Test", "Test", "revision", "test.safetensors", len(good), hashlib.sha256(good).hexdigest())
        with tempfile.TemporaryDirectory() as directory, patch.dict("catalog.MODELS", {"test": model}), \
                patch("catalog.build_opener") as opener:
            root = Path(directory)
            target = root / "checkpoints" / "test.safetensors"
            target.parent.mkdir()
            target.write_bytes(b"wrong")
            opener.return_value.open.return_value = io.BytesIO(good)
            download_model("test", root)
            self.assertEqual(target.read_bytes(), good)
