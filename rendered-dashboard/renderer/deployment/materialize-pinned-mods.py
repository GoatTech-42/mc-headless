#!/usr/bin/env python3
"""Build a NEW profile's mod directory. Never changes a pre-existing directory."""
import argparse
import ctypes
import hashlib
import json
import os
import pathlib
import re
import shutil
import tempfile
import urllib.parse
import urllib.request

p = argparse.ArgumentParser()
p.add_argument('lock', type=pathlib.Path)
p.add_argument('local_jars', type=pathlib.Path, help='Directory of exact dashboard-owned JARs listed without URLs')
p.add_argument('destination', type=pathlib.Path, help='Absolute, NEW mods directory in the staged profile')
a = p.parse_args(); dest = a.destination
if not dest.is_absolute() or dest.parent.resolve() != dest.parent or dest.exists() or dest.is_symlink():
    raise SystemExit('Use an absolute, new mods directory in a real staged profile directory.')
lock = json.loads(a.lock.read_text())
if lock.get('minecraft') != '1.21.11' or lock.get('fabricLoader') != '0.20.1' or lock.get('java') != 21:
    raise SystemExit('Unexpected profile version.')
mods = [v for v in lock['mods'] if v['placement'] == 'jars']
if not 12 <= len(mods) <= 40 or len({v['file'] for v in mods}) != len(mods):
    raise SystemExit('Invalid mod set.')
allowed = {'cdn.modrinth.com','github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'}
class SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, hdrs, newurl):
        check_url(newurl)
        return super().redirect_request(req,fp,code,msg,hdrs,newurl)
def check_url(url):
    u = urllib.parse.urlsplit(url)
    if u.scheme != 'https' or u.hostname not in allowed or u.username or u.password:
        raise RuntimeError('Archive source not allowlisted.')
client = urllib.request.build_opener(SafeRedirect())
os.umask(0o077)
tmp = pathlib.Path(tempfile.mkdtemp(prefix='.staged-mods-', dir=dest.parent))
try:
    for mod in mods:
        name = mod['file']; size = mod['size']
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.+, -]{1,180}\.jar',name) or not isinstance(size,int) or not 0 < size <= 30_000_000:
            raise ValueError('Unsafe mod filename or size.')
        if mod.get('url'):
            check_url(mod['url'])
            with client.open(mod['url'], timeout=15) as f:
                body = f.read(size+1)
        else:
            with (a.local_jars / name).open('rb') as f:
                body = f.read(size+1)
        if len(body) != size or hashlib.sha256(body).hexdigest() != mod['sha256'] or ('sha512' in mod and hashlib.sha512(body).hexdigest() != mod['sha512']):
            raise ValueError('Archive differs from its pin: ' + name)
        with (tmp/name).open('xb') as f:
            f.write(body)
    if dest.exists() or dest.is_symlink():
        raise RuntimeError('Destination appeared during verification.')
    # Atomic publication of a complete new profile directory. Never overwrite
    # a directory containing mods, even if a separate process creates it.
    libc = ctypes.CDLL(None, use_errno=True)
    rename = libc.renameat2
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    if rename(-100, os.fsencode(tmp), -100, os.fsencode(dest), 1) != 0:
        code=ctypes.get_errno()
        raise OSError(code, os.strerror(code), dest)
    print(f'Installed {len(mods)} verified JARs in the new staged profile.')
finally:
    if tmp.exists():
        shutil.rmtree(tmp)
