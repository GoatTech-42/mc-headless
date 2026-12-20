import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
const filename=/^[A-Za-z0-9][A-Za-z0-9_.+, -]{1,180}\.jar$/;
async function digest(path) {
  const h=createHash('sha256');
  for await(const chunk of createReadStream(path))h.update(chunk);
  return h.digest('hex');
}
export async function verifyRenderedModPack(manifestPath,modDir) {
  const stat=await lstat(manifestPath);
  if(!stat.isFile() || stat.size>65536 || await realpath(manifestPath)!==manifestPath) throw new Error('Rendered mod lock must be a small regular file.');
  const lock=JSON.parse(await readFile(manifestPath,'utf8'));
  if(lock.minecraft!=='1.21.11'||lock.java!==21||lock.fabricLoader!=='0.20.1'||!Array.isArray(lock.mods))throw new Error('Rendered mod lock does not match the pinned profile.');
  if(await realpath(modDir)!==modDir)throw new Error('Rendered mod directory may not be a symlink.');
  const required=lock.mods.filter(v=>v.placement==='jars');
  const needed=new Set(['exploitpreventer','ferritecore','krypton','lithium','sodium','sodium-extra','reeses-sodium-options','entityculling','immediatelyfast','fabric-api','headlessmc','dashboard-radar','dashboard-balance','dashboard-rendered-aim']);
  if(required.length<needed.size||required.length>40||required.some(v=>!filename.test(v.file)||!(/^[a-f0-9]{64}$/).test(v.sha256)||!Number.isSafeInteger(v.size)||v.size<1||v.size>30_000_000)||new Set(required.map(v=>v.file)).size!==required.length) throw new Error('Rendered mod lock is malformed.');
  for(const v of required)needed.delete(v.id);
  if(needed.size)throw new Error('Rendered mod lock is incomplete.');
  const installed=await readdir(modDir,{withFileTypes:true});
  if(installed.length!==required.length||installed.some(v=>!v.isFile()||!required.some(r=>r.file===v.name)))throw new Error('Private rendered mod directory differs from lock.');
  for(const v of required) {
    const path=join(modDir,v.file);
    if((await lstat(path)).size!==v.size || await digest(path)!==v.sha256)throw new Error('Installed rendered mod does not match approved bytes.');
  }
  return true;
}
