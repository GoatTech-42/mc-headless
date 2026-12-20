import { randomUUID } from 'node:crypto';
import { mkdir, lstat, realpath, readFile, writeFile, rmdir, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize } from 'node:path';

// Both dashboard engines use the same parent directory, already private and
// authorized by the deployment. A stale lock fails closed; the operator must
// verify no process/account session before removing it, never use age alone.
export async function tryAcquireGameSession(path, owner) {
  if (!['rendered','legacy'].includes(owner) || typeof path!=='string' || !isAbsolute(path) || normalize(path)!==path) throw new Error('Invalid session lock.');
  const parent=dirname(path), info=await lstat(parent);
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) || (await realpath(parent))!==parent) throw new Error('Session lock parent is not private.');
  try { await mkdir(path,{mode:0o700}); }
  catch(e) {if(e.code==='EEXIST')return null;throw e;}
  const marker=join(path,'owner.json'), token=randomUUID();
  try { await writeFile(marker,JSON.stringify({owner,token}),{mode:0o600,flag:'wx'}); }
  catch(e) { await rmdir(path).catch(()=>{}); throw e; }
  let released=false;
  return { owner, async release() {
    if(released)return;
    const current=JSON.parse(await readFile(marker,'utf8'));
    if(current.owner!==owner || current.token!==token) throw new Error('Do not release another client’s lock.');
    await unlink(marker); await rmdir(path); released=true;
  }};
}
