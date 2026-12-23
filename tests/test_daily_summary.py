"""模擬正式日報流程，不連網、不使用正式憑證。"""
import importlib.util
import os
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch


script = Path(__file__).resolve().parents[1] / "scripts" / "daily-summary.py"
spec = importlib.util.spec_from_file_location("daily_summary", script)
summary = importlib.util.module_from_spec(spec)
with patch.dict(os.environ, {
    "SUPABASE_SERVICE_ROLE_KEY": "test",
    "TELEGRAM_BOT_TOKEN": "test",
    "TELEGRAM_CHAT_ID": "test",
}, clear=True):
    spec.loader.exec_module(summary)


class DailySummaryTest(unittest.TestCase):
    def setUp(self):
        self.slot = datetime(2026, 12, 24, 23, 38, tzinfo=summary.TAIPEI)
        self.clock = self.mock_attr(summary, "datetime", wraps=datetime)
        self.clock.now.return_value = self.slot
        self.mock_attr(summary, "print", create=True)  # 不在驗證紀錄顯示模擬推播成功
        self.mock_attr(summary.urllib.request, "urlopen", side_effect=AssertionError("network"))
        self.state = self.mock_attr(summary, "load_state", return_value=(
            self.slot - timedelta(days=1), {}, {}
        ))
        self.fetch = self.mock_attr(summary, "fetch_all_scenes", return_value=[])
        self.send = self.mock_attr(summary, "telegram_send")
        self.save = self.mock_attr(summary, "save_state")

    def mock_attr(self, obj, name, **kwargs):
        change = patch.object(obj, name, **kwargs)
        self.addCleanup(change.stop)
        return change.start()

    def test_idle_still_sends_telegram(self):
        summary.main()
        self.send.assert_called_once()
        self.assertIn("自上次推播無變動", self.send.call_args.args[0])
        self.save.assert_called_once()

    def test_active_report_saved_after_send(self):
        self.fetch.return_value = [{
            "id": "a", "episode_id": "e", "scene_key": "3", "status": "已初剪",
            "roughcut_length_secs": 30, "created_at": self.slot.isoformat(),
            "episodes": {"ep_key": "ep01", "projects": {
                "id": "p", "name": "模擬專案", "type": "series",
            }},
        }]
        summary.main()
        self.send.assert_called_once()
        report = self.send.call_args.args[0]
        self.assertIn("新增場", report)
        self.assertIn("+00:30", report)
        self.assertEqual(self.save.call_args.args[1], report)

    def test_slot_is_shared_across_dispatch_and_backup(self):
        self.state.return_value = (self.slot, {}, {})
        for event in ("workflow_dispatch", "schedule"):
            with patch.dict(os.environ, GITHUB_EVENT_NAME=event):
                summary.main()
        self.fetch.assert_not_called()
        self.send.assert_not_called()
        self.save.assert_not_called()

    def test_late_backup_uses_previous_date(self):
        self.clock.now.return_value = self.slot + timedelta(minutes=90)
        summary.main()
        self.assertIn("12-24", self.send.call_args.args[0])

    def test_send_failure_does_not_advance_state(self):
        self.send.side_effect = RuntimeError("simulated")
        with self.assertRaises(RuntimeError):
            summary.main()
        self.save.assert_not_called()
