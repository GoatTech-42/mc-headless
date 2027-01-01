import { createServer, request } from 'node:http';
import { isAbsolute, normalize } from 'node:path';
import { parsePublicServerAddress } from './rendered-connection-choice.mjs';

export const RENDERED_ACTIONS = Object.freeze(['start', 'stop', 'start-afk', 'afk-start', 'afk-stop']);
const OPS = new Set(RENDERED_ACTIONS);
const FLOWS = new Set(['idle','waiting-for-world-and-target','already-starting','another-client-active','start-failed','session-unverified','session-changed','stopped-before-arming','already-active','attack-armed','arm-declined','saved-aim-or-world-unconfirmed','afk-start-failed','temporary-renderer-active','migration-unverified']);
const STATUSES = new Set(['Stopped', 'Starting', 'Running', 'Stopping', 'Error']);
const LIMIT = 1024;
const RESPONSE_LIMIT = 80 * 1024;

function reply(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

function tinyBody(request, limit) {
  return new Promise((resolve, reject) => {
    const pieces = []; let size = 0;
    request.on('data', chunk => {
      size += chunk.length;
      if (size <= limit) pieces.push(chunk);
    });
    request.on('end', () => size <= limit ? resolve(Buffer.concat(pieces).toString('utf8')) : reject(new Error('Invalid request size')));
    request.on('error', reject);
    request.on('aborted', () => reject(new Error('Aborted request')));
  });
}

export function renderStatus(raw) {
  if (!raw || !STATUSES.has(raw.status) || !Number.isSafeInteger(raw.sampledAt)) return null;
  const inWorld = raw.status === 'Running' && raw.inWorld === true;
  const active = inWorld && raw.afk?.active === true;
  return {
    engine: 'rendered', status: raw.status, sampledAt: raw.sampledAt, inWorld,
    cameraReady: inWorld && raw.cameraReady === true,
    afk: { active, ready: inWorld && raw.afk?.ready === true, ...(FLOWS.has(raw.afk?.flow) ? {flow:raw.afk.flow} : {}) },
  };
}

export function createRenderedControlServer(engine) {
  let busy = false;
  let chatBusy = false;
  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 2000, headersTimeout: 1500 }, async (incoming, response) => {
    // Listener must be a private AF_UNIX socket; TCP listeners are never accepted.
    if (incoming.socket.remoteAddress || !['/v1/session','/v1/telemetry','/v1/chat'].includes(incoming.url)) return reply(response,404,{error:'Unknown local route.'});
    if (incoming.url === '/v1/chat') {
      if(typeof engine.chat!=='function')return reply(response,404,{error:'Chat unavailable.'});
      if (!['GET','POST'].includes(incoming.method))return reply(response,405,{error:'Unsupported method.'});
      const sending=incoming.method==='POST';
      let data;
      if(sending){
        try{data=JSON.parse(await tinyBody(incoming,2048));}catch{return reply(response,400,{error:'Invalid chat request.'});}
        if(!chatInput(data))return reply(response,400,{error:'Enter a plain chat message.'});
      }
      if(chatBusy || (sending && busy))return reply(response,409,{error:'Chat control is busy.'});
      chatBusy=true;
      try{
        const request=sending?{...data,op:'send',deadline:Date.now()+1300}:{op:'read'};
        return reply(response,200,cleanChat(await engine.chat(request),sending));
      }catch{return reply(response,200,sending?{result:'unknown'}:{state:'unavailable'});}
      finally{chatBusy=false;}
    }
    if (incoming.url === '/v1/telemetry') {
      if(incoming.method!=='GET') return reply(response,405,{error:'Unsupported method.'});
      try {
        const frame=await engine.status();
        return reply(response,200,{radar:frame.radar??null,donutBalance:frame.donutBalance??null});
      } catch { return reply(response,503,{error:'Rendered telemetry unavailable.'}); }
    }
    if (incoming.method === 'GET') {
      try {
        const state = renderStatus(await engine.status());
        return state ? reply(response,200,state) : reply(response,503,{error:'Renderer status unavailable.'});
      } catch { return reply(response,503,{error:'Renderer status unavailable.'}); }
    }
    if (incoming.method !== 'POST') return reply(response,405,{error:'Unsupported method.'});
    let data;
    try { data = JSON.parse(await tinyBody(incoming,LIMIT)); } catch { return reply(response,400,{error:'Invalid rendered action.'}); }
    const custom = data?.server !== undefined, join = data?.onJoinAfk !== undefined;
    if (!data || Array.isArray(data) || Object.keys(data).length !== 1 + custom + join || !OPS.has(data.action) ||
        (custom && (data.action !== 'start' || parsePublicServerAddress(data.server)?.address !== data.server)) ||
        (join && (data.onJoinAfk !== true || !['start','start-afk'].includes(data.action)))) return reply(response,400,{error:'Invalid rendered action.'});
    if (busy) return reply(response,409,{error:'A rendered operation is already pending.'});
    busy = true;
    try {
      // No profile names, file paths, free-form commands, or environment variables are passed through.
      const { action, ...options } = data;
      const result = custom || join ? await engine.action(action, options) : await engine.action(action);
      if (result === false) return reply(response,409,{error:'Rendered action not permitted in this state.'});
      return reply(response,200,{accepted:true});
    } catch { return reply(response,503,{error:'Rendered action failed.'}); }
    finally { busy = false; }
  });
  return server;
}

export async function askRendered(socketPath, action, telemetry = false) {
  if (typeof socketPath !== 'string' || !isAbsolute(socketPath) || normalize(socketPath) !== socketPath ||
      socketPath.length >= 104 || (action !== undefined && !OPS.has(action))) throw new Error('Invalid rendered control configuration.');
  return new Promise((resolve,reject) => {
    const outbound = action === undefined ? undefined : JSON.stringify({action});
    const connection = request({ socketPath, path:telemetry?'/v1/telemetry':'/v1/session', method:outbound ? 'POST' : 'GET', timeout:outbound?9000:2500,
      ...(outbound ? {headers:{'content-type':'application/json','content-length':Buffer.byteLength(outbound)}} : {}) }, async response => {
      let result;
      try { result=JSON.parse(await tinyBody(response,RESPONSE_LIMIT)); } catch { reject(new Error('Renderer response was invalid.')); return; }
      if (response.statusCode !== 200) return reject(new Error(result?.error || 'Renderer request failed.'));
      if (outbound) return result?.accepted === true ? resolve({accepted:true}) : reject(new Error('Renderer did not accept this action.'));
      if (telemetry) return resolve({radar:result?.radar??null,donutBalance:result?.donutBalance??null});
      const status=renderStatus(result);
      return status ? resolve(status) : reject(new Error('Renderer status was invalid.'));
    });
    connection.once('timeout',()=>connection.destroy(new Error('Renderer request timed out.')));
    connection.once('error',reject);
    connection.end(outbound);
  });
}

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
export const chatInput = data => data && Object.keys(data).length===3 && uuid(data.session) && uuid(data.id) &&
  typeof data.text==='string' && data.text.length>0 && data.text.length<=256 && data.text.trim()===data.text &&
  data.text!=='/' && !/[\p{Cc}\p{Cf}\p{Cs}§]/u.test(data.text);
function cleanChat(value, sending) {
  if (sending) return {result:['submitted','rejected','unknown'].includes(value?.result)?value.result:'rejected'};
  const state=['ready','read-only','offline','hidden','unavailable'].includes(value?.state)?value.state:'unavailable';
  if (!['ready','read-only'].includes(state)) return {state};
  if (!uuid(value.session) || !Array.isArray(value.lines)) return {state:'unavailable'};
  return {state,session:value.session,lines:value.lines.slice(-40).flatMap(line=>
    Number.isSafeInteger(line?.id) && Number.isSafeInteger(line.time) && ['chat','system'].includes(line.kind) &&
    typeof line.text==='string' && line.text.length<=800 ? [{id:line.id,time:line.time,kind:line.kind,text:line.text}] : [])};
}
export function askRenderedChat(socketPath, data) {
  if (typeof socketPath!=='string' || !isAbsolute(socketPath) || normalize(socketPath)!==socketPath || socketPath.length>=104 ||
      (data!==undefined && !chatInput(data))) throw new Error('Invalid chat request.');
  return new Promise((resolve,reject)=>{
    const body=data===undefined?undefined:JSON.stringify(data);
    const stream=request({socketPath,path:'/v1/chat',method:body?'POST':'GET',timeout:2200,
      ...(body?{headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)}}:{})},async result=>{
      try{
        if(result.statusCode!==200)throw new Error('Chat unavailable.');
        resolve(cleanChat(JSON.parse(await tinyBody(result,RESPONSE_LIMIT)),Boolean(body)));
      }catch(error){reject(error);}
    });
    stream.once('timeout',()=>stream.destroy(new Error('Chat status uncertain.')));
    stream.once('error',reject);
    stream.end(body);
  });
}
