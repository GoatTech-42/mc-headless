#!/usr/bin/env python3
import json,math,re,statistics,sys
from collections import Counter,defaultdict
from pathlib import Path
PHASES=[(0,60,'contrast-strafe'),(60,120,'entity-pens-walk-and-jump'),(120,210,'new-chunks-and-return'),(210,270,'entity-pens-hotbar-and-held-actions'),(270,300,'rapid-turn-and-strafe')]
def lines(p):
 for l in p.open():
  if l.startswith('{'):
   try:yield json.loads(l)
   except json.JSONDecodeError:continue
def stats(values):
 a=sorted(values)
 if not a:return {'n':0}
 return {k:round(v,4) for k,v in dict(n=len(a),min=a[0],p50=statistics.median(a),p95=a[math.ceil(.95*len(a))-1],max=a[-1]).items()}
def evs_byid(r):return {x['name']:x for x in r if x['event']=='course_phase'}
def classify(root):
 trace=list(lines(root/'event-trace.txt'));phase_trace=evs_byid(trace);r0=phase_trace[PHASES[0][2]]
 browser=next((x for x in trace if x['event']=='browser_trace'),None)
 isplay=browser is not None
 if isplay:
  wall0=int(r0['clock_ns']);printable='virtual-seat-Play';rows=browser['rows'];start=evs_byid(rows)[PHASES[0][2]]['browserMs'];
  base_frames=[(x['expectedDisplayTime']-start,x.get('sourceId'),x['presentedFrames'],x.get('roiMean'),x.get('callbackWorkMs'),x.get('receiveTime')) for x in rows if x['event']=='video_callback']
  rtc=[x['values'] for x in rows if x['event']=='rtc_stats']; done=any(x['event']=='returned_widgets' and x['mode']=='widgets' and not (x['worker'] or x['peer'] or x['armed']) for x in trace)
 else:
  wall0=int(r0['start_ns']);printable='no-media-local-X11-snapshot';base_frames=[((x['ns']-wall0)/1e6,x.get('source_id'),x['snapshot_sample'],x.get('roi_mean'),None,None) for x in trace if x['event']=='x11_marker'];rtc=[];done=any(x['event']=='lab_end' for x in trace)
 f=[x for x in base_frames if 0<=x[0]<300000]; assert f,'no in-window samples'
 W=[set() for _ in range(300)];potential=[0]*300;potential[0]=1;potential[-1]=1;unseen_steps=0;prev=None;gap_data=[];dropped=0;bad=0;invalid=0;have_display=0;received_to_presentation=[]
 for row in f:
  tp,mark,seq,*_=row
  if row[5] is not None:received_to_presentation.append(tp+start-row[5])
  if not isinstance(mark,int):invalid+=1;continue
  if prev:
   if mark==prev[1]:continue
   diff=(mark-prev[1])%65536
   if not 0<diff<33000:bad+=1;continue
   if diff>1:
    unseen_steps+=diff-1
    for i in range(int(prev[0]//1000),int(tp//1000)+1):potential[i]+=diff-1
   dt=tp-prev[0]
   if dt>=200:
    uncertain=False
    sub=[k for k in f if prev[0]<=k[0]<=tp]
    # In browser mode missing presentedFrames between callbacks breaks proof of a freeze;
    # in lab mode missing snapshot ordinals break proof at the observer's cadence.
    if any(j[2]-i[2]>1 for i,j in zip(sub,sub[1:])) or any(k[1] is None for k in sub):uncertain=True
    gap_data.append(dict(start_ms=round(prev[0],2),duration_ms=round(dt,2),reason='observer_gap_or_invalid_marker' if uncertain else 'no_fresh_source_seen_in_contiguous_trace',source_diff=diff,observer_ordinal_delta=seq-prev[2]))
  W[int(tp//1000)].add(mark);prev=row;have_display+=1
 per=[];g=list(lines(root/'cgroup.jsonl'));c=[q for q in g if q.get('kind')=='sample' and wall0<=q['monotonic_ns']<wall0+300_000_000_000]
 def cpu(a):
  q=[]
  for u,v in zip(a,a[1:]):
   dur=(v['monotonic_ns']-u['monotonic_ns'])/1e9
   d=(v['cpu_stat']['usage_usec']-u['cpu_stat']['usage_usec'])/10000/dur
   q.append(d)
  return stats(q)
 media=[]
 if isplay and (root/'gate.log').exists():media=list(lines(root/'gate.log'))
 def span_stats(c):
  if len(c)<2:return {'work_cpu_pct_one_core':cpu(c)}
  a,b=c[0],c[-1];u,v=a['cpu_stat'],b['cpu_stat']; periods=v['nr_periods']-u['nr_periods'];delta=v['nr_throttled']-u['nr_throttled'];
  return dict(work_cpu_pct_one_core=cpu(c),throttle_periods_pct=round(delta/periods*100,2) if periods else None,cpu_throttled_span_ms=round((v['throttled_usec']-u['throttled_usec'])/1000,1),memory_mib=stats([k['memory_current_bytes']/1048576 for k in c]),swap_peak_bytes=max(k['swap_current_bytes'] or 0 for k in c),oom_kill_delta=b['memory_events']['oom_kill']-a['memory_events']['oom_kill'])
 pose=[];ents=[]
 for l in (root/'render.log').open():
  if l.startswith('MCH_FRAME '):
   _,ns,mark,action,x,y,z,yaw,pitch,chunks,loaded,keys,flying=l.split(); d=(int(ns)-wall0)/1e9
   if -1<=d<=301:pose.append((d,float(x),float(y),float(z),float(yaw),float(pitch),int(chunks),int(loaded),int(keys),flying=='true'))
  elif l.startswith('MCH_RENDERED_ENTITIES '):
   _,ns,msg=l.split(' ',2);d=(int(ns)-wall0)/1e9;m=re.search(r'E:\s*(\d+)\s*/\s*(\d+)',msg)
   if -1<=d<=301 and m:ents.append((d,*map(int,m.groups())))
 for a,b,n in PHASES:
  ps=[q for q in pose if a<=q[0]<b]; es=[q for q in ents if a<=q[0]<b];fs=[q for q in f if a*1000<=q[0]<b*1000]; seg=c and [q for q in c if a<=(q['monotonic_ns']-wall0)/1e9<b]; wx=[len(w) for w in W[a:b]]
  per.append(dict(phase=n,windows_ge28=sum(v>=28 for v in wx),windows=b-a,distinct_fps=stats(wx),roi_mean=stats([x[3] for x in fs if x[3] is not None]),render_records=len(ps),x=stats([q[1] for q in ps]),y=stats([q[2] for q in ps]),z=stats([q[3] for q in ps]),yaw=stats([q[4] for q in ps]),loaded_chunks=stats([q[6] for q in ps]),loaded_entities=stats([q[7] for q in ps if q[7]>=0]),renderer_reported_entities=stats([q[1] for q in es]),flying_records=sum(q[9] for q in ps),key_bits_seen=sorted({q[8] for q in ps}),cgroup=span_stats(seg)))
 present_span=f[-1][2]-f[0][2]+1
 rtc_track=[x for rows in rtc for x in rows if x.get('type')=='inbound-rtp']
 watts=None
 for line in (root/'event-trace.txt').open():
  if any(s in line for s in ('Service runtime:', 'CPU time consumed:', 'Memory peak:')):
   if watts is None:watts=[]
   watts.append(line.strip())
 result=dict(stage=root.name,scope=printable,completed_return=done,course_start_host_monotonic_ns=wall0,measurement_completed=phase_trace.get('complete') is not None,observer_samples=len(f),observer_span=present_span,observer_skips=max(0,present_span-len(f)),valid_source_observations=len(f)-invalid,fresh_source_ids=have_display,bad_marker_sequence=bad,windows_qualified=sum(len(w)>=28 for w in W),generous_windows_upper_bound_if_every_unseen_source_were_present=sum(len(w)+u>=28 for w,u in zip(W,potential)),source_id_increments_not_observed=unseen_steps,source_cadence_gate_pass=not bad and sum(len(w)>=28 for w in W)>=285,distinct_fps=stats([len(w) for w in W]),window_distinct_frame_counts=[len(w) for w in W],source_gap_200ms_or_more=gap_data,confirmed_source_gap_count=sum(q['reason'].startswith('no_fresh') for q in gap_data),capture_probe_callback_work_ms=stats([x[4] for x in f if x[4] is not None]),browser_receive_to_expected_presentation_ms=stats(received_to_presentation),browser_separate_cgroup=watts,rtc_start_end=rtc_track[:1]+rtc_track[-1:] if rtc_track else [],cgroup=span_stats(c),phases=per)
 if isplay:
  z=[k for k in media if k.get('name')=='pipeline_stopped' and int(k['atNs'])>=wall0];result['worker_reported_zero_after_play']=bool(z and z[-1].get('encoders')==0 and z[-1].get('peers')==0)
 return result
if __name__=='__main__':
 assert len(sys.argv)==3
 r=classify(Path(sys.argv[1]));Path(sys.argv[2]).write_text(json.dumps(r,indent=2)+'\n');r.pop('window_distinct_frame_counts');print(json.dumps(r,indent=2))
