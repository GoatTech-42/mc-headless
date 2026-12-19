#!/usr/bin/env python3
import json
from pathlib import Path
R=[]
def put(t,k,**values):R.append(dict(at_ms=round(t*1000),kind=k,**values))
def phase(t,name):put(t,'phase',name=name)
def hold(t,sec,key):put(t,'key',key=key,on=True);put(t+sec,'key',key=key,on=False)
def click(t,button,sec=.09):put(t,'button',button=button,on=True);put(t+sec,'button',button=button,on=False)
def look(t,x,y=0):put(t,'look',x=x,y=y)
def flip(t):
 for i in range(12):look(t+i*.105,100)
phase(0,'contrast-strafe');
for i in range(60):
 t=i+.2;s=-1 if i%2==0 else 1;look(t,s*12);hold(t+.32,.195,'a' if s<0 else 'd')
phase(60,'entity-pens-walk-and-jump');flip(60.2)
hold(62,6.2,'w');hold(62.2,1.5,'Control_L');hold(64.5,.16,'space')
for i in range(10):
 t=70+4.8*i;s=-1 if i%2==0 else 1
 for j in range(3):look(t+.13*j,s*100)
 hold(t+.61,.22,'a' if i%2==0 else 'd')
 for j in range(3):look(t+2.21+.13*j,-s*100)
for t in (75.,85.,95.,105.,115.):hold(t+.1,.16,'space')
phase(120,'new-chunks-and-return');hold(120.12,.075,'space');hold(120.33,.075,'space');hold(121,38,'w');hold(123,1.0,'space');hold(164,38,'s');hold(200,.38,'Shift_L');
phase(210,'entity-pens-hotbar-and-held-actions');
for i in range(15):
 t=211+3.7*i;look(t,28 if i%4<2 else -28);hold(t+.38,.09,str(i%3+1));click(t+.78,1,.42 if i%4==0 else .09);click(t+1.45,3,.42 if i%4==1 else .09);hold(t+2.27,.22,'a' if i%2==0 else 'd')
phase(270,'rapid-turn-and-strafe');
for i in range(86):
 t=270.2+i*.335;s=1 if i%4<2 else -1;look(t,s*32);hold(t+.08,.12,'a' if i%2==0 else 'd')
phase(300,'complete');R.sort(key=lambda x:x['at_ms']);
Path(__file__).with_name('course-plan.json').write_text(json.dumps(dict(name='private-course-v1',duration_ms=300000,seed='course-seed',events=R),separators=(',',':'))+'\n')
print(len(R),'planned events')
