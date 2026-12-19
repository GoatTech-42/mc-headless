#!/usr/bin/env python3
"""Non-browser fixture observer. The same replay drives game's normal X11 input."""
import json,os,pathlib,sys,time
sys.path.insert(0,'/fixture'); import x11
from x11 import x,t,D
assert pathlib.Path('/data/MCH_LATENCY_FIXTURE').read_text().strip()=='mc-headless-private-play-v1'
p=json.loads(pathlib.Path('/fixture/node/course.json').read_text()); assert p['name']=='private-course-v1' and p['duration_ms']==300000

def stamp():
 d=x11.region(4,4,96,5);v=[]
 for i in range(24):
  px=4*i+1; z=(2*96+px)*3; q=(3*96+px)*3
  m=(sum(d[z:z+6])+sum(d[q:q+6]))/12
  if 70<m<180:return None
  v.append(int(m>=180))
 if v[:4]!=[1,0,1,0]:return None
 g=sum(v[i+4]<<i for i in range(16));ck=sum(v[i+20]<<i for i in range(4));
 if (g^(g>>4)^(g>>8)^(g>>12))&15!=ck:return None
 a=g
 while g>>1:g>>=1;a^=g
 return a

def emit(event,**d):print(json.dumps(dict(event=event,ns=time.monotonic_ns(),**d),separators=(',',':')))
keys=set();buttons=set();phase=None;frames=0;now=time.monotonic_ns();start=now+200_000_000; deadline=start+300_000_000_000; maxlag=0; af=iter(p['events']);v=next(af);idx=0
try:
 while now<=deadline:
  horizon=start+v['at_ms']*1_000_000 if v else deadline+1
  sample_at=min(horizon,start+idx*50_000_000//3)
  if sample_at>now:time.sleep((sample_at-now)/1e9)
  now=time.monotonic_ns()
  if v and now>=horizon:
   kind=v['kind'];maxlag=max(maxlag,now-horizon)
   if kind=='phase':phase=v['name'];print(json.dumps(dict(event='course_phase',name=phase,ns=now,start_ns=start,planned_ms=v['at_ms'])))
   elif kind=='look':t.XTestFakeRelativeMotionEvent(D,v['x'],v['y'],0);x.XSync(D,0)
   elif kind=='key':
    k=v['key'];x11.key(k,'down' if v['on'] else 'up');(keys.add if v['on'] else keys.discard)(k)
   elif kind=='button':
    k=v['button'];t.XTestFakeButtonEvent(D,k,int(v['on']),0);x.XSync(D,0);(buttons.add if v['on'] else buttons.discard)(k)
   else:raise RuntimeError('bad timeline')
   v=next(af,None)
  if now>=start+idx*50_000_000//3:
   s=stamp();roi=None
   if idx%6==0:
    d=x11.region(374,116,12,10);roi=round(sum(d)/len(d),2)
   emit('x11_marker',snapshot_sample=idx,source_id=s,phase=phase,roi_mean=roi)
   idx=max(idx+1,((now-start)*3)//50_000_000+1)
finally:
 for k in keys:x11.key(k,'up')
 for k in buttons:t.XTestFakeButtonEvent(D,k,0,0)
 x.XSync(D,0);emit('lab_end',max_schedule_lag_ms=round(maxlag/1e6,3));sys.stdout.flush()
