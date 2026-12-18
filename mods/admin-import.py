#!/usr/bin/env python3
"""Import one explicitly approved bundle into a fresh, separate game directory.

Does not run Minecraft, read account data, modify an existing game directory, or
read the dashboard catalog. Give the runner only the one approved bundle copy.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile


HASH = re.compile(r'[a-f0-9]{64}\Z')
PART = re.compile(r'[A-Za-z0-9_][A-Za-z0-9_. -]{0,79}\Z')
NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9._,+-]{0,140}\.jar\Z', re.I)
ARCHIVE_LIMIT = 24 * 1024 * 1024
CONFIG_LIMIT = 48 * 1024


def digest(source):
    return hashlib.sha256(source).hexdigest()


def regular(root, parts, limit):
    """Resolve each path from a pinned directory handle without following links."""
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    root_fd = os.open(root, flags)
    try:
        for part in parts[:-1]:
            fd = os.open(part, flags, dir_fd=root_fd)
            os.close(root_fd)
            root_fd = fd
        fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=root_fd)
        with os.fdopen(fd, 'rb') as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > limit:
                raise ValueError('invalid or oversized bundle file')
            data = stream.read(limit + 1)
            if len(data) != info.st_size:
                raise ValueError('bundle file size changed')
            return data
    finally:
        os.close(root_fd)


def config_path(value):
    parts = value.split('/')
    if value == 'options.txt':
        return parts
    if (len(value) > 200 or not 2 <= len(parts) <= 4 or parts[0] != 'config' or
            not all(PART.fullmatch(piece) and not piece.endswith(('.', ' ')) for piece in parts) or
            not value.lower().endswith(('.toml', '.json', '.properties'))):
        raise ValueError('invalid config name')
    return parts


def verified(row, bundle, parts, limit):
    want = row['hash']
    if not HASH.fullmatch(want) or type(row['bytes']) is not int or not 0 < row['bytes'] <= limit:
        # Empty property files are valid, unlike empty JARs.
        if not (limit == CONFIG_LIMIT and row['bytes'] == 0 and HASH.fullmatch(want)):
            raise ValueError('invalid declared bundle fields')
    data = regular(bundle, parts, limit)
    if len(data) != row['bytes'] or digest(data) != want:
        raise ValueError('bundle file does not match its approved hash')
    return data


def write_private(target, data):
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with os.fdopen(os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as out:
        out.write(data)
        out.flush()
        os.fsync(out.fileno())


def copy_generation(bundle, versions, path_id, fingerprint, game_version, locked_mods):
    if bundle.is_symlink() or versions.is_symlink() or (locked_mods and locked_mods.is_symlink()):
        raise ValueError('use real bundle and isolated runtime directories')
    bundle, versions = bundle.resolve(strict=True), versions.resolve(strict=True)
    if bundle == versions or bundle in versions.parents or versions in bundle.parents:
        raise ValueError('bundle and runner storage must be separate')
    if not HASH.fullmatch(fingerprint) or not re.fullmatch(r'[a-f0-9-]{36}', path_id):
        raise ValueError('exact approval ID and fingerprint required')
    raw = regular(bundle, ['manifest.json'], 256 * 1024)
    receipt = json.loads(regular(bundle, ['generation.json'], 1024))
    if digest(raw) != fingerprint or receipt['id'] != path_id or receipt['fingerprint'] != fingerprint:
        raise ValueError('approval fingerprint or generation ID did not match')
    manifest = json.loads(raw)
    if (manifest['schema'] != 1 or manifest['loader'] != 'fabric' or manifest['gameVersion'] != game_version or
            len(manifest['archives']) > 24 or len(manifest['configs']) > 40 or len(manifest['locked']) > 40):
        raise ValueError('unsupported bundle or Minecraft version')
    target = versions / path_id
    guard = versions / ('.import-' + path_id)
    guard.mkdir(mode=0o700)
    stage = None
    try:
        if target.exists() or target.is_symlink():
            raise ValueError('runner generation already exists; nothing was changed')
        stage = Path(tempfile.mkdtemp(prefix='.staged-', dir=guard))
        if locked_mods:
            locked_mods = locked_mods.resolve(strict=True)
            for row in manifest['locked']:
                filename, sha = row['file'], row['sha256']
                if not NAME.fullmatch(filename) or not HASH.fullmatch(sha):
                    raise ValueError('invalid locked artifact manifest')
                source = regular(locked_mods, [filename], 128 * 1024 * 1024)
                if digest(source) != sha:
                    raise ValueError('locked JAR hash did not match')
                write_private(stage / 'mods' / filename, source)
        for row in manifest['archives']:
            if not HASH.fullmatch(row['hash']):
                raise ValueError('invalid uploaded JAR hash')
            name = row['hash'] + '.jar'
            data = verified(row, bundle, ['archives', name], ARCHIVE_LIMIT)
            write_private(stage / ('mods' if locked_mods else 'overlay-mods') / name, data)
        for row in manifest['configs']:
            parts = config_path(row['name'])
            key = digest(row['name'].encode('utf-8')) + '.txt'
            data = verified(row, bundle, ['configs', key], CONFIG_LIMIT)
            write_private(stage.joinpath(*parts), data)
        write_private(stage / '.mch-approved-manifest.json', raw)
        # No generation is visible until all selected files have been checked and written.
        stage.rename(target)
        fd = os.open(versions, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        return target
    finally:
        if stage and stage.exists():
            shutil.rmtree(stage)
        guard.rmdir()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bundle', type=Path, required=True)
    parser.add_argument('--runner-versions', type=Path, required=True)
    parser.add_argument('--id', required=True)
    parser.add_argument('--fingerprint', required=True)
    parser.add_argument('--game-version', choices=('1.21.11', '26.3'), required=True)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--locked-mods', type=Path, help='Copy and re-verify pinned JARs from this trusted directory')
    group.add_argument('--overlay-only', action='store_true', help='Import a review copy, not a complete game folder')
    args = parser.parse_args()
    try:
        print(copy_generation(args.bundle, args.runner_versions, args.id, args.fingerprint, args.game_version, args.locked_mods))
    except (ValueError, OSError, KeyError, TypeError) as exc:
        parser.exit(1, f'admin bundle import: {exc}\n')


if __name__ == '__main__':
    main()
