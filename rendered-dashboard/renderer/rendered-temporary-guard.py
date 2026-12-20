"""Read/stop only one explicitly pinned one-time renderer systemd invocation.

Can signal its own UID using a pidfd. No sudo, shell, arbitrary target or retry.
"""
import os
import pathlib
import re
import signal
import subprocess
import sys
import time

UNIT = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.@-]{0,95}\.service\Z')
ID = re.compile(r'[a-f0-9]{32}\Z')
KEYS = ('Id', 'LoadState', 'ActiveState', 'SubState', 'MainPID', 'User', 'ControlGroup', 'InvocationID', 'Transient', 'Restart')


def query(unit):
    cmd = ['/usr/bin/systemctl', 'show', '--no-pager']
    for key in KEYS:
        cmd += ['--property', key]
    out = subprocess.run(cmd + ['--', unit], text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=1.2)
    if len(out.stdout) > 8192:
        raise ValueError('bad systemd response')
    parsed = dict(row.split('=', 1) for row in out.stdout.splitlines() if '=' in row)
    if parsed.get('Id') != unit:
        raise ValueError('unit resolution changed')
    return parsed


def current_group(pid):
    cgroup = pathlib.Path(f'/proc/{pid}/cgroup').read_text().splitlines()
    return next((row[3:] for row in cgroup if row.startswith('0::')), None)


def group_empty(group):
    if not re.fullmatch(r'/system\.slice/[A-Za-z0-9][A-Za-z0-9_.@-]{0,95}\.service', group):
        return False
    try:
        fields = dict(row.split() for row in pathlib.Path('/sys/fs/cgroup'+group,'cgroup.events').read_text().splitlines())
        return fields.get('populated') == '0'
    except FileNotFoundError:
        return True


def state(unit, read=query, empty=group_empty):
    props = read(unit)
    group = '/system.slice/'+unit
    active = props.get('ActiveState')
    if (active in ('inactive','failed') or props.get('LoadState') == 'not-found') and empty(group):
        return 'clear'
    if active == 'active' and props.get('SubState') == 'running':
        return 'active'
    return 'blocked'


def stop(unit, invocation, read=query, empty=group_empty, group_lookup=current_group,
        open_pidfd=os.pidfd_open, send_signal=signal.pidfd_send_signal, close_fd=os.close, clock=time.monotonic, sleep=time.sleep):
    group = '/system.slice/'+unit
    row = read(unit)
    if row.get('ActiveState') != 'active' or row.get('SubState')!='running' or row.get('InvocationID') != invocation or row.get('Transient') != 'yes' or row.get('Restart') != 'no' or row.get('ControlGroup') != group:
        return False
    pid = int(row.get('MainPID') or '0')
    if pid < 2 or pid == os.getpid():
        return False
    fd = open_pidfd(pid)
    try:
        proc_uid = pathlib.Path(f'/proc/{pid}').stat().st_uid
        # The FD refers to this process generation, even if the PID is reused.
        # Recheck unit metadata and membership after the FD has been opened.
        if proc_uid != os.getuid() or group_lookup(pid) != group or read(unit) != row:
            return False
        send_signal(fd, signal.SIGTERM)
    finally:
        close_fd(fd)
    limit = clock()+6.0
    while clock()<limit:
        if state(unit,read,empty)=='clear':
            return True
        sleep(.2)
    return False


def main():
    if len(sys.argv) != 4 or not UNIT.fullmatch(sys.argv[2]) or not ID.fullmatch(sys.argv[3]) or sys.argv[1] not in ('state','stop'):
        raise SystemExit(2)
    action, unit, invocation = sys.argv[1:]
    try:
        if action == 'state':
            print(state(unit))
        elif stop(unit, invocation):
            print('clear')
        else:
            raise SystemExit(3)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        raise SystemExit(3)


if __name__ == '__main__':
    main()
