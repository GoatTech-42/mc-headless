import assert from 'node:assert/strict';
import { mkdtemp, readdir, mkdir, writeFile, rm, access } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createRenderedLinuxDriver } from '../rendered-linux-driver.mjs';

test('offline Linux driver creates a real private display, supervises a synthetic window and releases its session lock',async()=>{
 const d=await mkdtemp(join(tmpdir(),'rendered-driver-fixture-')); let game;
 try {
  const runtimeDir=join(d,'run'),profileDir=join(d,'profiles'),cameraDir=join(d,'camera');
  for(const path of [runtimeDir,profileDir,cameraDir])await mkdir(path,{mode:0o700});
  await writeFile(join(profileDir,'fixture.json'),JSON.stringify({javaVersion:21,path:{source:'minecraft',path:'fabric-1.21.11-0.20.1'},target:{data:{current:{platform:'fabric',version:'1.21.11',build:'0.20.1'}}}}));const launcher=join(d,'fake-launcher.sh');
  await writeFile(launcher,'#!/bin/bash\n/bin/echo fixture-stdout\nexec /usr/bin/xmessage -title "Minecraft fixture" -center "Private offline fixture"\n',{mode:0o700});
  await writeFile(join(d,'fake-log.xml'),'<Configuration/>');
  const driver=createRenderedLinuxDriver({ stateDir:d,runtimeDir,sessionLock:join(d,'session.lock'),launcher,java:'/usr/bin/true',profileDir,
    gameLog:join(d,'latest.log'),logConfig:join(d,'fake-log.xml'),cameraWorker:'/dev/null',cameraDir, profile:'fixture',server:'fixture.invalid:25565',display:282 },{legacyRunning:async()=>false});
  const captured=[]; game=await driver.start({onLine:l=>captured.push(l)});
  for(let i=0;i<12&&!captured.length;i++)await wait(80);
  assert.deepEqual(captured,['fixture-stdout']);
  for(let i=0;i<12;i++) {try{if(await game.armAttack())break;} catch{} await wait(80);}
  assert.equal(await game.releaseAttack(),true);
  assert.equal((await readdir(runtimeDir)).length,1);
  await game.stop(); await game.exit;
  assert.equal((await readdir(runtimeDir)).length,0);
  await assert.rejects(access(join(d,'session.lock')));
 } finally { await game?.stop(); await rm(d,{recursive:true,force:true}); }
});
