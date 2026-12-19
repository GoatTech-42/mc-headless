#!/usr/bin/env python3
"""Isolated X11 normal-input vertical slice, not a substitute for Fabric's own watchdog."""
import json, os,pathlib,selectors,socket,sys,time
sys.path.insert(0,'/fixture');import x11
root=pathlib.Path('/data/private-bridge');p=root/'fixture-play-controls.sock'; assert root.resolve()==root and root.stat().st_mode&0o777==0o700
assert not p.exists() and not p.is_symlink()
last_look=root/'latest-look-id'
held=set(); buttons=set(); conn=None; pending=b''; until=0; gen=None; last=-1
sel=selectors.DefaultSelector(); srv=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);srv.bind(str(p));p.chmod(0o600);srv.listen(1);srv.setblocking(False);sel.register(srv,selectors.EVENT_READ)
keys={'KeyW':'w','KeyA':'a','KeyS':'s','KeyD':'d','Space':'space','ShiftLeft':'Shift_L','ControlLeft':'Control_L','KeyE':'e',**{f'Digit{i}':str(i) for i in range(1,10)}}
def log(event,**kw):print(json.dumps(dict(event=event,at=time.monotonic_ns(),**kw),separators=(',',':')),flush=True)
def button(k,d):x11.t.XTestFakeButtonEvent(x11.D,k,d,0);x11.x.XSync(x11.D,0)
def clear(why):
 for k in tuple(held):x11.key(keys[k],'up')
 for n in tuple(buttons):button(n,0)
 held.clear();buttons.clear();log('neutral',why=why);return 0
def drop(c):
 global conn,gen,last,until,pending
 until=clear('control_disconnect');sel.unregister(c);c.close();conn=None;gen=None;last=-1;pending=b''
def process(m):
 global until,gen,last
 now=time.monotonic(); t=m.get('t')
 if not isinstance(m.get('g'),str) or len(m['g'])!=32 or not isinstance(m.get('s'),int):raise ValueError()
 if t=='open':
  if gen is not None or m['s']!=0:raise ValueError()
  gen=m['g'];last=0;until=now+.25;log('armed');return
 if m['g']!=gen or m['s']<=last:raise ValueError()
 last=m['s']
 if t=='clear':until=clear('peer_clear');gen=None;return
 if not until or now>=until:raise ValueError()
 until=now+.25
 if t=='ping':return
 if t=='key' and m.get('code') in keys and type(m.get('on')) is bool:
  k=m['code'];on=m['on'];
  if (k in held)==on:return
  x11.key(keys[k],'down' if on else 'up'); held.add(k) if on else held.discard(k)
 elif t=='button' and type(m.get('b')) is int and m['b'] in (1,3) and type(m.get('on')) is bool:
  k=m['b'];on=m['on'];
  if (k in buttons)==on:return
  button(k,int(on));buttons.add(k) if on else buttons.discard(k)
 elif t=='look' and all(type(m.get(k)) is int and abs(m[k])<=100 for k in ('x','y')):
  # The X server generates ordinary cursor motion, read by the game's existing input/sensitivity path.
  action=m.get('action')
  if not isinstance(action,int) or not 0<action<100000000:raise ValueError()
  log('look_actuator_begin',action=action,sequence=last,x=m['x'],y=m['y']);tmp=root/'latest-look-id-next';tmp.write_text(str(action));tmp.replace(last_look)
  x11.t.XTestFakeRelativeMotionEvent(x11.D,m['x'],m['y'],0);x11.x.XSync(x11.D,0)
  log('look_xsync_return',action=action,sequence=last)
 elif t=='scroll' and type(m.get('dy')) is int and m['dy'] in (-1,1):
  k=4 if m['dy']<0 else 5;button(k,1);button(k,0)
 else:raise ValueError()
 log('normal_input_dispatched',kind=t,sequence=last,keys=sorted(held),buttons=sorted(buttons))
try:
 while True:
  if until and time.monotonic()>=until:
   until=clear('independent_x11_watchdog');gen=None;last=-1
   if conn:drop(conn)
  for record,_ in sel.select(.015):
   if record.fileobj is srv:
    c,_=srv.accept()
    if conn is not None:c.close();continue
    conn=c;c.setblocking(False);sel.register(c,selectors.EVENT_READ)
   else:
    c=record.fileobj
    try:
     b=c.recv(2048)
     if not b:drop(c);continue
     pending+=b
     if len(pending)>4096:raise ValueError()
     while b'\n' in pending:
      raw,pending=pending.split(b'\n',1);process(json.loads(raw))
    except (OSError,ValueError,TypeError):drop(c)
finally:
 clear('exit');p.unlink(missing_ok=True)
