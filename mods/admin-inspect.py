"""Read bounded Fabric metadata without extracting or running a JAR."""
import json
import pathlib
import resource
import stat
import sys
import zipfile


def metadata(path):
    with zipfile.ZipFile(path) as archive:
        entries = archive.infolist()
        if len(entries) > 10000:
            raise ValueError('too many entries')
        names = set()
        expanded = 0
        for entry in entries:
            name = entry.filename
            expanded += entry.file_size
            if (name.startswith('/') or '\\' in name or ':' in name or
                    '..' in pathlib.PurePosixPath(name).parts or name in names or
                    entry.flag_bits & 1 or stat.S_ISLNK(entry.external_attr >> 16) or
                    expanded > 128 * 1024 * 1024):
                raise ValueError('unsupported archive entries')
            names.add(name)
        info = archive.getinfo('fabric.mod.json')
        if not 0 < info.file_size <= 65536:
            raise ValueError('invalid metadata size')
        obj = json.loads(archive.read(info).decode('utf-8'))
        if not isinstance(obj, dict) or type(obj.get('schemaVersion')) is not int or obj['schemaVersion'] != 1:
            raise ValueError('invalid metadata')
        depends = obj.get('depends', {})
        if not isinstance(depends, dict):
            raise ValueError('invalid dependencies')
        return {key: obj.get(key) for key in ('id', 'name', 'version', 'environment', 'provides')} | {'minecraft': depends.get('minecraft')}


if __name__ == '__main__':
    resource.setrlimit(resource.RLIMIT_AS, (192 * 1024 * 1024, 192 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_CPU, (3, 3))
    try:
        print(json.dumps(metadata(sys.argv[1]), ensure_ascii=True))
    except (KeyError, OSError, RuntimeError, ValueError, zipfile.BadZipFile, NotImplementedError, OverflowError, RecursionError, MemoryError):
        sys.exit(1)
