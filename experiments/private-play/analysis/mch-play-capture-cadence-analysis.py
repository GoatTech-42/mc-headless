#!/usr/bin/env python3
import json,math,statistics,sys
from pathlib import Path
from collections import Counter

def jsonlines(p):
 for x in p.open():
  if x.startswith('{'):
   try:yield json.loads(x)
   except json.JSONDecodeError:continue

def med(a):return round(statistics.median(a),3) if a else None

def stat(a):
 if not a:return {'n':0}
 x=sorted(a);return dict(n=len(a),p50=med(x),p95=round(x[math.ceil(.95*len(x))-1],3),max=round(x[-1],3))

def run(folder):
 phases=[x for x in jsonlines(folder/'event-trace.txt') if x['event']=='course_phase']; start=int(next(x['clock_ns'] for x in phases if x['name']=='contrast-strafe')); stop=start+300*10**9
 gates=list(jsonlines(folder/'gate.log')); playback=max(int(x['atNs']) for x in gates if x['event']=='play_requested');live=[x for x in gates if int(x['atNs'])>=playback]; media=[x for x in live if x.get('clock_ns') and start<=int(x['clock_ns'])<stop and x.get('event')=='media_trace'];
 w=[set() for _ in range(300)];last=None;seen=repeats=skipped=0;all_ids=[]
 for z in media:
  if z['stage']!='pre_x264' or z['source_id']<0:continue
  m=z['source_id'];i=(int(z['clock_ns'])-start)//10**9
  if m==last:repeats+=1;continue
  if last is not None:skipped+=(m-last-1)%65536
  last=m;w[i].add(m);seen+=1
 for z in media:
  if z['stage']=='capture':all_ids.append(int(z['pts_ns']))
 g=[x for x in live if x.get('event')=='render_notify_snap' and start<=int(x['snap_ns'])<stop]
 notice_coalesce=sum(x.get('skipped',0) for x in live if x.get('event')=='render_notice_coalesced');nt=Counter(x.get('event') for x in live if x.get('event','').startswith('render_'))
 if g:
  spans=dict(render_postswap_to_notice_receipt_ms=stat([(int(x['notice_ns'])-int(x['game_ns']))/1e6 for x in g]),notice_receipt_to_snapshot_ms=stat([(int(x['snap_ns'])-int(x['notice_ns']))/1e6 for x in g]),postswap_to_snapshot_ms=stat([(int(x['snap_ns'])-int(x['game_ns']))/1e6 for x in g]),matching_requested=sum(x['source_id']==x['expected_source_id'] for x in g),superseding=sum(x['source_id']!=x['expected_source_id'] for x in g))
 else:spans={}
 return dict(in_window_media_input=Counter(x['stage'] for x in media),pre_x264_distinct_ids=seen,pre_x264_repeats=repeats,pre_x264_missing_source_increments=skipped,pre_x264_windows_ge28=sum(len(z)>=28 for z in w),pre_x264_unique_fps_median=med([len(z) for z in w]),capture_pts_monotonic=all(a<b for a,b in zip(all_ids,all_ids[1:])) if all_ids else None,render_notice_coalesced_source_ids=notice_coalesce,render_notice_event_counts=nt,render_notice_spans=spans)

if __name__=='__main__':
 x=run(Path(sys.argv[1]));Path(sys.argv[2]).write_text(json.dumps(x,indent=2)+'\n');print(json.dumps(x,indent=2))
