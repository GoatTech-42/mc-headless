import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, normalize, join } from 'node:path';
const prefix=/^\[(\d\d):(\d\d):(\d\d)\] \[Render thread\/INFO\]: \[STDOUT\]: HMC_RADAR_V1 (.+)$/;
function item(stack,now,allowExpiry=false){
  if(!stack || typeof stack.id!=='string'||stack.id.length>100||!/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(stack.id)||!Number.isSafeInteger(stack.count)||stack.count<1||stack.count>1_000_000)return null;
  const name=typeof stack.name==='string'?stack.name.replace(/[\p{C}]/gu,'').slice(0,100).trim():'';
  const display={id:stack.id,count:stack.count,name:name||stack.id.split(':')[1]};
  if(Array.isArray(stack.tooltip)) {
    const tooltip=stack.tooltip.slice(0,8).filter(v=>typeof v==='string').map(v=>v.replace(/[\p{C}]/gu,'').trim().slice(0,100)).filter(Boolean);
    if(tooltip.length)display.tooltip=tooltip;
  }
  if(Number.isSafeInteger(stack.maxDurability)&&stack.maxDurability>0&&stack.maxDurability<=1_000_000&&Number.isSafeInteger(stack.durability)&&stack.durability>=0&&stack.durability<=stack.maxDurability) {
    display.durability=stack.durability;display.maxDurability=stack.maxDurability;
  }
  if(allowExpiry&&display.id==='minecraft:netherite_axe'&&Number.isSafeInteger(stack.expiresAt)&&stack.expiresAt>=now-86_400_000&&stack.expiresAt<=now+90*86_400_000)display.expiresAt=stack.expiresAt;
  return display;
}
export function parseRenderedInventory(text,now=Date.now()){
  const local=new Date(now), clock=local.getHours()*3600+local.getMinutes()*60+local.getSeconds();
  for(const line of text.split('\n').reverse()){
    const m=prefix.exec(line);if(!m)continue;
    const h=Number(m[1]), n=Number(m[2]), s=Number(m[3]);
    if(h>23||n>59||s>59||(clock-h*3600-n*60-s+86400)%86400>6)return null;
    let record;try{record=JSON.parse(m[4]);}catch{return null;}
    const i=record?.inventory;
    if(record.connected!==true||!i||!Array.isArray(i.slots)||i.slots.length!==46||!Number.isInteger(i.selected)||i.selected<0||i.selected>8)return null;
    return {editable:false,open:i.open===true,revision:0,selected:i.selected,slots:i.slots.map((v,index)=>item(v,now,index===36+i.selected)),cursor:item(i.cursor,now)};
  }
  return null;
}
export async function readRenderedInventory(directory,now=Date.now()){
  if(typeof directory!=='string'||!isAbsolute(directory)||normalize(directory)!==directory)return null;
  let file;
  try{
    const dir=await lstat(directory);if(!dir.isDirectory()||(dir.mode&0o077)||dir.uid!==process.getuid()||await realpath(directory)!==directory)return null;
    file=await open(join(directory,'latest.log'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const st=await file.stat();if(!st.isFile()||st.uid!==dir.uid||now-st.mtimeMs>6500||st.size<=0)return null;
    const bytes=Buffer.alloc(Math.min(st.size,96*1024));const r=await file.read(bytes,0,bytes.length,st.size-bytes.length);
    return parseRenderedInventory(bytes.subarray(0,r.bytesRead).toString('utf8'),now);
  }catch{return null;}
  finally{await file?.close().catch(()=>{});}
}
