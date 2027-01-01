#!/usr/bin/python3
"""Saved Microsoft sessions for every Fieldstation account: keep them usable and say when they are not.

HeadlessMC (MinecraftAuth 5) renews a token only once its own expiry passes, so a cached Xbox token that
Microsoft already rejects is reused on every launch. renew() trades the saved Microsoft refresh token for a
new one, drops the cached derived tokens so the launcher rebuilds them, and checks Xbox sign-in.
It stops before the Minecraft login endpoint, which is rate limited and belongs to the launcher.
No token is ever printed or written anywhere except the launcher's own account file.
"""
import glob, json, os, pathlib, pwd, tempfile, time, urllib.error, urllib.parse, urllib.request

STAGE = '/var/lib/mch-lan-dashboard-bc080b94-stage'
PRIMARY = 'x3xa'
PRIMARY_STORE = STAGE + '/state/data/headless-client/home/data/.auth/default/.accounts.json'
SLOT_STORES = '/var/lib/mch-rendered-fleet/slots/*/home/data/.auth/default/.accounts.json'
# read by the dashboard (container path /run/mch-rendered-shared/accounts.json) and by boxhealth
REPORT = STAGE + '/rendered-dashboard-v1/shared/accounts.json'
DERIVED = ('xblDeviceToken', 'xblUserToken', 'xblTitleToken', 'javaXstsToken', 'xboxLiveXstsToken', 'minecraftToken')
KEEPALIVE = 6 * 3600       # stopped accounts are refreshed this often
RETRY = 600                # never re-check one account more often than this
DOWN_ALERT = 720           # should be in world, is not: longer than the normal reconnect window

health = {}                # slot -> last check
down = {}                  # slot -> since when a client that should be up is not
errored = {}               # slot -> since when it has been in Error; a restarting supervisor shows it briefly

def say(*a): print(*a, flush=True)

class AuthError(Exception):
    def __init__(self, message, dead=False, transient=False):
        super().__init__(message)
        self.dead = dead              # only a new Microsoft sign-in by the owner fixes it
        self.transient = transient    # network, rate limit or service error

def request(url, data=None, form=False):
    headers = {'Accept': 'application/json', 'User-Agent': 'Fieldstation-session/1'}
    body = None
    if data is not None:
        body = urllib.parse.urlencode(data).encode() if form else json.dumps(data).encode()
        headers['Content-Type'] = 'application/x-www-form-urlencoded' if form else 'application/json'
    with urllib.request.urlopen(urllib.request.Request(url, body, headers), timeout=15) as r:
        return json.load(r)

def error_body(e):
    try:
        body = json.load(e)
        return body if isinstance(body, dict) else {}
    except (ValueError, OSError):
        return {}

def network(stage, call):
    try:
        return call()
    except urllib.error.HTTPError as e:
        body = error_body(e)
        extra = f' XErr {body["XErr"]}' if 'XErr' in body else ''
        code = str(body.get('error', ''))[:60]
        dead = code in ('invalid_grant', 'interaction_required', 'consent_required')
        raise AuthError(f'{stage} refused ({e.code}{extra}{" " + code if code else ""})',
                        dead=dead, transient=e.code == 429 or e.code >= 500)
    except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
        raise AuthError(f'{stage} unreachable ({type(e).__name__})', transient=True)

def refresh_msa(config, token):
    if not token.get('refreshToken'):
        raise AuthError('no Microsoft refresh token is saved', dead=True)
    url = ('https://login.live.com/oauth20_token.srf' if str(config.get('environment', 'LIVE')).upper() == 'LIVE'
           else 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token')
    return network('Microsoft sign-in', lambda: request(url, {
        'client_id': config['clientId'], 'scope': config['scope'],
        'grant_type': 'refresh_token', 'refresh_token': token['refreshToken']}, form=True))

def check_xbox(config, access):
    ticket = ('t=' if 'MBI_SSL' in config['scope'] else 'd=') + access
    user = network('Xbox Live sign-in', lambda: request('https://user.auth.xboxlive.com/user/authenticate', {
        'RelyingParty': 'http://auth.xboxlive.com', 'TokenType': 'JWT',
        'Properties': {'AuthMethod': 'RPS', 'SiteName': 'user.auth.xboxlive.com', 'RpsTicket': ticket}}))
    network('Xbox (XSTS) authorization', lambda: request('https://xsts.auth.xboxlive.com/xsts/authorize', {
        'RelyingParty': 'rp://api.minecraftservices.com/', 'TokenType': 'JWT',
        'Properties': {'SandboxId': 'RETAIL', 'UserTokens': [user['Token']]}}))

def save(path, data):
    st = os.stat(path)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix='.accounts-')
    with os.fdopen(fd, 'w') as f:
        json.dump(data, f)
        f.flush()
        os.fsync(f.fileno())
    os.chmod(tmp, st.st_mode & 0o777)
    if os.geteuid() == 0:
        os.chown(tmp, st.st_uid, st.st_gid)
    os.replace(tmp, path)

def renew(path, name):
    """Refresh one saved account. Only call while its client is not launching."""
    with open(path) as f:
        data = json.load(f)
    account = data['accounts'][name]
    config, msa = account['msaApplicationConfig'], account['msaToken']
    fresh = refresh_msa(config, msa)
    msa['accessToken'] = fresh['access_token']
    msa['refreshToken'] = fresh.get('refresh_token') or msa['refreshToken']
    msa['expireTimeMs'] = int((time.time() + int(fresh['expires_in'])) * 1000)
    save(path, data)                  # keep the rotated refresh token whatever happens next
    check_xbox(config, fresh['access_token'])
    for key in DERIVED:               # only once Xbox answers: during an outage the cache may be all that works
        account.pop(key, None)
    save(path, data)

def drop_expiring(path, margin=1800):
    """Before a launch: forget cached tokens that would expire during it. No network."""
    with open(path) as f:
        data = json.load(f)
    changed = False
    for account in data['accounts'].values():
        for key in DERIVED:
            expires = (account.get(key) or {}).get('expireTimeMs')
            if expires and expires / 1000 - time.time() < margin:
                account.pop(key)
                changed = True
    if changed:
        save(path, data)

def restore_selection(slot, path):
    """A failed refresh can leave the launcher with no selected account, and then every launch stops with
    "You need an account to play the game" although the account is still saved. Select it again."""
    last = os.path.join(os.path.dirname(os.path.dirname(path)), 'last', '.accounts.json')
    if not os.path.exists(last):
        return
    with open(last) as f:
        data = json.load(f)
    if data['accounts']['latest']:
        return
    with open(path) as f:
        names = list(json.load(f)['accounts'])
    wanted = [n for n in names if n.lower() == slot.lower()] or (names if len(names) == 1 else [])
    if wanted:
        data['accounts']['latest'] = [{'provider': 'default', 'name': wanted[0]}]
        save(last, data)
        say(slot, 'the launcher had lost its selected account, selected', wanted[0], 'again')

def stores():
    """slot id -> account file, for every saved account"""
    found = {PRIMARY: PRIMARY_STORE} if os.path.exists(PRIMARY_STORE) else {}
    for path in glob.glob(SLOT_STORES):
        found[path.split('/slots/')[1].split('/')[0]] = path
    return found

def diagnose(slot, why, now=None):
    """Refresh and check this slot's accounts now, and remember the result."""
    now = now or time.time()
    path = stores().get(slot)
    old = health.get(slot, {})
    if not path or now - old.get('tried', 0) < RETRY:
        return
    entry = {'tried': now, 'checked': now, 'ok': True, 'cause': None, 'needsOwner': False,
             'transient': False, 'fails': 0}
    try:
        with open(path) as f:
            names = list(json.load(f)['accounts'])
        if not names:
            raise AuthError('no account is saved', dead=True)
        for name in names:
            renew(path, name)
        say(slot, 'session refreshed and Xbox sign-in ok:', why)
    except AuthError as e:
        entry.update(ok=False, cause=str(e), needsOwner=e.dead, transient=e.transient, fails=old.get('fails', 0) + 1)
        say(slot, 'SIGN-IN FAILED:', e, '- only the owner can fix this' if e.dead else '', '-', why)
    except (OSError, ValueError, KeyError, TypeError) as e:
        entry.update(ok=False, cause=f'saved account file unreadable ({type(e).__name__})', fails=old.get('fails', 0) + 1)
        say(slot, 'SIGN-IN CHECK FAILED:', type(e).__name__, '-', why)
    health[slot] = entry

def before_start(slot, now):
    path = stores().get(slot)
    if not path:
        return
    try:
        restore_selection(slot, path)
        drop_expiring(path)
    except (OSError, ValueError, KeyError, TypeError) as e:
        say(slot, 'could not trim cached tokens:', type(e).__name__)

def alert_for(slot, c, s, now):
    h = health.get(slot, {})
    if h.get('ok') is False and (h.get('needsOwner') or not h.get('transient') or h.get('fails', 0) >= 2):
        if h['needsOwner']:
            return f'{h["cause"]}. Only the account owner can fix this: sign it in again on the Account page.'
        return f'sign-in failing: {h["cause"]}'
    if s.get('latched'):
        return 'staying off: the server gave a ban or whitelist reason'
    if not c:
        return None
    why = h.get('cause') or 'Microsoft/Xbox checks pass, so look at the launcher or the server'
    if s.get('tries', 0) >= 2:
        return f'still not back after {s["tries"]} reconnects ({why})'
    if slot in down and now - down[slot] > DOWN_ALERT:
        return f'down for {int((now - down[slot]) / 60)} min ({why})'
    if c.get('status') == 'Error' and not c.get('autoAfk') and now - errored.get(slot, now) >= 60:
        return f'failed to start ({why})'
    return None

def tick(clients, states, now):
    """run once per reconnect loop: keep stopped accounts fresh and publish one line per account"""
    by_id = {c['id']: c for c in clients}
    rows = []
    for slot, path in stores().items():
        c, s = by_id.get(slot), states.get(slot, {})
        up = bool(c and c.get('status') == 'Running' and c.get('inWorld')
                  and ((c.get('afk') or {}).get('active') or c.get('startMode') == 'idle'))
        if up:
            down.pop(slot, None)
            health.setdefault(slot, {}).update(ok=True, cause=None, needsOwner=False, transient=False, fails=0, checked=now)
        elif c and c.get('autoAfk'):       # Start sets it, Stop clears it; idle clients count too
            down.setdefault(slot, now)
        else:
            down.pop(slot, None)
        if c and c.get('status') == 'Error':
            errored.setdefault(slot, now)
        else:
            errored.pop(slot, None)
        stopped = not c or (c.get('status') == 'Stopped' and not s.get('mid_restart'))
        if stopped and now - health.get(slot, {}).get('tried', 0) > KEEPALIVE:
            diagnose(slot, 'routine refresh while stopped', now)
        elif c and c.get('status') == 'Error' and not c.get('autoAfk') and now - errored[slot] >= 60:
            diagnose(slot, 'start failed', now)
        elif health.get(slot, {}).get('ok') is False and stopped:
            diagnose(slot, 'retrying failed check', now)
        h = health.get(slot, {})
        rows.append({'slot': slot, 'name': (c or {}).get('username') or slot, 'ok': h.get('ok'),
                     'checked': int(h.get('checked', 0)), 'cause': h.get('cause'),
                     'needsOwner': bool(h.get('needsOwner')), 'transient': bool(h.get('transient')), 'alert': alert_for(slot, c, s, now)})
    publish(rows, now)

last_alerts = {}

def publish(rows, now):
    for row in rows:
        kind = (row['alert'] or '').split(' (')[0].split(' for ')[0]
        if kind != last_alerts.get(row['slot'], ''):
            say(row['slot'], 'ALERT:' if row['alert'] else 'alert cleared', row['alert'] or '')
            last_alerts[row['slot']] = kind
    folder = os.path.dirname(REPORT)
    fd, tmp = tempfile.mkstemp(dir=folder, prefix='.report-')
    with os.fdopen(fd, 'w') as f:
        json.dump({'updated': int(now), 'accounts': rows}, f)
    if os.geteuid() == 0:
        st = os.stat(folder)
        os.chown(tmp, st.st_uid, st.st_gid)
    os.replace(tmp, REPORT)

def load():
    """keep refresh times and alert state across service restarts"""
    try:
        for row in json.loads(pathlib.Path(REPORT).read_text())['accounts']:
            health[row['slot']] = {'tried': row['checked'], 'checked': row['checked'], 'ok': row['ok'],
                                   'cause': row['cause'], 'needsOwner': row['needsOwner'], 'transient': row.get('transient', False)}
    except (OSError, ValueError, KeyError, TypeError):
        pass
