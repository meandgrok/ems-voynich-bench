import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class PaperSettingsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="evb-test-")
        cls.rom = Path(cls.tmp.name)
        for name in ("prod", "base"):
            shutil.copytree(ROOT / name, cls.rom / name)
        shutil.copy2(ROOT / "rom.manifest", cls.rom / "rom.manifest")
        cls.proc = None
        cls.start()

    @classmethod
    def start(cls):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            cls.port = s.getsockname()[1]
        env = dict(os.environ, EVB_PORT=str(cls.port), EVB_HOST="127.0.0.1", PYTHONDONTWRITEBYTECODE="1")
        cls.proc = subprocess.Popen(
            [sys.executable, str(cls.rom / "prod" / "voynich_sys" / "server.py")],
            env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        for _ in range(100):
            try:
                cls.request("GET", "/api/health")
                return
            except OSError:
                time.sleep(0.05)
        raise RuntimeError("test server did not start")

    @classmethod
    def stop(cls):
        if cls.proc:
            cls.proc.terminate()
            cls.proc.wait(timeout=5)
            cls.proc = None

    @classmethod
    def tearDownClass(cls):
        cls.stop()
        cls.tmp.cleanup()

    @classmethod
    def request(cls, method, path, body=None, raw=None):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        req = urllib.request.Request(
            f"http://127.0.0.1:{cls.port}{path}", data=data, method=method,
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    def setUp(self):
        p = self.rom / "store" / "paper-settings.json"
        if p.exists():
            p.unlink()

    def save(self, folio, contrast, brightness, **extra):
        return self.request("PUT", "/api/paper-settings",
                            dict(folio=folio, contrast=contrast, brightness=brightness, **extra))

    def saved(self):
        code, data = self.request("GET", "/api/paper-settings")
        self.assertEqual(code, 200)
        return data["folios"]

    def test_fresh_install_uses_defaults(self):
        self.assertEqual(self.saved(), {})
        code, data = self.request("GET", "/api/folios")
        self.assertEqual(code, 200)
        self.assertEqual(data["paper_settings"], {})
        self.assertFalse(data["paper_settings_error"])

    def test_each_folio_persists_across_restart(self):
        self.assertEqual(self.save("f1r", 145, 80)[0], 200)
        self.assertEqual(self.save("f1v", 75, 125)[0], 200)
        expected = {"f1r": {"contrast": 145, "brightness": 80},
                    "f1v": {"contrast": 75, "brightness": 125}}
        disk = json.loads((self.rom / "store" / "paper-settings.json").read_text())
        self.assertEqual(disk, expected)
        self.stop()
        self.start()
        self.assertEqual(self.saved(), expected)
        self.assertEqual(self.request("GET", "/api/folios")[1]["paper_settings"], expected)

    def test_reset_only_one_folio_and_keep_drawings(self):
        items = [{"type": "ink", "id": "abc", "points": [[1, 2], [3, 4]]}]
        self.assertEqual(self.request("PUT", "/api/vellum", {"folio": "f1r", "items": items})[0], 200)
        before = self.request("GET", "/api/vellum?folio=f1r")[1]
        self.save("f1r", 150, 90)
        self.save("f1v", 120, 110)
        self.assertEqual(self.save("f1r", 100, 100)[0], 200)
        self.assertEqual(self.saved(), {"f1v": {"contrast": 120, "brightness": 110}})
        self.assertEqual(self.request("GET", "/api/vellum?folio=f1r")[1], before)

    def test_invalid_values_do_not_change_saved_settings(self):
        self.save("f1r", 130, 90)
        bad = [
            ("f1r", 49, 100), ("f1r", 251, 100), ("f1r", 100, 49), ("f1r", 100, 201),
            ("f1r", "130", 100), ("f1r", True, 100), ("f1r", 120.5, 100), ("f1r", None, 100),
        ]
        for args in bad:
            with self.subTest(args=args):
                self.assertEqual(self.save(*args)[0], 400)
        self.assertEqual(self.save("../outside", 120, 100)[0], 404)
        self.assertEqual(self.save([], 120, 100)[0], 404)
        for raw in (b"[1,2]", b"not json", b""):
            self.assertEqual(self.request("PUT", "/api/paper-settings", raw=raw)[0], 400)
        self.assertEqual(self.saved(), {"f1r": {"contrast": 130, "brightness": 90}})

    def test_older_write_arriving_late_is_ignored(self):
        self.save("f1r", 160, 110, client="window", revision=2)
        self.save("f1r", 120, 90, client="window", revision=1)
        self.assertEqual(self.saved(), {"f1r": {"contrast": 160, "brightness": 110}})

    def test_damaged_file_does_not_prevent_reading_folios(self):
        p = self.rom / "store" / "paper-settings.json"
        p.parent.mkdir(exist_ok=True)
        p.write_text("damaged")
        code, data = self.request("GET", "/api/folios")
        self.assertEqual(code, 200)
        self.assertTrue(data["paper_settings_error"])
        self.assertEqual(self.save("f1r", 140, 100)[0], 200)
        backups = list(p.parent.glob("paper-settings.damaged-*.json"))
        self.assertTrue(any(b.read_text() == "damaged" for b in backups))

    def test_version(self):
        self.assertEqual(self.request("GET", "/api/health")[1]["version"], "0.1.3")


if __name__ == "__main__":
    unittest.main()
