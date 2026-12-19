#!/usr/bin/env python3
import argparse, json, math, statistics
from pathlib import Path
from collections import Counter,defaultdict

def jsonlines(p):
 for line in p.open():
  if line.startswith('{'):
   try: yield json.loads(line)
   except json.JSONDecodeError: continue

def ms(a,b): return round((b-a)/1e6,3)
def pct(values):
 v=sorted(values)
 return dict(n=len(v),p50=round(statistics.median(v),3),p95=round(v[math.ceil(.95*len(v))-1],3),p99=round(v[math.ceil(.99*len(v))-1],3),min=round(v[0],3),max=round(v[-1],3)) if v else dict(n=0)

def analyze(browser, gate, control, render, result):
 o=list(jsonlines(browser)); b=next(q['rows'] for q in o if q['event']=='browser_trace'); clock=[x for q in o if q['event'].startswith('clock_anchors_') for x in q['rows'] if x.get('ns')]; clo=max(int(x['ns'])-round(x['hi']*1e6) for x in clock); chi=min(int(x['ns'])-round(x['lo']*1e6) for x in clock); assert clo<=chi,(clo,chi)
 offset=(clo+chi)//2
 ptr={x['action']:x for x in b if x['event']=='pointer'}
 f=[x for x in b if x['event']=='video_callback']
 events=list(jsonlines(gate)); start=max(int(x['atNs']) for x in events if x['event']=='play_requested'); g=[x for x in events if int(x['atNs'])>=start];
 stages=defaultdict(dict); byid=defaultdict(list)
 for x in g:
  if x['event']=='media_trace': stages[x['stage']][x['seq']]=x
  if x['event'] in ('look_ws_receipt','look_unix_write'):byid[x['action']].append((x['event'],int(x['atNs'])))
 for x in jsonlines(control):
  if x['at']>=start and x['event'] in ('look_actuator_begin','look_xsync_return'):byid[x['action']].append((x['event'],x['at']))
 yaw={}
 for line in render.open():
  if not line.startswith('MCH_FRAME '):continue
  _,ns,stamp,id,x,y,z,ya,pi,*_=line.strip().split();ns=int(ns)
  if ns>=start and id.isdigit(): yaw.setdefault(int(id),(ns,int(stamp),float(ya),float(pi)))
 cap_by_pts={x['pts_ns']:int(x['clock_ns']) for x in stages['capture'].values()}
 enc_by_stamp=defaultdict(list)
 for seq,x in stages['pre_x264'].items():
  if seq in stages['post_x264']: enc_by_stamp[x['source_id']].append((cap_by_pts.get(x['pts_ns']),int(x['clock_ns']),int(stages['post_x264'][seq]['clock_ns'])))
 result=json.loads(result.read_text()); reviewed=[]
 for v in result['trials']:
  out=dict(v); action=v.get('action'); p=ptr.get(action)
  if not p: reviewed.append(out);continue
  actual=round(p['eventMs']*1e6)+offset; handler=round(p['browserMs']*1e6)+offset; stage=dict(byid[action]); camera=yaw.get(action)
  out.update(event_to_handler_ms=ms(actual,handler))
  if 'look_ws_receipt' in stage:
   out['handler_to_node_ms']=ms(handler,stage['look_ws_receipt']);out['node_to_unix_write_ms']=ms(stage['look_ws_receipt'],stage['look_unix_write'])
  if 'look_actuator_begin' in stage:out['unix_to_actuator_ms']=ms(stage['look_unix_write'],stage['look_actuator_begin']);out['actuator_xsync_ms']=ms(stage['look_actuator_begin'],stage['look_xsync_return']);
  if camera and 'look_xsync_return' in stage:
   first=enc_by_stamp.get(camera[1],[])
   out.update(xsync_to_camera_render_ms=ms(stage['look_xsync_return'],camera[0]),first_camera_source_id=camera[1],camera_yaw=camera[2],camera_pitch=camera[3]);
   if first:
    cap,pre,post=first[0]
    if cap:out.update(camera_render_to_capture_ms=ms(camera[0],cap),capture_to_pre_x264_ms=ms(cap,pre))
    out['first_camera_x264_ms']=ms(pre,post)
  if v.get('source_id') is not None:
   display=actual+round(v['latency_ms']*1e6)
   enc=enc_by_stamp.get(v['source_id'],[])
   valid=[k for k in enc if k[2]<=display+2_000_000]
   if valid:
    out['display_source_id_encoder_hits']=len(valid)
    out['display_source_id_encode_to_display_min_ms']=ms(valid[-1][2],display)
    out['display_source_id_encode_to_display_max_ms']=ms(valid[0][2],display)
  reviewed.append(out)
 media=Counter(x['stage'] for x in g if x['event']=='media_trace')
 stages_all={key:pct([x[key] for x in reviewed if key in x and x[key] is not None]) for key in sorted({k for x in reviewed for k in x if k.endswith('_ms')})}
 startup={}
 for e in ['whep_offer_received','whep_answer_ready']:
  row=next((x for x in g if x['event']==e),None)
  if row:startup[e]=ms(start,int(row['atNs']))
 for e in ['pipeline_starting','loopback_candidate_configured','peer_added']:
  row=next((x for x in g if x.get('name')==e),None)
  if row:startup[e]=ms(start,int(row['atNs']))
 for e in ['capture','pre_x264','post_x264']:
  row=stages[e].get(0)
  if row:startup['first_'+e]=ms(start,int(row['clock_ns']))
 click=next(x['browserMs'] for x in b if x['event']=='play_click'); startup['first_video_callback_browser_relative_ms']=round(f[0]['browserMs']-click,3)
 return dict(clock_anchor_width_ms=ms(clo,chi),valid_clock_anchors=len(clock),startup_ms_since_node_play_except_as_noted=startup,media_stage_row_counts=media,joined_stages_ms=stages_all,per_action=reviewed)

def main():
 a=argparse.ArgumentParser();
 for arg in ('browser','gate','control','render','result','out'):a.add_argument(arg,type=Path)
 v=a.parse_args();q=analyze(v.browser,v.gate,v.control,v.render,v.result);v.out.write_text(json.dumps(q,indent=2)+'\n');q.pop('per_action'); print(json.dumps(q,indent=2))
if __name__=='__main__':main()
