#!/usr/bin/env python3
import argparse,json,statistics,math
from pathlib import Path

def load(p):return [json.loads(x) for x in p.open() if x.startswith('{')]
def pctl(items,p):
 v=sorted(items);return v[math.ceil(len(v)*p)-1] if v else None

def scoring(out,gate=None):
 r=next(x['rows'] for x in out if x['event']=='browser_trace');t=[x for x in r if x['event']=='fixture_trial'];f=[x for x in r if x['event']=='video_callback'];a=[x for x in r if x['event']=='pointer'];w=next(x['browserMs'] for x in r if x['event']=='widgets');rows=[];x=[]
 for trial,end in zip(t,[x['browserMs'] for x in t[1:]]+[w]):
  start=trial['browserMs'];v=[q for q in a if start<=q['browserMs']<end];
  clean=len(v)==1 and v[0]['x']==12*trial['direction'] and v[0]['y']==0
  if not clean:rows.append({'trial':trial['id'],'clean':False,'browser_pointers':v,'reason':'missing_or_multiple_or_wrong_sign'});continue
  q=v[0];ts=q['eventMs'];previous=[k['edgeCenter'] for k in f if 0<ts-k['expectedDisplayTime']<150 and k.get('edgeCenter') is not None];mid=statistics.median(previous) if previous else None
  hit=next((k for k in f if ts<=k['expectedDisplayTime']<end and k.get('edgeCenter') is not None and mid is not None and -(k['edgeCenter']-mid)*trial['direction']>=2.5),None)
  y=round(hit['expectedDisplayTime']-ts,2) if hit else None
  rows.append({'trial':trial['id'],'action':q['action'],'latency_ms':y,'source_id':hit['sourceId'] if hit else None,'clean':clean,'event_ms':ts,'baseline_edge':mid,'displayed_edge':hit['edgeCenter'] if hit else None,'reason':None if hit else 'no_signed_camera_edge_before_next_trial'});
  if hit:x.append(y)
 summary=dict(trials=len(t),clean=sum(q['clean'] for q in rows),hits=len(x),misses=[q['trial'] for q in rows if q.get('latency_ms') is None],p50_ms=statistics.median(x) if x else None,p95_ms=pctl(x,.95),p99_ms=pctl(x,.99),within_80ms=sum(y<=80 for y in x),within_120ms=sum(y<=120 for y in x),callbacks=len(f),distinct_source_ids=len({q['sourceId'] for q in f if q['sourceId'] is not None}),decoded_seconds=round((f[-1]['browserMs']-f[0]['browserMs'])/1000,2) if f else None,presentedFrames_delta=f[-1]['presentedFrames']-f[0]['presentedFrames']+1 if f else None,validated_marker_count=sum(x['markerValid'] for x in f),course_target_pose_only=True)
 if gate:
  g=[json.loads(l) for l in gate.open() if l.startswith('{')];start=max(int(k['atNs']) for k in g if k['event']=='play_requested');g=[k for k in g if int(k['atNs'])>=start];pre={k['seq']:k for k in g if k.get('stage')=='pre_x264'};post={k['seq']:k for k in g if k.get('stage')=='post_x264'};d=[(int(post[i]['clock_ns'])-int(k['clock_ns']))/1e6 for i,k in pre.items() if i in post]
  summary.update(x264_ms=dict(n=len(d),p50=statistics.median(d) if d else None,p95=pctl(d,.95)),stages={k['event']:(int(k['atNs'])-start)/1e6 for k in g if k['event'] in ('whep_offer_received','whep_answer_ready')})
 return dict(summary=summary,trials=rows)
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('browser',type=Path);p.add_argument('out',type=Path);p.add_argument('--gate',type=Path);a=p.parse_args()
 z=scoring(load(a.browser),a.gate);a.out.write_text(json.dumps(z,indent=2)+'\n');print(json.dumps(z['summary'],indent=2))
