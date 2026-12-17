"""Offline checks for the pinned artifact installer. Run: python3 tests/mod-lock.test.py."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location('mod_lock', Path(__file__).resolve().parents[1] / 'mods/fetch.py')
lock = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lock)


def row(name, data, mod_id='mod'):
    return {'file': name, 'url': 'https://cdn.modrinth.com/data/abc/versions/def/' + name,
            'id': mod_id, 'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()}


class Installer(unittest.TestCase):
    def test_failed_second_download_does_not_commit_first(self):
        with tempfile.TemporaryDirectory() as tmp:
            mods = Path(tmp)
            rows = [row('first.jar', b'test'), row('second.jar', b'test', 'second')]
            with self.assertRaisesRegex(ValueError, 'SHA-256'):
                lock.install(rows, mods, lambda r, dest: dest.write_bytes(b'test' if r['id']=='mod' else b'bad!'))
            self.assertFalse(list(mods.iterdir()))

    def test_cache_checks_bytes_and_leaves_bad_file_in_place(self):
        with tempfile.TemporaryDirectory() as tmp:
            mods = Path(tmp)
            jar = row('first.jar', b'good')
            p = mods / jar['file']
            p.write_bytes(b'evil')
            with self.assertRaisesRegex(ValueError, 'SHA-256'):
                lock.install([jar], mods, lambda *_: self.fail('should check cache before downloading'))
            self.assertEqual(p.read_bytes(), b'evil')
            p.write_bytes(b'good')
            lock.install([jar], mods, lambda *_: self.fail('should not download verified cache'))

    def test_conflicting_other_version_preserved(self):
        with tempfile.TemporaryDirectory() as tmp:
            mods = Path(tmp)
            p = mods / 'old.jar'
            with zipfile.ZipFile(p, 'w') as jar:
                jar.writestr('fabric.mod.json', json.dumps({'id': 'mod'}))
            with self.assertRaisesRegex(ValueError, 'another build'):
                lock.install([row('first.jar', b'good')], mods, lambda *_: self.fail('conflict before network'))
            self.assertTrue(p.exists())

    def test_unsafe_paths_and_redirects(self):
        with self.assertRaises(ValueError):
            lock.validate([row('../bad.jar', b'bad')])
        with self.assertRaises(ValueError):
            lock.validate([{**row('test.jar', b'test'), 'url': 'https://unapproved.invalid/data/abc/versions/def/test.jar'}])
        with self.assertRaisesRegex(ValueError, 'redirected'):
            lock.OfficialRedirects({lock.MODRINTH}).redirect_request(None, None, 302, '', {}, 'https://unapproved.invalid/test.jar')

    def test_corrupt_or_oversized_stream(self):
        with self.assertRaisesRegex(ValueError, 'longer'):
            lock.verify_stream(io.BytesIO(b'toolong'), row('file.jar', b'test'))

if __name__ == '__main__':
    unittest.main()
