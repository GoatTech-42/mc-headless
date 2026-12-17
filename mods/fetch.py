#!/usr/bin/env python3
"""Install one version's exact upstream mod jars; never replace unknown files."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import tempfile
from urllib.error import URLError
from urllib.parse import unquote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
import zipfile

MAX_BYTES = 128 * 1024 * 1024
MODRINTH = 'cdn.modrinth.com'
GITHUB = 'github.com'
GITHUB_ASSETS = {'release-assets.githubusercontent.com', 'objects.githubusercontent.com'}


def origin(url):
    p = urlsplit(url)
    if p.scheme != 'https' or not p.hostname or p.port is not None or p.username or p.password:
        raise ValueError('Only HTTPS URLs from official artifact hosts are supported')
    return p.hostname


def validate(rows):
    files, ids = set(), set()
    for row in rows:
        name = row['file']
        mod_id = row['id']
        if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.,+\-]*\.jar', name) or name in files:
            raise ValueError('Invalid or duplicate lockfile filename')
        if not re.fullmatch(r'[a-z0-9_\-]+', mod_id) or mod_id in ids:
            raise ValueError('Invalid or duplicate lockfile mod ID')
        if not re.fullmatch(r'[a-f0-9]{64}', row['sha256']) or type(row['size']) is not int or not 0 < row['size'] <= MAX_BYTES:
            raise ValueError('Invalid lockfile integrity fields')
        loc = urlsplit(row['url'])
        host = origin(row['url'])
        if not ((host == MODRINTH and re.fullmatch(r'/data/[A-Za-z0-9]+/versions/[A-Za-z0-9]+/[^/]+', loc.path)) or
                (host == GITHUB and re.fullmatch(r'/headlesshq/hmc-specifics/releases/download/[^/]+/[^/]+', loc.path))):
            raise ValueError('Unexpected upstream path in lockfile')
        if loc.query or loc.fragment or unquote(loc.path.rsplit('/', 1)[-1]) != name:
            raise ValueError('Lockfile path does not match its artifact')
        files.add(name)
        ids.add(mod_id)


class OfficialRedirects(HTTPRedirectHandler):
    def __init__(self, hosts):
        self.hosts = hosts

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if origin(newurl) not in self.hosts:
            raise ValueError('Upstream redirected outside its official artifact hosts')
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def verify_stream(source, row, destination=None):
    digest = hashlib.sha256()
    size = 0
    for block in iter(lambda: source.read(65536), b''):
        size += len(block)
        if size > row['size']:
            raise ValueError(f'{row["file"]}: longer than locked size')
        digest.update(block)
        if destination is not None:
            destination.write(block)
    if size != row['size'] or digest.hexdigest() != row['sha256']:
        raise ValueError(f'{row["file"]}: SHA-256 or size does not match')


def download(row, target):
    host = origin(row['url'])
    hosts = {host} | (GITHUB_ASSETS if host == GITHUB else set())
    opener = build_opener(OfficialRedirects(hosts))
    request = Request(row['url'], headers={'User-Agent': 'mc-headless-mod-lock/1'})
    with opener.open(request, timeout=35) as response, target.open('xb') as out:
        if origin(response.geturl()) not in hosts:
            raise ValueError('Unexpected final artifact host')
        verify_stream(response, row, out)


def jar_id(path):
    try:
        with zipfile.ZipFile(path) as jar:
            info = jar.getinfo('fabric.mod.json')
            if info.file_size > 262144:
                return None
            return json.loads(jar.read(info)).get('id')
    except (ValueError, KeyError, OSError, zipfile.BadZipFile):
        return None


def install(rows, directory, fetch=download):
    validate(rows)
    directory.mkdir(parents=True, exist_ok=True)
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError('Mods destination must be a real directory')
    pinned = {r['file']: r for r in rows}
    managed_ids = {r['id'] for r in rows}
    for path in directory.glob('*.jar'):
        if not stat.S_ISREG(path.lstat().st_mode):
            raise ValueError(f'Mods folder contains a non-regular jar: {path.name}')
        row = pinned.get(path.name)
        if row is None:
            if jar_id(path) in managed_ids:
                raise ValueError(f'Mods folder contains another build of a locked mod: {path.name}. Use a fresh folder or move that old jar out first.')
            continue
        with path.open('rb') as current:
            verify_stream(current, row)
    with tempfile.TemporaryDirectory(prefix='.mod-lock-', dir=directory) as tmp:
        new = []
        for row in rows:
            name = row['file']
            if (directory / name).exists():
                print(f'Verified {name} (already present)')
                continue
            stage = Path(tmp) / name
            fetch(row, stage)
            with stage.open('rb') as st:
                verify_stream(st, row)
            new.append((stage, directory / name))
        committed = []
        try:
            for stage, target in new:
                os.link(stage, target)
                committed.append(target)
        except OSError:
            for path in committed:
                path.unlink()
            raise
        for stage, path in new:
            print(f'Installed {path.name} (verified SHA-256)')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profile', required=True, choices=('1.21.11', '26.3'))
    parser.add_argument('--directory', required=True, type=Path)
    args = parser.parse_args()
    try:
        lock = json.loads(Path(__file__).with_name('lock.json').read_text())
        if lock['schema'] != 1 or lock['profiles'][args.profile]['loader'] != 'fabric':
            raise ValueError('Unknown mods lockfile format')
        install(lock['profiles'][args.profile]['mods'], args.directory)
    except (OSError, URLError, ValueError, KeyError) as e:
        parser.exit(1, f'mod lock: {e}\n')


if __name__ == '__main__':
    main()
