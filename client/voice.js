'use strict';
const el = id => document.getElementById(id);
const apiRoot = new URL('../', location.href);
const param = new URLSearchParams(location.search);
const embedded = window.parent !== window;
const target = embedded ? parent : opener;
const id = param.get('item');
const stored = k => localStorage.getItem('apf:' + k) || '';
const fmt = ms => [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60].map(n => String(n).padStart(2, '0')).join(':');
const show = text => { el('message').textContent = text; };
let ctx, stream, mic, samples, used = 0, recording = false, paused = false, unsent = false, timer;
let events = [], raw, uid, lastKey = '', overlay, bound = new Map(), lastOwner, poll;
const levels = Array(72).fill(.04);
const duration = () => Math.floor(used / 16);

async function request(path, payload, binary = false) {
  const r = await fetch(new URL(path, apiRoot), {
    method:payload ? 'POST':'GET', cache:'no-store', redirect:'error',
    headers:{'X-FB-Code':stored('code'), 'X-FB-Name':encodeURIComponent(stored('name')),
      'X-FB-Cid':stored('cid'), 'Content-Type':'application/json'},
    body:payload ? JSON.stringify(payload) : undefined
  });
  if (!r.ok) throw Error((await r.json().catch(()=>({}))).error || '服务连接失败，请稍后重试。');
  return binary ? r.blob() : r.json();
}

function wave(v) {
  if (v != null) { levels.shift(); levels.push(Math.max(.04,Math.min(1,v))); }
  const c = el('wave').getContext('2d');
  c.clearRect(0,0,800,98);
  levels.forEach((h,i) => {
    const audio=el('sound');
    const accent=audio.src ? i < levels.length*(audio.currentTime/audio.duration||0) : i>=50;
    c.fillStyle = accent ? '#ffb533' : '#91a6bd';
    c.fillRect(i*11,49-h*45,6,90*h);
  });
}

function render() {
  el('timeline').hidden = !events.length;
  el('count').textContent = events.length + ' 条记录';
  el('trail').replaceChildren(...events.map((e,i)=>{
    const li = document.createElement('li');
    li.dataset.type = e.type || 'speech';
    const btn = document.createElement('button');
    btn.className = 'jump';
    btn.textContent = fmt(e.ms);
    btn.disabled = recording;
    btn.onclick = ()=>{el('sound').currentTime=e.ms/1000; el('sound').play().catch(()=>{});};
    const text = document.createElement('div');
    text.textContent = e.text || (e.type==='click' ? '点击 · ' + e.label : e.type==='mark' ? '重点 · '+ e.title : e.title || e.page);
    const detail = document.createElement('small');
    detail.textContent = e.text ? 'AI 转写' : (e.type==='click' ? e.title+' · 距左 '+e.x+'% / 距顶 '+e.y+'% · ' : '') + e.page + ' · 已滚动 ' + e.scroll;
    if(e.type==='click'){
      const point=document.createElement('span');
      point.className='map';point.setAttribute('aria-hidden','true');
      point.style.setProperty('--x',e.x+'%');point.style.setProperty('--y',e.y+'%');
      text.prepend(point);
    }
    text.append(detail);
    li.append(btn,text);
    if (!recording && !id) {
      const remove = document.createElement('button');
      remove.className='remove';remove.textContent='移除';
      remove.disabled = events.length===1;
      remove.onclick=()=>{events.splice(i,1);render();};
      li.append(remove);
    }
    return li;
  }));
}
el('sound').ontimeupdate = () => {
  wave();
  let index = -1;
  for (const [i,e] of events.entries()) if (e.ms<=el('sound').currentTime*1000) index=i;
  Array.from(el('trail').children).forEach((node,i)=>node.classList.toggle('active',i===index));
};

function pageInfo(w) {
  const u = new URL(w.location.href);
  if (u.origin !== location.origin || !w.document.body) throw Error('无法继续跟随原页面。');
  let path = u.pathname.slice(1);
  if (!path || path.endsWith('/')) path+='index.html';
  const params=new URLSearchParams();
  for (const key of ['tab','section','step','view']) {
    const x=u.searchParams.get(key);
    if (x && /^[a-z0-9_-]{1,24}$/i.test(x)) params.set(key,x);
  }
  const max=w.document.documentElement.scrollHeight-w.innerHeight;
  return {page:(path+(params.size?'?'+params:'' )).slice(0,300),
    title:(w.document.title||path).slice(0,100),scroll:Math.round(Math.min(1,Math.max(0,max>0?w.scrollY/max:0))*100)+'%'};
}
function add(ev) {
  if (!recording || paused) return;
  if (events.length>=300) { stop('已记录 300 个位置，录音已结束。'); return; }
  events.push({ms:duration(),...ev});
  render();
}
function onClick(event) {
  if (!recording || paused || !event.isTrusted) return;
  const node=event.target;
  if (!node?.closest || node.closest('#apf-host,[data-apf-recorder],input,textarea,select,option,form,label,[contenteditable],[role="textbox"],[data-private],[data-apf-private]')) return;
  const w=node.ownerDocument.defaultView;
  const hit=node.closest('button,a,[role="button"],[role="link"],h1,h2,h3,img');
  if(hit?.querySelector('input,select,textarea,[contenteditable],[data-private],[data-apf-private]'))return;
  const text=hit && (hit.getAttribute('aria-label')||hit.getAttribute('alt')||hit.innerText);
  const rect=node.getBoundingClientRect();
  const pct=(n,size)=>Math.max(0,Math.min(100,Math.round(n*100/Math.max(size,1))));
  add({...pageInfo(w),type:'click',label:(text||node.tagName.toLowerCase()).trim().replace(/\s+/g,' ').slice(0,80),
    x:pct(event.detail?event.clientX:rect.left+rect.width/2,w.innerWidth),
    y:pct(event.detail?event.clientY:rect.top+rect.height/2,w.innerHeight)});
}
function watch(doc) {
  if(bound.has(doc))return;
  doc.addEventListener('click',onClick,true);
  bound.set(doc,()=>doc.removeEventListener('click',onClick,true));
}
function badge(doc) {
  const parentNode=doc.querySelector('dialog:modal') || doc.body;
  if(overlay?.isConnected && overlay.parentNode===parentNode)return;
  overlay?.remove();
  overlay=doc.createElement('div');
  overlay.dataset.apfRecorder='';
  overlay.style.cssText='position:fixed;bottom:72px;left:12px;z-index:2147483646';
  const sh=overlay.attachShadow({mode:'open'});
  sh.innerHTML='<style>div{display:flex;align-items:center;gap:6px;background:#1f2632;color:white;font:600 13px system-ui;padding:6px 9px;border-radius:26px;box-shadow:0 4px 14px #0003}button{font:inherit;cursor:pointer;border:0;border-radius:18px;background:#394252;color:white;padding:9px}button:last-child{background:#ae3438}span{padding:0 4px;color:#ffc456;font-variant-numeric:tabular-nums}</style><div><span></span><button>暂停</button><button>标记</button><button>结束</button></div>';
  const buttons=sh.querySelectorAll('button');
  buttons[0].onclick=toggle;
  buttons[1].onclick=mark;
  buttons[2].onclick=()=>{ stop(); window.focus(); };
  parentNode.append(overlay);
}
function follow() {
  try {
    if(!target || target.closed || target.location.origin!==location.origin || stored('code')!==lastOwner) throw Error();
    const doc=target.document;
    if(!doc.body) return;
    const view=pageInfo(target);
    if(!doc.hasFocus() && !paused && !embedded && doc.hidden && document.hidden){
      paused=true;el('pause').textContent='继续';el('mark').disabled=true;
      el('status').textContent='已暂停';show('页面已切至后台，回到原标签页点继续。');
    }
    const active=new Set([doc]);
    for(const f of doc.querySelectorAll('iframe')) {
      try { if(f.contentWindow!==window && f.contentDocument?.body && !f.closest('[data-private],[data-apf-private]')) active.add(f.contentDocument); }catch{}
    }
    for(const [d,off] of bound) if(!active.has(d)){off();bound.delete(d);}
    for(const d of active)watch(d);
    if(!paused && view.page!==lastKey) {
      lastKey=view.page; el('page').textContent=view.title;
      add({...view,type:'page'});
    }
    if(!recording)return;
    badge(doc);
    overlay.shadowRoot.querySelector('span').textContent=(paused?'暂停 ':'● 录音 ')+fmt(duration());
    overlay.shadowRoot.querySelector('button').textContent=paused?'继续':'暂停';
  }catch{stop('原页面已关闭、离开本站或批注身份已切换，录音已停止。');}
}
function mark() {
  if(!recording || paused)return;
  try { add({...pageInfo(target),type:'mark'});overlay.shadowRoot.querySelectorAll('button')[1].textContent='已标记';
    setTimeout(()=>{if(overlay)overlay.shadowRoot.querySelectorAll('button')[1].textContent='标记';},900);
  }catch{stop();}
}
function toggle(){
  paused=!paused;show('');
  el('mark').disabled=paused;
  el('pause').textContent=paused?'继续':'暂停';
  el('status').textContent=paused?'已暂停':'正在录音';
  follow();
}
function clean(){
  clearInterval(timer);
  stream?.getTracks().forEach(t=>t.stop());
  if(ctx && ctx.state!=='closed')ctx.close().catch(()=>{});
  for(const off of bound.values())off();
  bound.clear(); overlay?.remove();overlay=null;
}

function wav(){
  const data=new ArrayBuffer(44+used*2);
  const d=new DataView(data);
  const str=(pos,s)=>[...s].forEach((x,i)=>d.setUint8(pos+i,x.charCodeAt(0)));
  str(0,'RIFF');d.setUint32(4,36+used*2,true);str(8,'WAVEfmt ');d.setUint32(16,16,true);
  d.setUint16(20,1,true);d.setUint16(22,1,true);d.setUint32(24,16000,true);
  d.setUint32(28,32000,true);d.setUint16(32,2,true);d.setUint16(34,16,true);
  str(36,'data');d.setUint32(40,used*2,true);
  new Int16Array(data,44).set(samples.subarray(0,used));
  return new Blob([data],{type:'audio/wav'});
}
async function fillWave(blob){
  const samples=new Int16Array(await blob.arrayBuffer(),44);
  const step=Math.ceil(samples.length/levels.length);
  for(let i=0;i<levels.length;i++){
    let total=0;
    for(let j=i*step;j<Math.min((i+1)*step,samples.length);j++)total+=samples[j]**2;
    levels[i]=Math.min(1,.05+Math.sqrt(total/step)/6200);
  }
  wave();
}
function player(blob){
  fillWave(blob);

  const url=URL.createObjectURL(blob);
  el('download').href=url;el('sound').src=url;el('listen').hidden=false;
}
function expand(){
  if(embedded && frameElement){frameElement.hidden=false; frameElement.style.height='min(92dvh,680px)';}
}
function stop(msg=''){
  if(!recording)return;
  recording=false;clean();expand();
  el('controls').hidden=true;
  if(used<8000 || !events.length){
    el('intro').hidden=false;el('status').textContent='准备录音';el('start').disabled=false;
    show(msg||'录音太短，请重新录制。');return;
  }
  raw=wav();samples=null;unsent=true;player(raw);
  el('status').textContent='回听并确认';
  el('caption').textContent='点时间可跳转回听';
  el('review').hidden=false;
  show(msg);render();
}

async function start(){
  show('');el('start').disabled=true;
  try{
    pageInfo(target);
    lastOwner=stored('code');
    if(!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) throw Error('请用支持录音的浏览器，通过 HTTPS 或本机地址打开。');
    events=[];lastKey='';paused=false;used=0;
    uid=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
    ctx=new AudioContext({sampleRate:16000});
    await ctx.resume();
    if(ctx.sampleRate!==16000)throw Error('当前设备暂不支持此采样率。');
    await ctx.audioWorklet.addModule('voice-worklet.js');
    stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1},video:false});
    mic=new AudioWorkletNode(ctx,'feedback-mic');
    samples=new Int16Array(16000*300);
    mic.port.onmessage=({data})=>{
      if(!recording || paused)return;
      let peak=0;
      for (const x of data) {
        peak=Math.max(peak,Math.abs(x));
        samples[used++]=Math.max(-32768,Math.min(32767,Math.round(x*32767)));
        if(used>=samples.length){stop('已达到 5 分钟上限。');return;}
      }
      wave(Math.sqrt(peak)*.84);
      el('timer').textContent=fmt(duration());
    };
    ctx.createMediaStreamSource(stream).connect(mic).connect(ctx.destination);
    stream.getAudioTracks()[0].onended=()=>stop('麦克风连接已中断。');
    recording=true;
    el('intro').hidden=true;el('controls').hidden=false;
    el('status').textContent='正在录音';
    if(embedded)frameElement.hidden=true;
    timer=setInterval(follow,250);follow();
    target.focus();
  }catch(e){
    recording=false;clean();expand();el('start').disabled=false;
    show(e.name==='NotAllowedError'?'麦克风未获允许。请在浏览器中授权后重试。':e.message);
  }
}
function encode(blob){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result.split(',')[1]);
    reader.onerror=reject;reader.readAsDataURL(blob);
  });
}
async function upload(){
  if(!unsent || !raw || el('upload').disabled)return;
  if(stored('code')!==lastOwner){show('批注身份已经变化，请先下载原音。');return;}
  const button=el('upload');
  button.disabled=true;el('discard').disabled=true;el('note').disabled=true;el('trail').inert=true;
  button.textContent='提交中…';show('');
  try {
    const first=events[0];
    const body='录音走查 · '+fmt(duration())+' · '+events.length+' 条记录\n'+el('note').value.trim();
    const {item}=await request('items',{page:first.page,title:first.title,body,kind:'suggest',device:embedded?'手机':'桌面',
      voice:{uid,events,audio:await encode(raw)}});
    unsent=false;
    el('timeline').hidden=el('review').hidden=el('listen').hidden=true;
    el('result').textContent='已提交 #'+item.id+'，等待 AI 分诊';
    el('status').textContent='提交成功';
    el('open').href='voice.html?item='+item.id;el('success').hidden=false;
    if(embedded)for(const a of el('success').querySelectorAll('a'))a.target='_blank';
  } catch(e){
    show('未确认提交成功。录音还在，请保留本窗口。'+e.message);
    button.disabled=false;el('discard').disabled=false;el('note').disabled=false;el('trail').inert=false;
    button.textContent='重试提交';
  }
}
async function playback(){
  if(!/^\d+$/.test(id))return;
  const path='items/'+id+'/voice';
  try{
    const v=await request(path);
    if(!el('sound').src)player(await request(path+'.wav',null,true));
    el('status').textContent='工单 #'+id+' · 录音批注';
    el('timer').textContent=fmt(v.ms);el('page').textContent=v.events[0].title;
    el('caption').textContent=v.speech.length?'点击时间回听核对 AI 转写':'等待转写 · 可先听原音';
    events=[...v.events,...v.speech].sort((a,b)=>a.ms-b.ms);
    render();
    if(!v.speech.length)poll=setTimeout(playback,10000);
  }catch(e){show(e.message+' 请先在任务中心确认团队身份。');}
}
function exit(){
  if((unsent||recording) && !confirm('关闭会丢弃未提交的声音和记录，确定放弃吗？'))return;
  unsent=false;recording=false;clean();
  if(embedded)frameElement?.remove();
  else {window.close();if(!window.closed)location.href='feedback.html';}
}
el('close').onclick=el('discard').onclick=exit;
el('upload').onclick=upload;el('start').onclick=start;
el('pause').onclick=toggle;el('mark').onclick=mark;el('stop').onclick=()=>stop();
window.addEventListener('beforeunload',e=>{if(recording||unsent){e.preventDefault();e.returnValue='';}});
window.addEventListener('pagehide',()=>{clearTimeout(poll);recording=false;clean();});
wave();
if(id)playback();
else if(target){
  el('intro').hidden=false;
  if(embedded)el('guide').textContent='当前为单页录音。请在跳转或刷新前先结束并提交，跨页面走查请使用桌面端独立窗口。';
}else show('请从要查看的页面左下角批注条点「录音」。');
