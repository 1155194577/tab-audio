import unittest
from unittest.mock import patch

from modal.exception import FunctionTimeoutError, OutputExpiredError

from app import poll_job


class JobTests(unittest.TestCase):
    @patch("app.modal.FunctionCall.from_id")
    def test_pending_call_is_not_a_failed_job(self, from_id):
        get = from_id.return_value.get
        get.side_effect = [TimeoutError, {"status": "completed"}]
        self.assertEqual(poll_job("fc-pending"), {"status": "running"})
        get.assert_called_once_with(timeout=0)
        self.assertEqual(poll_job("fc-pending"), {"status": "completed"})

    @patch("app.modal.FunctionCall.from_id")
    def test_expired_and_execution_timed_out_calls_still_fail(self, from_id):
        for error in (OutputExpiredError, FunctionTimeoutError):
            with self.subTest(error=error):
                from_id.return_value.get.side_effect = error
                self.assertEqual(poll_job("fc-failed")["status"], "failed")
