"""Publish one private JPEG from the authorized rendered client; no archive or network listener."""
import argparse
import base64
import json
import os
import pathlib
import re
import stat
import subprocess
import tempfile
import time
from rendered_sidebar_balance import read_sidebar_rgb


def milliseconds():
    return time.time_ns() // 1_000_000


def trusted_dir(path):
    path = pathlib.Path(path)
    st = path.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077 or path.resolve() != path:
        raise ValueError('camera output must be a private, owned directory')
    return path


def current_heartbeat(path, now):
    with open(path, 'rb') as handle:
        handle.seek(0, os.SEEK_END)
        end = handle.tell()
        handle.seek(max(0, end - 256 * 1024))
        sample = handle.read(256 * 1024)
        mtime = os.fstat(handle.fileno()).st_mtime_ns // 1_000_000
    if not 0 <= now - mtime <= 6200:
        return None
    for raw in reversed(sample.splitlines()):
        if b'HMC_RADAR_V1 ' not in raw:
            continue
        if not re.match(rb'^\[\d\d:\d\d:\d\d\] \[Render thread/INFO\]: \[STDOUT\]: HMC_RADAR_V1 ', raw):
            continue
        try:
            hit = json.loads(raw.split(b'HMC_RADAR_V1 ', 1)[1]);
        except (ValueError, UnicodeError):
            continue
        # Log lines begin HH:MM:SS local wall time. The timestamp must be fresh
        # even if unrelated chat or loader output updated the file later.
        hour, minute, second = map(int, raw[1:9].split(b':'))
        wall = time.localtime(now / 1000)
        clock = hour * 3600 + minute * 60 + second
        current = wall.tm_hour * 3600 + wall.tm_min * 60 + wall.tm_sec
        delta = (current - clock) % 86400
        if delta > 5 or not isinstance(hit, dict) or hit.get('connected') is not True:
            return None
        if not isinstance(hit.get('origin'), dict) or not isinstance(hit.get('entries'), list) or (hit.get('aim') or {}).get('inputBlocker') == 'screen':
            return None
        return max(0, now - delta * 1000)
    return None


def atomic(path, value):
    filename = None
    try:
        with tempfile.NamedTemporaryFile('w', dir=path.parent, prefix='.latest-', delete=False) as f:
            filename = f.name
            json.dump(value, f, separators=(',', ':'))
        os.replace(filename, path)
    finally:
        if filename is not None:
            pathlib.Path(filename).unlink(missing_ok=True)


def capture(display, auth, size):
    width,height=map(int,size.split('x'))
    env={'DISPLAY': display, 'XAUTHORITY': auth, 'LANG': 'C.UTF-8'}
    # Use the SAME private frame for the camera and exact sidebar decode.
    # Raw RGB is in memory only, and the JPEG never supplies balance pixels.
    raw=subprocess.run(
        ['/usr/bin/ffmpeg','-nostdin','-hide_banner','-v','error','-f','x11grab','-video_size',size,
         '-framerate','8','-probesize','32','-analyzeduration','0','-i',display,'-frames:v','1','-threads','1','-pix_fmt','rgb24','-f','rawvideo','-'],
        check=True,timeout=3,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env=env,
    ).stdout
    if len(raw)!=width*height*3:
        raise ValueError('private camera raw capture had unexpected dimensions')
    result=subprocess.run(
        ['/usr/bin/ffmpeg','-nostdin','-hide_banner','-v','error','-f','rawvideo','-pix_fmt','rgb24','-s',size,'-i','-',
         '-frames:v','1','-threads','1','-q:v','5','-f','image2pipe','-vcodec','mjpeg','-'],
        input=raw,check=True,timeout=1,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env=env,
    ).stdout
    if len(result) > 256 * 1024 or not result.startswith(b'\xff\xd8') or not result.endswith(b'\xff\xd9'):
        raise ValueError('camera JPEG exceeded bounds or was not valid')
    return result,read_sidebar_rgb(raw,width,height)


def once(log, path, display, auth, size):
    initial = current_heartbeat(log, milliseconds())
    if initial is None:
        path.unlink(missing_ok=True)
        return False
    jpeg, balance = capture(display, auth, size)
    end = milliseconds()
    final = current_heartbeat(log, end)
    if final is None:
        path.unlink(missing_ok=True)
        return False
    atomic(path, {'inWorld': True, 'sampledAt': end, 'heartbeatAt': min(initial, final), 'jpeg': base64.b64encode(jpeg).decode('ascii'), 'sidebarBalance': balance})
    return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--log', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--display', required=True, type=int)
    parser.add_argument('--xauthority', required=True)
    parser.add_argument('--once', action='store_true')
    args = parser.parse_args()
    os.umask(0o077)
    path = trusted_dir(args.output) / 'latest.json'
    if not 10 <= args.display <= 4096:
        raise ValueError('a dedicated Xvfb display is required')
    try:
        while True:
            started = time.monotonic()
            try:
                once(args.log, path, f':{args.display}', args.xauthority, '768x432')
            except (OSError, ValueError, subprocess.SubprocessError):
                path.unlink(missing_ok=True)
            if args.once:
                break
            time.sleep(max(.05, 5 - (time.monotonic() - started)))
    finally:
        if not args.once:
            path.unlink(missing_ok=True)


if __name__ == '__main__':
    main()
