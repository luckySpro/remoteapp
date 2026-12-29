// 可点击样稿：全部是演示数据，不连接任何电脑。
{
const $=(i)=>document.getElementById(i);
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e};
const ico=(n)=>{const i=el('i');i.innerHTML=`<svg viewBox="0 -960 960 960" aria-hidden="true"><path d="${ICON[n]}"/></svg>`;return i};
document.querySelectorAll('[data-i]').forEach(i=>i.replaceWith(ico(i.dataset.i)));
const RTT=300; // 样稿里模拟的往返延时
const OSI={mac:'laptop_mac',win:'desktop_windows',linux:'dns'};
const root=document.documentElement;
const hexOf=(c,r)=>{for(const s of document.styleSheets)for(const u of s.cssRules)if(u.selectorText?.includes(`"${root.dataset.theme}"`)&&u.selectorText.includes(`"${c}"`))return u.style.getPropertyValue(r)};

/* ---------- 形状 ---------- */
const FORM={cookie:[9,.055],clover:[4,.13],burst:[12,.075],pebble:[3,.07],round:[1,0],soft:[6,.07]};
const path=([n,a])=>{let d='';for(let i=0;i<120;i++){const t=i/60*Math.PI,r=46*(1+a*Math.cos(n*t))/(1+a);d+=(i?'L':'M')+(50+r*Math.sin(t)).toFixed(1)+' '+(50-r*Math.cos(t)).toFixed(1)}return d+'Z'};
const shape=(d)=>{const s=el('span','sh');s.innerHTML=`<svg viewBox="0 0 100 100" aria-hidden="true"><path d="${path(FORM[d.shape])}"/></svg>`;s.append(ico(d.on?OSI[d.os]:'power_settings_new'));
 s.style.setProperty('--sc',d.on?hexOf(d.color,'--primary'):'var(--outline-variant)');s.style.setProperty('--so',d.on?hexOf(d.color,'--on-primary'):'var(--on-surface-variant)');return s};
const morph=()=>{const v=['cookie','clover','burst','pebble','soft','cookie'].map(k=>path(FORM[k])).join(';');return `<svg viewBox="0 0 100 100" aria-hidden="true"><path><animate attributeName="d" values="${v}" dur="2.4s" repeatCount="indefinite"/></path></svg>`};

/* ---------- 状态 ---------- */
let cur=devices[0],sel=null,tabs=[],act=null,timers=[];
const prefs={share:true,ts:true,theme:'light',save:'auto'};
const store=(k,v)=>{try{if(v===undefined)return localStorage.getItem(k);localStorage.setItem(k,v)}catch{}};
prefs.theme=store('ra-theme')||(matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light');
root.dataset.theme=prefs.theme;
const shots=new Map();
const shot=(d,k)=>{const key=d.os+k;if(!shots.has(key)){const c=draw[k](d.os==='mac');const s=canvas(640,Math.round(640*c.height/c.width),(g,w,h)=>{g.imageSmoothingQuality='high';g.drawImage(c,0,0,w,h)});shots.set(key,{c,url:s.toDataURL('image/jpeg',.86)})}return shots.get(key)};
function toast(s){const t=$('toast');t.textContent=s;t.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>t.classList.remove('show'),2400)}
function side(){
 $('devices').replaceChildren(...devices.map(d=>{const b=el('button','dev');b.append(shape(d),el('b','',d.name),el('small','',d.on?(d.trust?`${d.rtt} 毫秒`:'需要安全码'):d.seen));b.setAttribute('aria-current',d===cur);b.setAttribute('aria-label',d.name);b.onclick=()=>{cur=d;sel=null;$('q').value='';render()};return b}));
}
function wire(b,key,go){
 b.setAttribute('aria-selected',sel===key);b.dataset.key=key;
 b.onclick=(e)=>{if(e.detail===0||matchMedia('(pointer:coarse)').matches)return go();sel=key;document.querySelectorAll('[data-key]').forEach(x=>x.setAttribute('aria-selected',x.dataset.key===key))};
 b.ondblclick=go;
}
function card(a,w){
 const b=el('button','win'+(a?'':' desk')),f=el('div','shot'),i=el('img');i.src=shot(cur,w.k).url;i.alt='';f.append(i);
 const c=el('div','cap');if(a){const ic=el('img');ic.src=a.icon;ic.alt='';c.append(ic)}else c.append(ico(OSI[cur.os]));
 c.append(el('b','',w.title),el('small','',a?a.name:'远程桌面'));b.append(f,c);wire(b,cur.id+w.id,()=>openWin(cur,a,w,i));return b;
}
const chip=(i,s,good)=>{const c=el('span','chip'+(good?' good':''));c.append(ico(i),s);return c};
function render(){
 root.dataset.color=cur.color;side();$('devName').textContent=cur.name;$('heroShape').replaceChildren(shape(cur));
 $('devMeta').replaceChildren(...(cur.on?[cur.trust?chip('check',cur.link,1):chip('lock','需要安全码'),chip('bolt',`${cur.rtt} 毫秒`),chip(OSI[cur.os],cur.sys)]:[chip('schedule',cur.seen),chip(OSI[cur.os],cur.sys)]));
 const body=$('body');body.replaceChildren();$('searchBar').hidden=!cur.on||!cur.trust;
 if(!cur.on){const e=el('div','empty'),b=el('button','btn main','唤醒电脑');e.append(el('h2','','这台电脑不在线'),el('p','','确认它已开机并联网。支持网络唤醒的电脑可以直接叫醒。'),b);b.prepend(ico('power_settings_new'));b.onclick=()=>toast('已发送唤醒信号');body.append(e);return}
 if(!cur.trust)return pair(body);
 const q=$('q').value.trim().toLowerCase(),hit=(s)=>!q||s.toLowerCase().includes(q),run=el('div','runs');
 cur.apps.forEach(a=>a.wins.forEach(w=>{if(hit(a.name+' '+w.title))run.append(card(a,w))}));
 if(hit('整个桌面 远程桌面'))run.append(card(null,{id:'desk',title:'整个桌面',k:'desk'}));
 if(run.children.length)body.append(el('h2','','正在运行'),run);
 const off=cur.apps.filter(a=>!a.wins.length&&hit(a.name));
 if(off.length){const g=el('div','apps');off.forEach(a=>{const b=el('button','app'),i=el('img');i.src=a.icon;i.alt='';b.append(i,el('span','',a.name));const d=cur;wire(b,d.id+a.id,()=>{toast('正在打开'+a.name);const w=W(a.id,a.name,'db');setTimeout(()=>{a.wins.push(w);render();openWin(d,a,w)},RTT*2)});g.append(b)});body.append(el('h2','','全部应用'),g)}
 if(!run.children.length&&!off.length){const e=el('div','empty');e.append(el('h2','',`没有找到“${$('q').value}”`),el('p','','换个名字试试，或清空搜索查看全部应用。'));body.append(e)}
}
function pair(body){
 const d=cur,e=el('div','empty');e.append(el('h2','','输入安全码'),el('p','','安全码显示在那台电脑的“直连网络”里。只需输入一次，之后自动连接。'));
 const box=el('div','code'),inp=el('input');inp.maxLength=6;inp.autocomplete='off';inp.setAttribute('aria-label','六位安全码');inp.id='pairCode';
 const cells=Array.from({length:6},()=>el('span'));box.append(...cells,inp);
 const show=()=>cells.forEach((c,i)=>{c.textContent=inp.value[i]||'';c.classList.toggle('on',i<inp.value.length);c.classList.toggle('cur',i===inp.value.length)});
 const note=el('p','','样稿中输入任意六位字母或数字即可。');
 inp.oninput=()=>{inp.value=inp.value.toUpperCase().replace(/[^A-Z0-9]/g,'');show();if(inp.value.length===6){inp.disabled=true;note.textContent='正在验证';setTimeout(()=>{d.trust=1;toast('已信任'+d.name);if(cur===d)render()},RTT*2)}};
 e.append(box,note);body.append(e);show();inp.focus();
}

/* ---------- 远程窗口 ---------- */
function openWin(d,a,w,from){
 const key=d.id+w.id;let t=tabs.find(x=>x.key===key);if(!t){t={key,d,a,w,fresh:true};tabs.push(t)}
 const r=from?.getBoundingClientRect();$('home').inert=true;$('session').hidden=false;show(t,r);
}
function fit(){
 if(!act)return;const s=$('stage').getBoundingClientRect(),f=$('frame'),{c}=shot(act.d,act.w.k),m=innerWidth<720?16:48,k=Math.min(1,(s.width-m)/c.width,(s.height-m)/c.height);
 const x=(s.width-c.width*k)/2,y=(s.height-c.height*k)/2;f.style.transform=`translate(${x}px,${y}px) scale(${k})`;return{x:s.left+x,y:s.top+y,w:c.width*k,h:c.height*k};
}
function show(t,r){
 act=t;root.dataset.color=t.d.color;timers.forEach(clearTimeout);timers=[];bar();
 const {c,url}=shot(t.d,t.w.k),m=el('canvas');m.width=c.width;m.height=c.height;const g=m.getContext('2d');$('frame').replaceChildren(m);const b=fit(),load=$('load');
 if(t.fresh){const im=new Image();im.onload=()=>{if(t.fresh)g.drawImage(im,0,0,c.width,c.height)};im.src=url;$('stat').textContent='';load.innerHTML=morph();load.append('正在接入');load.hidden=false;
  timers.push(setTimeout(()=>{t.fresh=false;load.hidden=true;g.drawImage(c,0,0);$('stat').textContent=`${t.d.rtt} 毫秒，0 KB/s`},RTT+500))
 }else{load.hidden=true;g.drawImage(c,0,0);$('stat').textContent=`${t.d.rtt} 毫秒，0 KB/s`}
 if(r&&b&&!matchMedia('(prefers-reduced-motion:reduce)').matches){const f=el('img','fly');f.src=url;Object.assign(f.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});document.body.append(f);$('frame').style.visibility='hidden';f.getBoundingClientRect();Object.assign(f.style,{left:b.x+'px',top:b.y+'px',width:b.w+'px',height:b.h+'px'});setTimeout(()=>{f.remove();$('frame').style.visibility=''},245)}
}
function bar(){
 $('tabs').replaceChildren(...tabs.map(t=>{const x=el('div','tab');x.setAttribute('role','tab');x.tabIndex=0;x.setAttribute('aria-selected',t===act);if(t.a){const i=el('img');i.src=t.a.icon;i.alt='';x.append(i)}else x.append(ico(OSI[t.d.os]));
  const c=el('button');c.append(ico('close'));c.setAttribute('aria-label','断开这个窗口');c.onclick=(e)=>{e.stopPropagation();tabs=tabs.filter(y=>y!==t);if(!tabs.length)return home();if(act===t)show(tabs.at(-1));else bar()};
  x.append(el('span','',t.a?t.w.title:t.d.name+'的桌面'),c);x.onclick=()=>show(t);x.onkeydown=(e)=>{if(e.key==='Enter')show(t)};return x}));
}
function home(){$('session').hidden=true;$('home').inert=false;act=null;timers.forEach(clearTimeout);render()}
$('backBtn').onclick=home;$('kbBtn').onclick=()=>toast('正式版会弹出手机键盘和组合键');$('toolBtn').onclick=()=>toast('正式版会展开文件、剪贴板和画面设置');
$('fullBtn').onclick=()=>{(document.fullscreenElement?document.exitFullscreen():$('session').requestFullscreen())?.catch?.(()=>toast('这里不能全屏'))};
const stageSize=new ResizeObserver(fit);stageSize.observe($('stage'));

/* ---------- 弹窗 ---------- */
function dlg(build){const d=$('dlg');d.replaceChildren();build(d,()=>d.close());d.showModal()}
$('dlg').onclick=(e)=>{if(e.target===$('dlg'))$('dlg').close()};
$('addBtn').onclick=()=>dlg((d,close)=>{const l=el('label','field','电脑地址'),i=el('input');i.type='text';i.id='addr';i.placeholder='例如 192.168.1.20:7444';l.append(i);const a=el('div','acts'),n=el('button','btn','取消'),y=el('button','btn main','添加');n.onclick=close;y.onclick=()=>{if(!i.value.trim())return i.focus();close();toast('样稿不会真的连接')};a.append(n,y);d.append(el('h2','','添加电脑'),el('p','','Tailscale 里的电脑会自动出现，不用手动添加。局域网里的电脑在这里填地址。'),l,a)});
$('setBtn').onclick=()=>dlg((d,close)=>{
 const row=(t,s,c)=>{const r=el('div','row');r.append(el('span','',t));if(s)r.append(el('small','',s));c.classList.add('ctl');r.append(c);return r};
 const pick=(cls,o,now,f)=>{const g=el('div',cls);o.forEach(([v,n,c])=>{const b=el('button','',c?'':n);if(c){b.style.setProperty('--c',c);b.setAttribute('aria-label',n)}b.setAttribute('aria-pressed',now===v);b.onclick=()=>{[...g.children].forEach(x=>x.setAttribute('aria-pressed',x===b));f(v)};g.append(b)});return g};
 const rows=el('div','rows'),a=el('div','acts'),y=el('button','btn main','完成');y.onclick=close;a.append(y);
 rows.append(row('流量','省流量模式上限 3 Mbps。',pick('seg',[['auto','自动'],['save','省流量']],prefs.save,(v)=>prefs.save=v)),
  row('外观','',pick('seg',[['light','浅色'],['dark','深色']],prefs.theme,(v)=>{prefs.theme=v;root.dataset.theme=v;store('ra-theme',v);render()})),
  row(cur.name+'的颜色','打开它的窗口时，整个界面都用这个颜色。',pick('pal',[['blue','蓝色','#4a78d6'],['green','绿色','#3d8b5f'],['coral','珊瑚色','#cf6552'],['violet','紫色','#8565c4'],['teal','青色','#2f8a96']],cur.color,(v)=>{cur.color=v;render()})));
 d.append(el('h2','','设置'),rows,a)});
$('q').oninput=render;
addEventListener('keydown',(e)=>{if($('dlg').open||!$('session').hidden)return;if(e.key==='/'&&document.activeElement!==$('q')){e.preventDefault();$('q').focus()}
 if(e.key==='Enter'&&document.activeElement===$('q'))document.querySelector('[data-key]')?.ondblclick()});
render();
}
