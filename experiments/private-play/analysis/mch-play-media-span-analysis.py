#!/usr/bin/env python3
"""Join the already-instrumented fixture WebRTC receive and worker RTP boundaries."""
import argparse,json,math,statistics
from collections import defaultdict
from pathlib import Path

def load(p):
 for l in p.open():
  if l.startswith('{'):
   try:yield json.loads(l)
   except json.JSONDecodeError:continue

def quant(a):
 if not a:return {'n':0}
 q=sorted(a);return dict(n=len(q),p50=round(statistics.median(q),3),p95=round(q[math.ceil(.95*len(q))-1],3),min=round(q[0],3),max=round(q[-1],3))

def calc(probe,gate):
 b=list(load(probe));rows=next(x['rows'] for x in b if x['event']=='browser_trace'); f=[x for x in rows if x['event']=='video_callback'];
 clock=[a for x in b if x['event'].startswith('clock_anchors_') for a in x['rows'] if a.get('ns')];lo=max(int(x['ns'])-round(x['hi']*1e6) for x in clock);hi=min(int(x['ns'])-round(x['lo']*1e6) for x in clock);assert lo<=hi,'clock offset not bounded';offset=(lo+hi)//2
 e=list(load(gate));start=max(int(x['atNs']) for x in e if x['event']=='play_requested');e=[x for x in e if int(x['atNs'])>=start]
 traces=defaultdict(list)
 for t in e:
  if t['event']=='media_trace':traces[t['stage']].append(t)
 def by_rtp(t):
  d=defaultdict(list)
  for p in traces[t]:
   if p.get('rtp_timestamp') is not None:d[int(p['rtp_timestamp'])].append(p)
  return d
 pay=by_rtp('rtp_payloader_out');rtpbin=by_rtp('rtpbin_out');post=defaultdict(list)
 for t in traces['post_x264']:post[t['pts_ns']].append(t)
 samples=[];misses=defaultdict(int)
 for x in f:
  stamp=x.get('rtpTimestamp');e1=x.get('receiveTime');e2=x.get('presentationTime');s=dict(rtp_timestamp=stamp,source_id=x.get('sourceId'))
  if e1 is None or e2 is None:misses['browser_receive_or_submit_timestamp_missing']+=1;continue
  s.update(receive_to_submit_ms=e2-e1,receive_to_expected_ms=x['expectedDisplayTime']-e1,submit_to_expected_ms=x['expectedDisplayTime']-e2)
  s['browser_ms_since_first_callback']=x['browserMs']-f[0]['browserMs']
  if stamp is None:misses['browser_rtp_timestamp_missing']+=1;samples.append(s);continue
  rx=round(e1*1e6)+offset
  def choose(table):
   zs=table.get(int(stamp),[]);v=[z for z in zs if int(z['clock_ns'])<=rx+max(1000000,hi-lo)];return v[0] if v else None
  p=choose(pay);rt=choose(rtpbin)
  if rt:s['rtpbin_marker_to_receive_ms']=(rx-int(rt['clock_ns']))/1e6
  elif p:s['payloader_marker_to_receive_ms']=(rx-int(p['clock_ns']))/1e6
  else:misses['rtp_egress_unjoined']+=1
  if p:
   pk=[y for y in post.get(p['pts_ns'],[]) if int(y['clock_ns'])<=int(p['clock_ns'])]
   if len(pk)==1:s['encoder_to_payloader_marker_ms']=(int(p['clock_ns'])-int(pk[0]['clock_ns']))/1e6
   else:misses['encoder_pts_exact_unjoined']+=1
  samples.append(s)
 periods=[]
 n=int(math.ceil((f[-1]['browserMs']-f[0]['browserMs'])/1000))
 for i in range(0,n,25):
  v=[x for x in samples if i*1000<=x['browser_ms_since_first_callback']<(i+25)*1000]; periods.append(dict(start_elapsed_seconds=i,receiving_to_submit_ms=quant([x['receive_to_submit_ms'] for x in v]),receiving_to_expected_display_ms=quant([x['receive_to_expected_ms'] for x in v])))
 keys={z for y in samples for z in y if z.endswith('_ms') and z!='browser_ms_since_first_callback'}
 return dict(clock_offset_bracket_ms=(hi-lo)/1e6,callbacks=len(f),matched_worker_trace_counts={k:len(v) for k,v in traces.items()},unavailable_join_counts=dict(misses),spans={k:quant([s[k] for s in samples if k in s]) for k in sorted(keys)},periods=periods,samples=samples)

if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('browser',type=Path);p.add_argument('gate',type=Path);p.add_argument('out',type=Path);a=p.parse_args();q=calc(a.browser,a.gate);a.out.write_text(json.dumps(q,indent=2)+'\n');q.pop('samples');print(json.dumps(q,indent=2))
