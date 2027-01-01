#!/usr/bin/env python3
"""Serves 'ok' or 'degraded' on 127.0.0.1:8099 for the off-box uptime watch. Details go to the journal only."""
import http.server, json, os, re, socket, subprocess, threading, time

CONF = '/etc/boxhealth.json'
SOCK = '/var/lib/mch-lan-dashboard-bc080b94-stage/rendered-dashboard-v1/shared/control.sock'
state = {'bad': ['starting'], 'at': 0, 'afk_bad_since': None}

def run(*a):
    return subprocess.run(a, capture_output=True, text=True, timeout=20).stdout.strip()

def afk_ok():
    s = socket.socket(socket.AF_UNIX); s.settimeout(8); s.connect(SOCK)
    s.sendall(b'GET /v1/session HTTP/1.0\r\nHost: x\r\n\r\n')
    data = b''
    while chunk := s.recv(65536): data += chunk
    v = json.loads(data.split(b'\r\n\r\n', 1)[1])
    return bool(v.get('inWorld') and v.get('afk', {}).get('active'))

BAL = '/var/lib/mch-lan-dashboard-bc080b94-stage/state/data/headless-client/rendered-afk-balance.json'
earn = {'high': None, 'at': 0.0}

def earning_ok():
    # AFK being active is not proof of income: the sampled balance must rise. A drop (spending) resets the baseline.
    cur = json.load(open(BAL))['current']; now = time.time()
    if not cur or cur.get('endedAt') or not cur['samples']: return False
    last = cur['samples'][-1]
    if now - last['time'] / 1000 > 1200: return False
    m = re.fullmatch(r'\$([0-9.,]+)([KMBT]?)', last['amount'])
    unit = {'': 1, 'K': 1e3, 'M': 1e6, 'B': 1e9, 'T': 1e12}[m[2]]
    value = float(m[1].replace(',', '')) * unit
    if value != earn['high']:
        earn.update(high=value, at=now)
        return True
    # 30 min, or long enough for two display steps at about $10M/h when the shown amount gets coarse
    return now - earn['at'] < max(1800, 0.2 * unit / 10e6 * 3600)

LOG = '/var/lib/mch-lan-dashboard-bc080b94-stage/client-game-12111/rendered-managed-v1/game/fabric-1.21.11-0.20.1/logs/latest.log'
MONEY = re.compile(r'^\[(\d\d):(\d\d):(\d\d)\] \[Render thread/INFO\]: \[System\] \[CHAT\] (?:\x1b\[[0-9;]*m)*\$ (?:\x1b\[[0-9;]*m)*[0-9][0-9.,]*[KMBT]?(?:\x1b\[[0-9;]*m)*\s*$')

def money_messages(since):
    # server money lines in the client log newer than since (log times are UTC, within the last hour)
    with open(LOG, 'rb') as f:
        f.seek(0, 2); f.seek(max(0, f.tell() - 400000)); text = f.read().decode(errors='replace')
    now = time.time(); n = 0
    for line in text.splitlines():
        m = MONEY.match(line)
        if m:
            age = (now - (int(m[1]) * 3600 + int(m[2]) * 60 + int(m[3]))) % 86400
            if age < now - since: n += 1
    return n

def farm_bad(c):
    # Away from the farm AND not earning is an alert. Away but attacking and paid means the farm moved: adopt the spot.
    bad = []; now = time.time()
    s = socket.socket(socket.AF_UNIX); s.settimeout(8); s.connect(SOCK)
    s.sendall(b'GET /v1/telemetry HTTP/1.0\r\nHost: x\r\n\r\n')
    data = b''
    while chunk := s.recv(65536): data += chunk
    s.close()
    radar = json.loads(data.split(b'\r\n\r\n', 1)[1]).get('radar') or {}
    at = radar.get('origin'); farm = c.get('farm')
    if farm and radar.get('connected') and at and any(abs(at[k] - farm[k]) > 8 for k in 'xyz'):
        spot = state.get('spot')
        if not spot or any(abs(at[k] - spot[k]) > 8 for k in 'xyz'):
            state['spot'] = dict(at); state['moved_since'] = now
        since = state['moved_since']
        if now - since > 90:
            if (radar.get('hold') or {}).get('attack') and money_messages(max(since, now - 180)) >= 3:
                adopt_farm({k: round(at[k], 1) for k in 'xyz'}, farm)
                state['spot'] = None
            else:
                bad.append('afk-moved'); print('x3xa away from farm and not earning, at', round(at['x']), round(at['y']), round(at['z']), flush=True)
    else: state['spot'] = None
    cam = SOCK.rsplit('/', 1)[0] + '/camera/latest.json'
    # the capture removes the frame while a game screen (chat, menu) is open, so a missing file only counts after 10 minutes
    try: state['frame_at'] = os.path.getmtime(cam)
    except FileNotFoundError: state.setdefault('frame_at', now)
    if now - state['frame_at'] > 600: bad.append('afk-camera-stale')
    return bad

def adopt_farm(new, old):
    conf = json.load(open(CONF)); conf['farm'] = new
    conf['farm_moved'] = {'from': old, 'to': new, 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
    with open(CONF, 'w') as f: json.dump(conf, f, indent=1)
    print('farm moved, earning there, adopted', new, 'was', old, flush=True)

def check():
    c = json.load(open(CONF)); bad = []
    for n in c['containers']:
        out = run('docker', 'inspect', '-f', '{{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{end}}', n)
        if not out.startswith('true') or 'unhealthy' in out: bad.append(n)
    wanted = [u for u in c['units'] if u.startswith('mch-hw') or __import__('os').path.islink('/etc/systemd/system/multi-user.target.wants/' + u + '.service')]
    bad += [u for u in wanted if run('systemctl', 'is-active', u) != 'active']
    reg = json.load(open('/var/lib/mch-rendered-fleet/registry.json'))
    if c.get('afk') and reg.get('primaryAutoAfk', True) and 'mch-rendered-managed-v1' in wanted:
        try: good = afk_ok()
        except Exception: good = False
        if good: state['afk_bad_since'] = None
        else:
            state['afk_bad_since'] = state['afk_bad_since'] or time.time()
            if time.time() - state['afk_bad_since'] > 600: bad.append('afk-not-active')
        if good:
            try: paid = earning_ok()
            except Exception as e: paid = False; print('earning check error:', type(e).__name__, flush=True)
            if not paid: bad.append('afk-not-earning')
        try: bad += farm_bad(c)
        except Exception as e: print('farm check error:', type(e).__name__, flush=True); bad.append('afk-farm-check-error')
    # a saved account that cannot sign in or stays down (detail: shared/accounts.json, written by mch-afk-reconnect)
    try:
        report = json.load(open(SOCK.rsplit('/', 1)[0] + '/accounts.json'))
        if time.time() - report['updated'] > 600: bad.append('signin-report-stale')
        bad += ['signin-alert:' + a['slot'] for a in report['accounts'] if a['alert']]
    except Exception: bad.append('signin-report-missing')
    return bad

def loop():
    last = None
    while True:
        try: bad = check()
        except Exception as e: bad = ['check-error:' + type(e).__name__]
        state.update(bad=bad, at=int(time.time()))
        if bad != last: print('health:', ', '.join(bad) if bad else 'all expected services up', flush=True); last = bad
        time.sleep(60)

class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        ok = not state['bad'] and time.time() - state['at'] < 300
        signin = ' signin=alert' if any(b.startswith('signin-alert') for b in state['bad']) else ''
        body = ('%s checked=%s%s\n' % ('ok' if ok else 'degraded', time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(state['at'])), signin)).encode()
        self.send_response(200 if ok else 503)
        self.send_header('Content-Type', 'text/plain'); self.send_header('Cache-Control', 'no-store')
        self.end_headers(); self.wfile.write(body)
    def log_message(self, *a): pass

threading.Thread(target=loop, daemon=True).start()
http.server.ThreadingHTTPServer(('127.0.0.1', 8099), H).serve_forever()
