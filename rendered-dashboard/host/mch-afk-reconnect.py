#!/usr/bin/python3
# Auto-reconnect for every client in the Fieldstation fleet. Runs on the host next to mch_sessions.py.
# Reconnect unless the disconnect is a ban-specific kick or a whitelist. Timing: end of the minute it dropped in,
# wait 1 more minute, then a random point in the next 5 minutes. Ambiguous ban-like text: stay off.
# A client that was stopped on purpose is never started.
# Earning stall (primary only): in world and armed but no sell line for 15 min (then 30, 60), wait a random
# 1-7 min and relog; at most 3 relogs per stall.
import random,json,re,socket,time,pathlib
import mch_sessions as sessions   # keeps every saved Microsoft sign-in fresh and reports failures
SHARED='/var/lib/mch-lan-dashboard-bc080b94-stage/rendered-dashboard-v1/shared'
SOCK=SHARED+'/fleet.sock'
PRIMARY='x3xa'
PRIMARY_LOG=pathlib.Path('/var/lib/mch-lan-dashboard-bc080b94-stage/client-game-12111/rendered-managed-v1/game/fabric-1.21.11-0.20.1/logs/latest.log')
STATE=pathlib.Path('/var/lib/mch-afk-reconnect/state.json')
def log_for(slot): return PRIMARY_LOG if slot==PRIMARY else pathlib.Path('/var/lib/mch-rendered-fleet/slots')/slot/'home/mc/fabric-1.21.11-0.20.1/logs/latest.log'
BANLIKE=re.compile(r'(?i)\bban(ned|s)?\b|\bban\b|blacklist|white.?list|not (on|in) the (server )?list|suspend|appeal|unban|punish|cheat|hack|blocked from|permanently')
# a failed retry repeats the same wait , so attempts are always at least 2 minutes apart
def due(dropped_at): return (int(dropped_at)//60+1)*60+60+random.uniform(0,300)
def reason_from(text):
    """last disconnect/kick reason printed by the client itself (player chat is ignored: it can say anything)"""
    lines=text.splitlines(); found=None
    for i,l in enumerate(lines):
        if '[CHAT]' in l: continue
        m=re.search(r'(?i)(client disconnected with reason:|disconnected from server:|kicked[^:]*:|failed to (login|connect)[^:]*:)\s*(.*)',l)
        if m:
            body=[m.group(3)]
            for n in lines[i+1:i+8]:
                if re.match(r'\[\d\d:\d\d:\d\d\]',n): break
                body.append(n)
            found=' '.join(body).strip()[:400]
    return found
def tail(log):
    with log.open('rb') as f:
        f.seek(max(0,log.stat().st_size-400000)); return f.read().decode(errors='replace')
def drop_time(slot,now):
    """time printed on the client's disconnect line if it is recent, else when we noticed"""
    try:
        h=[l for l in tail(log_for(slot)).splitlines() if 'Client disconnected with reason:' in l and '[CHAT]' not in l][-1]
        hh,mm,ss=map(int,h[1:9].split(':')); lt=time.localtime(now)
        then=time.mktime((lt.tm_year,lt.tm_mon,lt.tm_mday,hh,mm,ss,0,0,-1))
        return then if 0<=now-then<=120 else now
    except (OSError,IndexError,ValueError): return now
def banlike(reason): return bool(reason and BANLIKE.search(reason))
def http(method,path,body=None):
    x=socket.socket(socket.AF_UNIX); x.settimeout(15); x.connect(SOCK)
    b=json.dumps(body).encode() if body else b''
    x.sendall(f'{method} {path} HTTP/1.0\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: {len(b)}\r\n\r\n'.encode()+b)
    with x.makefile('rb') as f: raw=f.read()
    x.close()
    return int(raw.split()[1]), json.loads(raw.split(b'\r\n\r\n',1)[1])
def clients(): return http('GET','/v1/fleet/status')[1]['slots']
def act(slot,action):
    code=http('POST','/v1/fleet/action',{'slot':slot,'action':action})[0]; say(slot,action,code); return code
def read_reason(slot):
    try: return reason_from(tail(log_for(slot)))
    except OSError: return None
HEALTH='/etc/boxhealth.json'
def watch_again(c):
    """boxhealth's x3xa earning alert is switched off while he has it stopped; switch it back on once it is armed"""
    if c['id']!=PRIMARY or not (c.get('afk') or {}).get('active'): return
    try:
        d=json.load(open(HEALTH))
        if d.get('afk') is False: d['afk']=True; pathlib.Path(HEALTH).write_text(json.dumps(d,indent=1)); say('x3xa armed again, earning alert back on')
    except Exception as e: say('health config:',type(e).__name__)
def online():
    try: socket.create_connection(('donutsmp.net',25565),8).close(); return True
    except OSError: return False
def save(s): STATE.parent.mkdir(exist_ok=True); STATE.write_text(json.dumps(s,indent=1))
def say(*a): print(*a,flush=True)
BAL=pathlib.Path('/var/lib/mch-lan-dashboard-bc080b94-stage/state/data/headless-client/rendered-afk-balance.json')
STALL_WAITS=(900,1800,3600)   # no sale this long before relog 1, 2, 3
SALE=re.compile(r'^\[(\d\d):(\d\d):(\d\d)\] \[Render thread/INFO\]: \[System\] \[CHAT\] (?:\x1b\[[0-9;]*m)*\$ (?:\x1b\[[0-9;]*m)*[0-9][0-9.,]*[KMBT]?(?:\x1b\[[0-9;]*m)*\s*$')
def last_sale(now):
    """time of the newest sell line (0 if none in the log), None if the log cannot be used. Log times are UTC."""
    try:
        if now-PRIMARY_LOG.stat().st_mtime>300: return None
        for l in reversed(tail(PRIMARY_LOG).splitlines()):
            m=SALE.match(l)
            if m:
                age=(now-(int(m[1])*3600+int(m[2])*60+int(m[3])))%86400
                return now-(0 if age>86340 else age)
        return 0
    except OSError: return None
def balance(now):
    """(dollars, display step) from the newest sample of the running AFK session, None if there is no fresh one"""
    try:
        cur=json.loads(BAL.read_text())['current']
        if not cur or cur.get('endedAt') or now-cur['samples'][-1]['time']/1000>300: return None
        m=re.fullmatch(r'\$([0-9.,]+)([KMBT]?)',cur['samples'][-1]['amount'])
        unit={'':1,'K':1e3,'M':1e6,'B':1e9,'T':1e12}[m[2]]
        return float(m[1].replace(',',''))*unit,unit
    except (OSError,ValueError,KeyError,IndexError,TypeError): return None
def stall_step(c,s,t,now,persist):
    """c = x3xa, s = its reconnect state, t = its stall state (kept while s is cleared)"""
    afk=c.get('afk') or {}
    if not (c.get('autoAfk') and c.get('startMode')!='idle' and c.get('status')=='Running' and c.get('inWorld')
            and afk.get('active')) or s.get('latched'):
        t.pop('since',None); t.pop('relog_at',None); return   # window starts again once it is back and armed
    sale=last_sale(now)
    if sale is not None:   # primary: sell messages in chat
        t.pop('value',None); t.setdefault('since',now)
        if sale>t['since']:
            if t.get('relogs'): say(c['id'],'selling again after',t['relogs'],'stall relog(s)')
            t.clear(); t['since']=sale
        how,need='no sell message',0
    else:   # fallback: shown balance flat
        b=balance(now)
        if b is None: t.pop('since',None); t.pop('relog_at',None); return   # unknown is not a stall
        value,unit=b
        if value!=t.get('value'):   # earned, or spent: new baseline
            relogs=t.get('relogs',0) if 'value' not in t else 0
            t.clear(); t.update(value=value,since=now,relogs=relogs); return
        t.setdefault('since',now)
        # coarse display (e.g. billions): allow two display steps at about $10M/h before calling it flat
        how,need='balance flat',0.2*unit/10e6*3600
    n=t.get('relogs',0)
    if n>=len(STALL_WAITS): return   # gave up; boxhealth stays red for a person to look
    if now-t['since']<max(STALL_WAITS[n],need): t.pop('relog_at',None); return
    if not t.get('relog_at'):
        t['relog_at']=due(now)
        say(c['id'],'stopped earning:',how,'for',int((now-t['since'])/60),'min - relog',n+1,'of',len(STALL_WAITS),'at',time.strftime('%T',time.localtime(t['relog_at']))); return
    if now<t['relog_at'] or not online(): return
    t.pop('relog_at'); t.pop('since'); t['relogs']=n+1
    say(c['id'],'stall relog',n+1)
    s['mid_restart']=True; persist()   # if anything dies from here, the reconnect logic still owes the start
    if act(c['id'],'stop')!=200: s.pop('mid_restart'); return
    for _ in range(30):
        time.sleep(1)
        if next((x.get('status') for x in clients() if x['id']==c['id']),None)=='Stopped': break
    if act(c['id'],'start-afk')==200: s['mid_restart']=False; s['hands_off_until']=now+90
    if n+1==len(STALL_WAITS): say(c['id'],'last stall relog; no more until it earns again')
def step(c,s,now):
    """c = one fleet client, s = its saved state"""
    slot=c['id']; status=c.get('status'); afk=c.get('afk') or {}
    if status=='Running' and c.get('inWorld') and (afk.get('active') or c.get('startMode')=='idle'):
        if s.get('down_since') or s.get('latched'): say(slot,'back in world and armed')
        s.clear(); return
    if s.get('latched'):
        if not s.get('stopped'): s['stopped']=act(slot,'stop')==200
        return
    mine=s.get('mid_restart')   # we stopped it ourselves and still owe the start
    if not mine and not c.get('autoAfk'): s.clear(); return   # stopped on purpose
    if now<s.get('hands_off_until',0): return
    busy=afk.get('flow') in ('waiting-for-world-and-target','already-starting','temporary-renderer-active')
    dropped=status=='Error' or (status=='Running' and not c.get('inWorld') and not busy) or status=='Stopped'   # Stopped but not on purpose = crashed supervisor or reboot
    if status=='Starting':   # a join that hangs on bad internet counts as failed after 10 minutes
        s['starting_since']=s.get('starting_since') or now
        dropped=now-s['starting_since']>600
    else: s.pop('starting_since',None)
    if not dropped: return
    reason=read_reason(slot)
    if banlike(reason):
        s['latched']={'at':time.strftime('%F %T %Z'),'reason':reason}; say(slot,'STAYING OFF, ban or whitelist wording:',reason)
        s['stopped']=act(slot,'stop')==200; return
    if not s.get('down_since'):
        # our last reconnect did not get back in: refresh the session now, not after more silent retries
        if s.get('tries',0)>=1: sessions.diagnose(slot,'reconnect %d did not get back in'%s['tries'],now)
        s['down_since']=drop_time(slot,now); s['retry_at']=due(s['down_since'])
        say(slot,'down:',reason or 'no reason logged','- retry at',time.strftime('%T',time.localtime(s['retry_at'])))
    if now<s['retry_at']: return
    if not online(): return   # internet still out: wait, do not spend a try
    s['tries']=s.get('tries',0)+1; s.pop('down_since',None)
    say(slot,'reconnect attempt',s['tries'])
    if status!='Stopped':
        s['mid_restart']=True; act(slot,'stop')
        for _ in range(30):
            time.sleep(1)
            if next((x.get('status') for x in clients() if x['id']==slot),None)=='Stopped': break
    else: s['mid_restart']=True
    sessions.before_start(slot,now)
    if act(slot,'start' if c.get('startMode')=='idle' else 'start-afk')==200: s['mid_restart']=False; s['hands_off_until']=now+90
def main():
    sessions.load()
    while True:
        try:
            all_=json.loads(STATE.read_text()) if STATE.exists() else {}
            state=all_.get('clients',{})
            stall=all_.get('stall',{})
            def persist(): save({'clients':state,'stall':stall,'checked':time.strftime('%F %T %Z')})
            fleet=clients()
            for c in fleet:   # a stopped client is skipped per client (autoAfk false)
                s=state.setdefault(c['id'],{})
                try: step(c,s,time.time()); watch_again(c)
                except Exception as e: say(c['id'],'check failed:',type(e).__name__,str(e)[:120])
                if c['id']!=PRIMARY: continue
                try: stall_step(c,s,stall,time.time(),persist)
                except Exception as e: say(c['id'],'check failed:',type(e).__name__,str(e)[:120])
            persist()
            try: sessions.tick(fleet,state,time.time())
            except Exception as e: say('session check failed:',type(e).__name__,str(e)[:120])
        except Exception as e: say('check failed:',type(e).__name__,str(e)[:120])
        time.sleep(10)
if __name__=='__main__': main()
