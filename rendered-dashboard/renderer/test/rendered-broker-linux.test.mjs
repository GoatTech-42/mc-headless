import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, mkdtemp, cp, access, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { askRendered } from '../rendered-control-protocol.mjs';
import { tryAcquireGameSession } from '../rendered-session-lock.mjs';

const poll=async (action, count=35)=>{
  for(let i=0;i<count;i++) {
    try { const result=await action(); if(result)return result; } catch {}
    await wait(210);
  }
  assert.fail('Fixture did not reach expected state.');
};

test('private broker, real Xvfb, start-AFK engine, camera and shared lease work together on synthetic telemetry', {timeout:26000}, async()=>{
 const d=await mkdtemp('/tmp/mch-bridge-smoke-');let broker;
 const serviceRoot=resolve(import.meta.dirname,'..');
 try {
  const modDir=join(d,'home','mc','fabric-1.21.11-0.20.1','mods');
  const profiles=join(d,'profiles'),runDir=join(d,'run'),images=join(d,'images');
  for(const name of [dirname(modDir),profiles,runDir,images])await mkdir(name,{recursive:true,mode:0o700});
  await cp(join(serviceRoot,'mod-stack','jars'),modDir,{recursive:true});
  await writeFile(join(profiles,'offline.json'),JSON.stringify({javaVersion:21,path:{source:'minecraft',path:'fabric-1.21.11-0.20.1'},target:{data:{current:{platform:'fabric',version:'1.21.11',build:'0.20.1'}}}}),{mode:0o600});
  const log=join(d,'fixture-log','latest.log');await mkdir(dirname(log),{mode:0o700});
  const launcher=join(d,'fixture-launcher');
  await writeFile(launcher,`#!/usr/bin/python3
import datetime,json,os,signal,subprocess,time
from pathlib import Path
child=subprocess.Popen(['/usr/bin/xmessage','-title','Minecraft offline fixture','-center','No network / synthetic AFK heartbeat'])
def halt(*args):
 child.terminate()
 raise SystemExit(0)
signal.signal(signal.SIGTERM,halt)
slots=[None]*46
slots[36]={'id':'minecraft:netherite_axe'}
with Path(${JSON.stringify(log)}).open('a',encoding='utf8') as f:
 while True:
  now=datetime.datetime.now().strftime('%H:%M:%S')
  records=[('RADAR',dict(connected=True,origin=dict(x=0,y=64,z=0),entries=[],inventory=dict(selected=0,slots=slots,open=False),aim=dict(target='block',breaking=False),hold=dict(attack=False,use=False))),('RENDERED_TARGET',dict(ready=True,block='minecraft:chest',pitch=-88.0)),('DONUT_BALANCE',dict(connected=True,amount='$12.3M'))]
  for name,value in records:
   line=f'[{now}] [Render thread/INFO]: [STDOUT]: HMC_{name}_V1 '+json.dumps(value)
   print(line,flush=True)
   f.write(line+'\\n');f.flush()
  time.sleep(.45)
`,{mode:0o700});
  const config={stateDir:d,runtimeDir:runDir,sessionLock:join(d,'session.lock'),socket:join(runDir,'control.sock'),launcher,java:'/usr/bin/true',profileDir:profiles,profile:'offline',server:'fixture.invalid:25565',display:283,modDir,modLock:join(serviceRoot,'mod-stack','rendered-mod-stack.lock.json'),gameLog:log,logConfig:join(serviceRoot,'deployment','rendered-log4j2.xml'),cameraWorker:join(serviceRoot,'rendered-camera-capture.py'),cameraDir:images};
  const settings=join(d,'settings.json');await writeFile(settings,JSON.stringify(config),{mode:0o600});
  broker=spawn(process.execPath,[join(serviceRoot,'start-managed-renderer.mjs'),settings],{stdio:'ignore'});
  await poll(async()=>((await askRendered(config.socket)).status==='Stopped'));
  const legacy=await tryAcquireGameSession(config.sessionLock,'legacy');assert.ok(legacy);
  await assert.rejects(askRendered(config.socket,'start'));
  await legacy.release();
  assert.deepEqual(await askRendered(config.socket,'start-afk'),{accepted:true});
  const status=await poll(async()=>{const current=await askRendered(config.socket);return current.afk.active && current;});
  assert.equal(status.inWorld,true);assert.equal(await tryAcquireGameSession(config.sessionLock,'legacy'),null);
  const data=await askRendered(config.socket,undefined,true);assert.equal(data.donutBalance.history[0].amount,'$12.3M');
  const frame=await poll(async()=>{const x=JSON.parse(await readFile(join(images,'latest.json'),'utf8'));return x.inWorld===true && x;});
  assert.equal(Buffer.from(frame.jpeg,'base64').subarray(0,2).toString('hex'),'ffd8');
  assert.deepEqual(await askRendered(config.socket,'stop'),{accepted:true});
  assert.equal((await askRendered(config.socket)).status,'Stopped');
  await assert.rejects(access(config.sessionLock));
 } finally {
   if(broker?.exitCode===null) {broker.kill('SIGTERM');await Promise.race([once(broker,'exit'),wait(5000)]);}
   await rm(d,{recursive:true,force:true});
 }
});
