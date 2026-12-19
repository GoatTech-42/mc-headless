#!/usr/bin/env python3
import sys,json
from pathlib import Path
MODE_FIELDS='version maxFps renderDistance simulationDistance enableVsync guiScale fullscreen graphicsPreset entityShadows fov mipmapLevels biomeBlendRadius particles renderClouds cloudRange mouseSensitivity mouseWheelSensitivity rawMouseInput entityDistanceScaling pauseOnLostFocus ambientOcclusion'.split()
PERFORMANCE_SLOTS={'sodium','lithium','entityculling','immediatelyfast','ferritecore','krypton'}
def options(path):
 return dict(x.rstrip('\n').split(':',1) for x in path.open() if ':' in x)
def checks(path):
 return {name.strip().rsplit('/',1)[-1]:sha for line in path.open() if line.strip() for sha,name in [line.split(maxsplit=1)]}
def run(path):
 o=options(path/'game-options-before.txt'); out={k:o.get(k) for k in MODE_FIELDS}
 return dict(stage=path.name,options=out,inputs=checks(path/'inputs.sha256'),jars=checks(path/'mods.sha256'),inventory=(path/'loaded-mods-and-join.txt').read_text().strip().splitlines())
base=run(Path(sys.argv[1]));other=run(Path(sys.argv[2]));gold=json.loads(Path(sys.argv[3]).read_text());pins={x['file']:x['sha256'] for x in gold if x['slot'] in PERFORMANCE_SLOTS};mismatch=[]
for key in ('options','inputs'):
 for label in sorted(set(base[key])|set(other[key])):
  if base[key].get(label)!=other[key].get(label):mismatch.append(dict(area=key,key=label,baseline=base[key].get(label),candidate=other[key].get(label)))
for label,sha in base['jars'].items():
 if other['jars'].get(label)!=sha:mismatch.append(dict(area='shared mod',key=label,baseline=sha,candidate=other['jars'].get(label)))
extras={k:v for k,v in other['jars'].items() if k not in base['jars']};expect=pins if other['stage'].startswith('candidate') else {}
if extras!=expect:mismatch.append(dict(area='pinned mod differences',expected=expect,actual=extras))
print(json.dumps(dict(options=base['options'],baseline_stage=base['stage'],comparison_stage=other['stage'],mismatches=mismatch,baseline_loaded=base['inventory'],comparison_loaded=other['inventory'],exact_match=not mismatch),indent=2))
