'use strict';
function groupPrivateChat(lines) {
  const groups=[];
  for (const line of lines.slice(-40)) {
    const last=groups.at(-1);
    if (line.kind==='chat' && last?.kind==='chat' && line.text===last.text) {
      last.count++;last.time=line.time;
    } else groups.push({...line,count:1});
  }
  return groups;
}
function createRenderedChat({ request }) {
  const node = id => document.getElementById(id);
  const panel = node('private-chat'), feed = node('private-chat-feed'), summary = node('private-chat-summary');
  const form = node('private-chat-form'), input = node('private-chat-input'), button = node('private-chat-send');
  const status = node('private-chat-status');
  let shown=false, connected=false, shownClient, session, pending=false, fetching=false, version=0, signature, uncertain;
  const clock = new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit'});
  function reset() {
    ++version; session=undefined; signature=undefined; uncertain=undefined; feed.replaceChildren();
    input.value=''; input.disabled=button.disabled=true; status.textContent='';
  }
  function locks() {
    input.disabled=!session || pending;
    button.disabled=input.disabled || !input.value.trim() || uncertain===input.value.trim();
  }
  function paint(lines) {
    const key=JSON.stringify(lines);
    if(signature===key)return;
    const stick=feed.scrollHeight-feed.clientHeight-feed.scrollTop<32;
    const scroll=feed.scrollTop;
    signature=key;
    feed.replaceChildren(...groupPrivateChat(lines).map(entry=>{
      const row=document.createElement('li');row.className=`private-chat-line ${entry.kind==='system'?'is-system':''}`;
      const time=document.createElement('time');time.dateTime=new Date(entry.time).toISOString();time.textContent=clock.format(entry.time);
      const text=document.createElement('span');text.textContent=entry.text;
      if(entry.count>1){
        const count=document.createElement('span');count.className='private-chat-count';
        count.textContent=`×${entry.count}`;count.setAttribute('aria-label',`${entry.count} consecutive copies`);
        text.append(' ',count);
      }
      row.append(time,text);return row;
    }));
    feed.scrollTop=stick?feed.scrollHeight:scroll;
  }
  async function poll() {
    if (!shown || !connected || document.hidden || pending || fetching) return;
    const clientId=shownClient; if(!clientId)return;
    const id=version;fetching=true;
    try {
      const view=await request('/api/rendered-chat?client='+encodeURIComponent(clientId));
      if(id!==version || document.hidden || pending)return;
      if(view.state==='ready' || view.state==='read-only'){
        session=view.state==='ready'?view.session:undefined;
        paint(view.lines);
        summary.textContent=view.state==='read-only'?'Minecraft is set to show system messages only.':view.lines.length?'Private feed · last 40 messages':'Waiting for messages. Your in-game chat settings still apply.';
      }else{
        session=undefined;paint([]);
        summary.textContent=view.state==='hidden'?'Chat is hidden in Minecraft. No settings changed.':view.state==='offline'?'Join a world to see chat.':'Chat is unavailable on this session.';
      }
    }catch{
      if(id!==version)return;
      session=undefined;paint([]);summary.textContent='Chat unavailable. Waiting for the next refresh.';
    }finally { fetching=false;locks(); }
  }
  input.addEventListener('input',locks);
  form.addEventListener('submit',async event=>{
    event.preventDefault();const text=input.value.trim();
    if (!session || !text || pending || text===uncertain) return;
    if (text.startsWith('/')) {status.textContent='This box sends chat messages only, not commands.';return;}
    const current=version;pending=true;locks();status.textContent='Submitting to Minecraft…';
    try {
      const result=await request('/api/rendered-chat',{text,session,id:crypto.randomUUID(),client:shownClient});
      if(current!==version)return;
      if (result.result==='submitted') {input.value='';uncertain=undefined;status.textContent='Submitted to Minecraft. Check the feed for the server response.';}
      else if (result.result==='rejected') status.textContent='Not sent. Check the session and message.';
      else throw new Error('uncertain');
    }catch {
      if(current!==version)return;
      uncertain=text;status.textContent='Delivery unknown. Check in game before sending again.';
    }finally {pending=false;locks();void poll();}
  });
  setInterval(poll,5000);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){++version;session=undefined;paint([]);locks();}
    else void poll();
  });
  return {update(active,inWorld,clientId){
    const changed=shown!==active||connected!==inWorld||shownClient!==clientId;
    if(changed){reset();shownClient=clientId;}
    shown=active;connected=inWorld;panel.hidden=!shown;
    if(changed){summary.textContent=connected?'Connecting to private chat…':'Join a world to see chat.';void poll();}
  }};
}
