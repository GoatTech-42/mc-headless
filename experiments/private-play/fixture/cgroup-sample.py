#!/usr/bin/env python3
"""Collect inside a dedicated cgroup. Input cmdlines and environment are never recorded."""
import argparse,json,os,pathlib,re,sys,time
p=argparse.ArgumentParser();p.add_argument('--seconds',type=int,required=True);p.add_argument('--phase',required=True);p.add_argument('--phase-file',type=pathlib.Path);a=p.parse_args()
assert 1<=a.seconds<=1200 and re.fullmatch(r'[a-zA-Z0-9_-]{1,40}',a.phase)
P=pathlib.Path; cg=P('/sys/fs/cgroup'); assert (cg/'cgroup.controllers').exists()
clk=os.sysconf('SC_CLK_TCK'); page=os.sysconf('SC_PAGE_SIZE')
def raw(name):
 try:return (cg/name).read_text().strip()
 except FileNotFoundError:return None
def stats(name):return {k:int(v) for k,v in (x.split() for x in (raw(name) or '').splitlines())}
def val(name):
 v=raw(name)
 return int(v) if v and v.isdecimal() else v
def proc():
 result=[]
 for d in P('/proc').iterdir():
  if not d.name.isdecimal():continue
  try:
   name=d.joinpath('comm').read_text().strip(); f=d.joinpath('stat').read_text().rsplit(')',1)[1].split(); st=d.joinpath('status').read_text().splitlines()
   rss=next((int(x.split()[1])*1024 for x in st if x.startswith('VmRSS:')),int(f[21])*page)
   result.append({'pid':int(d.name),'ppid':int(f[1]),'name':name,'start_ticks':int(f[19]),'user_ticks':int(f[11]),'sys_ticks':int(f[12]),'rss_bytes':rss})
  except (FileNotFoundError,ProcessLookupError,PermissionError,IndexError,ValueError):continue
 return sorted(result,key=lambda d:d['pid'])
print(json.dumps({'kind':'measurement_metadata','cpu_max':raw('cpu.max'),'memory_max':val('memory.max'),'memory_swap_max':val('memory.swap.max'),'clock_ticks_per_second':clk,'sample_period_seconds':1,'clock':'monotonic_ns','peer_count':'not measured by this collector'}),flush=True)
t0=time.monotonic(); deadline=t0+a.seconds
for i in range(a.seconds+1):
 time.sleep(max(0,t0+i-time.monotonic())); secs=time.monotonic()-t0; name=a.phase
 if a.phase_file:
  try:
   text=a.phase_file.read_text().strip()
   if re.fullmatch(r'[a-zA-Z0-9_-]{1,40}',text):name=text
  except FileNotFoundError:pass
 ps=proc()
 print(json.dumps({'kind':'sample','monotonic_ns':time.monotonic_ns(),'at_seconds':round(secs,4),'phase':name,'cpu_stat':stats('cpu.stat'),'memory_current_bytes':val('memory.current'),'memory_peak_bytes':val('memory.peak'),'swap_current_bytes':val('memory.swap.current'),'memory_events':stats('memory.events'),'processes':ps,'ffmpeg_count':sum(x['name']=='ffmpeg' for x in ps),'media_server_process_count':sum(x['name']=='mediamtx' for x in ps)},separators=(',',':')),flush=True)
