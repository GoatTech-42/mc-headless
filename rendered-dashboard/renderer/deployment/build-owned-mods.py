#!/usr/bin/env python3
"""Build the dashboard-owned companions and emit the locally generated runtime lock."""
import argparse, hashlib, json, os, pathlib, shutil, subprocess, urllib.request
p=argparse.ArgumentParser();p.add_argument('output',type=pathlib.Path); a=p.parse_args(); out=a.output.resolve();out.mkdir(parents=True,exist_ok=False)
base=pathlib.Path(__file__).resolve().parents[2]; lock=json.loads((base/'renderer/mod-stack/rendered-mod-stack.lock.json').read_text()); deps=out/'deps';deps.mkdir(); jars=out/'owned-jars';jars.mkdir()

def sha(data): return hashlib.sha256(data).hexdigest()
def fetch(name,url,digest):
    with urllib.request.urlopen(url,timeout=20) as r: data=r.read(12000000)
    if sha(data)!=digest:raise ValueError('Dependency did not match its pin: '+name)
    path=deps/name; path.write_bytes(data); return path

hmc=next(x for x in lock['mods'] if x['id']=='headlessmc')
paths=[fetch('fabric-loader-0.20.1.jar','https://maven.fabricmc.net/net/fabricmc/fabric-loader/0.20.1/fabric-loader-0.20.1.jar','d0c5a082e07410aaff9de7ab196aa6b4236002870f9ba3ad5c1260fcce5110ad'),fetch('gson-2.13.2.jar','https://repo.maven.apache.org/maven2/com/google/code/gson/gson/2.13.2/gson-2.13.2.jar','dd0ce1b55a3ed2080cb70f9c655850cda86c206862310009dcb5e5c95265a5e0'),fetch(hmc['file'],hmc['url'],hmc['sha256'])]
java=pathlib.Path(os.environ['JAVA_HOME'])/'bin'; cp=os.pathsep.join(map(str,paths)); subprocess.run([java/'javac','-version'],check=True)
for key,folder in [('dashboard-radar','radar-mod'),('dashboard-balance','money-mod'),('dashboard-rendered-aim','renderer/rendered-aim')]:
    entry=next(x for x in lock['mods'] if x['id']==key); source=base/folder; classes=out/key;classes.mkdir()
    inputs=[f for f in sorted(source.glob('*.java')) if not f.name.endswith('Fixture.java')]
    subprocess.run([java/'javac','--release','21','-proc:none','-cp',cp,'-d',classes,*inputs],check=True)
    shutil.copyfile(source/'fabric.mod.json',classes/'fabric.mod.json')
    meta=source/'META-INF'/'hmc-specifics-commands'
    if meta.exists(): (classes/'META-INF').mkdir();shutil.copyfile(meta,classes/'META-INF'/'hmc-specifics-commands')
    target=jars/entry['file'];subprocess.run([java/'jar','--create','--date=2026-12-20T00:00:00Z','--file',target,'-C',classes,'.'],check=True)
    body=target.read_bytes();entry['sha256']=sha(body);entry['size']=len(body)
(out/'rendered-mod-stack.lock.json').write_text(json.dumps(lock,indent=2)+'\n')
