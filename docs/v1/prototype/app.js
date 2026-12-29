// 可点击样稿：全部是演示数据，不连接任何电脑。
{
const $=(i)=>document.getElementById(i);
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e};
const RTT=300; // 样稿里模拟的往返延时
const OS={mac:'<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4"/></svg>',
 win:'<svg viewBox="0 0 24 24"><path d="M4 6l7-1v6.5H4zM13 4.7L20 4v7.500h-7zM4 13.500h7V20l-7-1zM13 13.500h7V21l-7-1z"/></svg>',
 linux:'<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M12.500 15H17"/></svg>'};

/* ---------- 演示画面 ---------- */
const FONT='"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
function canvas(w,h,f){const c=document.createElement('canvas');c.width=w;c.height=h;const g=c.getContext('2d');g.textBaseline='middle';f(g,w,h);return c}
const T=(g,s,x,y,z=15,c='#1D1B1C',b='')=>{g.font=`${b} ${z}px ${FONT}`;g.fillStyle=c;g.fillText(s,x,y)};
const R=(g,x,y,w,h,c,r=0)=>{g.fillStyle=c;g.beginPath();g.roundRect(x,y,w,h,r);g.fill()};
function chrome(g,w,title,mac,bg='#ECECEC',fg='#3B3A3E'){R(g,0,0,w,38,bg);
 if(mac)['#EE6A5F','#F5BD4F','#61C454'].forEach((c,i)=>{g.fillStyle=c;g.beginPath();g.arc(20+i*20,19,6,0,7);g.fill()});
 else{g.strokeStyle=fg;g.lineWidth=1.3;g.strokeRect(w-68,14,10,10);g.beginPath();g.moveTo(w-112,19);g.lineTo(w-101,19);g.moveTo(w-28,14);g.lineTo(w-18,24);g.moveTo(w-18,14);g.lineTo(w-28,24);g.stroke()}
 g.textAlign=mac?'center':'left';T(g,title,mac?w/2:16,19,14,fg,'500');g.textAlign='left'}
const draw={
 sheet:(m)=>canvas(1180,740,(g,w,h)=>{R(g,0,0,w,h,'#fff');chrome(g,w,'门店销售汇总.xlsx',m,'#1F6F4A','#fff');R(g,0,38,w,46,'#F3F5F3');['开始','插入','公式','数据','审阅','视图'].forEach((s,i)=>T(g,s,22+i*68,61,15,i?'#3B3A3E':'#1F6F4A',i?'':'600'));
  const col=[46,150,150,150,150,150,150,150],hd=['','门店','一月','二月','三月','四月','五月','合计'],nm=['老城店','西工店','涧西店','瀍河店','洛龙店','高新店','伊滨店','孟津店','偃师店','新安店','宜阳店','伊川店','嵩县店'];
  let y=96;for(let r=0;r<18;r++){let x=0,sum=0;for(let c=0;c<8;c++){if(r===0||c===0)R(g,x,y,col[c],35,r===0&&c?'#E4EFE8':'#F3F5F3');g.strokeStyle='#DCE0DD';g.strokeRect(x+.5,y+.5,col[c],35);
   let s='';if(r===0)s=hd[c];else if(c===0)s=r;else if(r<=nm.length){if(c===1)s=nm[r-1];else if(c<7){const v=3200+((r*733+c*1187)%5400);sum+=v;s=v.toLocaleString()}else s=sum.toLocaleString()}
   if(s!=='')T(g,String(s),x+12,y+18,15,'#1D1B1C',r===0||c===7?'600':'');x+=col[c]}y+=35}
  g.strokeStyle='#1F6F4A';g.lineWidth=2;g.strokeRect(346,236,150,35)}),
 term:(m)=>canvas(980,620,(g,w,h)=>{R(g,0,0,w,h,'#1E2324');chrome(g,w,'deploy — 部署日志',m,'#2C3233','#D5DAD6');
  const L=[['$ docker compose ps','#F8F4ED'],['NAME          STATUS          PORTS','#A9B0AC'],['web           Up 6 days       443/tcp','#7BC092'],['api           Up 6 days       8080/tcp','#7BC092'],['worker        Restarting      ','#F8C471'],['postgres      Up 41 days      5432/tcp','#7BC092'],['',''],['$ docker compose logs worker --tail 5','#F8F4ED'],['09:12:40  读取任务队列','#D5DAD6'],['09:12:41  连接数据库超时，2 秒后重试','#F8C471'],['09:12:43  连接数据库超时，4 秒后重试','#F8C471'],['09:12:47  已连接，处理 128 个任务','#D5DAD6'],['',''],['$ ','#F8F4ED']];
  L.forEach(([s,c],i)=>{g.font=`16px ui-monospace,Menlo,Consolas,${FONT}`;g.fillStyle=c||'#fff';g.fillText(s,24,68+i*32)});R(g,46,474,10,20,'#7BC092')}),
 db:(m)=>canvas(1240,760,(g,w,h)=>{R(g,0,0,w,h,'#fff');chrome(g,w,'orders @ 生产库',m);R(g,0,38,230,h,'#EEF2F5');['生产库','  orders','  order_items','  customers','  stores','  payments','测试库'].forEach((s,i)=>{if(i===1)R(g,8,86,214,34,'#2A475F',6);T(g,s,20+(s[0]===' '?14:0),64+i*39,15,i===1?'#fff':'#3B3A3E',s[0]===' '?'':'600')});
  R(g,230,38,w,150,'#FBFBFA');['SELECT id, store, amount, status','FROM orders',"WHERE created_at > '2026-12-28'",'ORDER BY amount DESC LIMIT 50;'].forEach((s,i)=>{g.font=`16px ui-monospace,Menlo,Consolas,monospace`;g.fillStyle='#2A475F';g.fillText(s,254,64+i*30)});
  const st=['已付款','已付款','待付款','已退款'];for(let r=0;r<16;r++){const y=196+r*35;if(r%2)R(g,230,y,w,35,'#F6F8F9');const v=r?[String(90412-r*7),['老城店','西工店','洛龙店','涧西店'][r%4],(9800-r*412).toFixed(2),st[r%4]]:['id','store','amount','status'];v.forEach((s,i)=>T(g,s,254+i*230,y+18,15,'#1D1B1C',r?'':'600'))}}),
 chat:(m)=>canvas(900,680,(g,w,h)=>{R(g,0,0,w,h,'#F7F7F6');chrome(g,w,'项目群',m);R(g,0,38,240,h,'#EDEDEB');['项目群','运维值班','财务对账','陈工','设计评审'].forEach((s,i)=>{if(!i)R(g,0,38,240,68,'#DEDEDB');R(g,16,52+i*68,40,40,['#2E5D4A','#806332','#1661AB','#8E354A','#2A475F'][i],8);T(g,s,70,72+i*68,15)});
  [[0,'worker 又重启了，谁看一下？'],[0,'日志在部署机上'],[1,'我远程看看，马上'],[0,'好，今天的报表也等这个任务'],[1,'连接池满了，已经调大']].forEach(([me,s],i)=>{g.font=`16px ${FONT}`;const tw=g.measureText(s).width+32,x=me?w-tw-24:264;R(g,x,66+i*74,tw,46,me?'#CFE6D8':'#fff',10);T(g,s,x+16,89+i*74,16)});R(g,240,h-110,w,110,'#fff');T(g,'输入消息',264,h-80,16,'#8a8a88')}),
 desk:(m)=>canvas(1600,1000,(g,w,h)=>{const q=g.createLinearGradient(0,0,0,h);q.addColorStop(0,'#8ABCD1');q.addColorStop(.6,'#C3D7DF');q.addColorStop(1,'#2A475F');g.fillStyle=q;g.fillRect(0,0,w,h);
  g.fillStyle='#4f7687';g.beginPath();g.moveTo(0,760);g.bezierCurveTo(300,560,520,800,800,640);g.bezierCurveTo(1100,480,1300,760,1600,600);g.lineTo(1600,1000);g.lineTo(0,1000);g.fill();g.fillStyle='#2A475F';g.beginPath();g.moveTo(0,860);g.bezierCurveTo(400,720,700,920,1000,800);g.bezierCurveTo(1300,700,1400,860,1600,780);g.lineTo(1600,1000);g.lineTo(0,1000);g.fill();
  g.drawImage(draw.term(m),90,120,760,480);g.drawImage(draw.chat(m),760,260,680,514);
  if(m){R(g,0,0,w,32,'#ffffffb0');T(g,'访达',50,16,15,'#1D1B1C','600');T(g,'文件   编辑   显示   前往   窗口   帮助',110,16,15);R(g,480,900,640,78,'#ffffff70',20)}else R(g,0,936,w,64,'#F5F0E6e8');
  ['#2E5D4A','#1661AB','#806332','#8E354A','#2A475F','#C41E3A','#7BC092'].forEach((c,i)=>R(g,(m?512:560)+i*84,m?914:944,48,48,c,12))}),
};
const icon=(ch,c)=>{const s=canvas(96,96,(g)=>{R(g,4,4,88,88,c,22);g.textAlign='center';T(g,ch,48,51,46,'#FFFEF8','600')});return s.toDataURL()};
const A=(id,name,ch,c,wins=[])=>({id,name,icon:icon(ch,c),wins});
const W=(id,title,k)=>({id,title,k});
const extra=[['浏览器','览','#1661AB'],['文件','文','#806332'],['代码编辑器','码','#2A475F'],['音乐','乐','#C41E3A'],['邮件','邮','#8A6F4E'],['日历','历','#8E354A'],['系统监视器','监','#2E5D4A'],['虚拟机','虚','#1A3E72'],['录屏','录','#9E2F2F'],['便笺','笺','#4D4030']];
const rest=()=>extra.map(([n,c,k],i)=>A('x'+i,n,c,k));
const devices=[
 {id:'mbp',name:'办公室 Mac',os:'mac',sys:'macOS',on:1,rtt:312,link:'Tailscale 直连',trust:1,apps:[A('sheet','表格','表','#1F6F4A',[W('s1','门店销售汇总.xlsx','sheet')]),A('term','终端','终','#2E2E2E',[W('t1','deploy — 部署日志','term')]),A('db','数据库管理','库','#2A475F',[W('d1','orders @ 生产库','db')]),A('chat','聊天','聊','#2E5D4A',[W('c1','项目群','chat')]),...rest()]},
 {id:'win',name:'财务电脑',os:'win',sys:'Windows 11',on:1,rtt:46,link:'局域网',trust:0,apps:[A('sheet','表格','表','#1F6F4A',[W('s1','门店销售汇总.xlsx','sheet')]),A('chat','聊天','聊','#2E5D4A',[W('c1','项目群','chat')]),...rest().slice(0,7)]},
 {id:'srv',name:'部署机',os:'linux',sys:'Ubuntu 26.04',on:1,rtt:288,link:'Tailscale 直连',trust:1,apps:[A('term','终端','终','#2E2E2E',[W('t1','deploy — 部署日志','term')]),A('db','数据库管理','库','#2A475F',[W('d1','orders @ 生产库','db')]),...rest().slice(1,6)]},
 {id:'old',name:'家里旧笔记本',os:'win',sys:'Windows 10',on:0,seen:'3 天前在线',trust:1,apps:[]}];

/* ---------- 状态 ---------- */
let cur=devices[0],sel=null,tabs=[],act=null,timers=[];
const prefs={share:true,ts:true,theme:'light',accent:'',save:'auto'};
const shots=new Map();
const shot=(d,k)=>{const key=d.os+k;if(!shots.has(key)){const c=draw[k](d.os==='mac');const s=canvas(520,Math.round(520*c.height/c.width),(g,w,h)=>{g.imageSmoothingQuality='high';g.drawImage(c,0,0,w,h)});shots.set(key,{c,url:s.toDataURL('image/jpeg',.82)})}return shots.get(key)};

function toast(s){const t=$('toast');t.textContent=s;t.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>t.classList.remove('show'),2400)}
function side(){
 $('devices').replaceChildren(...devices.map(d=>{const b=el('button','dev '+(d.on?'on':'off'));b.innerHTML=OS[d.os];b.append(el('b','',d.name),el('small','',d.on?(d.trust?d.rtt+' 毫秒':'需要安全码'):d.seen),el('i'));b.setAttribute('aria-current',d===cur);b.onclick=()=>{cur=d;sel=null;$('q').value='';render()};return b}));
 $('selfName').textContent='本机';$('selfState').textContent=prefs.share?'允许被远程控制':'未开放远程控制';
}
function card(a,w){
 const b=el('button','win'),f=el('div','shot'),i=el('img');i.src=shot(cur,w.k).url;i.alt='';f.append(i);
 const c=el('div','cap');if(a){const ic=el('img');ic.src=a.icon;ic.alt='';c.append(ic)}else{const s=el('span');s.innerHTML=OS[cur.os];s.style.gridRow='span 2';s.firstChild.style.cssText='width:26px;display:block;color:var(--text-3)';c.append(s)}
 c.append(el('b','',w.title),el('small','',a?a.name:'远程桌面'));b.append(f,c);
 wire(b,cur.id+w.id,()=>openWin(cur,a,w,i));return b;
}
function wire(b,key,go){
 b.setAttribute('aria-selected',sel===key);b.dataset.key=key;
 b.onclick=(e)=>{if(e.detail===0||matchMedia('(pointer:coarse)').matches)return go();sel=key;document.querySelectorAll('[data-key]').forEach(x=>x.setAttribute('aria-selected',x.dataset.key===key))};
 b.ondblclick=go;
}
function render(){
 side();$('devName').textContent=cur.name;
 $('devMeta').textContent=cur.on?`${cur.sys}，${cur.link}，延时 ${cur.rtt} 毫秒`:`${cur.sys}，${cur.seen}`;
 const body=$('body');body.replaceChildren();$('q').hidden=!cur.on||!cur.trust;
 if(!cur.on){const e=el('div','empty');e.append(el('h2','','这台电脑不在线'),el('p','','确认它已开机并联网。支持网络唤醒的电脑可以直接叫醒。'));const b=el('button','btn main','唤醒电脑');b.onclick=()=>toast('已发送唤醒信号');e.append(b);body.append(e);return}
 if(!cur.trust){pair(body);return}
 const q=$('q').value.trim().toLowerCase(),hit=(s)=>!q||s.toLowerCase().includes(q);
 const run=el('div','runs');
 if(hit('整个桌面 远程桌面'))run.append(card(null,{id:'desk',title:'整个桌面',k:'desk'}));
 cur.apps.forEach(a=>a.wins.forEach(w=>{if(hit(a.name+' '+w.title))run.append(card(a,w))}));
 if(run.children.length)body.append(el('h2','','正在运行'),run);
 const off=cur.apps.filter(a=>!a.wins.length&&hit(a.name));
 if(off.length){const g=el('div','apps');off.forEach(a=>{const b=el('button','app'),i=el('img');i.src=a.icon;i.alt='';b.append(i,el('span','',a.name));const d=cur;wire(b,d.id+a.id,()=>{toast('正在打开'+a.name);const w=W(a.id,a.name,'db');setTimeout(()=>{a.wins.push(w);render();openWin(d,a,w)},RTT*2)});g.append(b)});body.append(el('h2','','其他应用'),g)}
 if(!run.children.length&&!off.length){const e=el('div','empty');e.append(el('h2','',`没有找到“${$('q').value}”`),el('p','','换个名字试试，或清空搜索查看全部应用。'));body.append(e)}
}
function pair(body){
 const d=cur,e=el('div','empty');e.append(el('h2','','输入安全码'),el('p','','安全码在那台电脑的 remoteapp 设置里。只需输入一次，之后自动连接。'));
 const box=el('div','code'),inp=el('input');inp.inputMode='numeric';inp.maxLength=8;inp.autocomplete='off';inp.setAttribute('aria-label','八位安全码');inp.id='pairCode';
 const cells=Array.from({length:8},()=>el('span'));box.append(...cells,inp);
 const show=()=>cells.forEach((c,i)=>{c.textContent=inp.value[i]||'';c.classList.toggle('cur',i===Math.min(inp.value.length,7))});
 const note=el('p','','样稿中输入任意八位数字即可。');
 inp.oninput=()=>{inp.value=inp.value.replace(/\D/g,'');show();if(inp.value.length===8){inp.disabled=true;note.textContent='正在验证';setTimeout(()=>{d.trust=1;toast('已信任'+d.name);if(cur===d)render()},RTT*2)}};
 e.append(box,note);body.append(e);show();inp.focus();
}

/* ---------- 远程窗口 ---------- */
function openWin(d,a,w,from){
 const key=d.id+w.id;let t=tabs.find(x=>x.key===key);
 if(!t){t={key,d,a,w,fresh:true};tabs.push(t)}
 const r=from?.getBoundingClientRect();$('home').inert=true;$('session').hidden=false;
 show(t,r);
}
function fit(){
 if(!act)return;const s=$('stage').getBoundingClientRect(),f=$('frame'),{c}=shot(act.d,act.w.k),k=Math.min(1,(s.width-(innerWidth<720?12:48))/c.width,(s.height-(innerWidth<720?12:44))/c.height);
 f.style.width=c.width+'px';f.style.height=c.height+'px';f.style.transform=`translate(${(s.width-c.width*k)/2}px,${(s.height-c.height*k)/2}px) scale(${k})`;
 return{x:s.left+(s.width-c.width*k)/2,y:s.top+(s.height-c.height*k)/2,w:c.width*k,h:c.height*k};
}
function show(t,r){
 act=t;timers.forEach(clearTimeout);timers=[];bar();
 const {c,url}=shot(t.d,t.w.k),m=el('canvas','main');m.width=c.width;m.height=c.height;const g=m.getContext('2d');
 $('frame').replaceChildren(m);const b=fit();
 const stat=(s,bad)=>{$('stat').textContent=s;$('stat').classList.toggle('bad',!!bad)};
 if(t.fresh){ // 先显示列表里的缩略图，再换成实时画面
  const im=new Image();im.onload=()=>{if(t.fresh)g.drawImage(im,0,0,c.width,c.height)};im.src=url;stat('正在接入');
  timers.push(setTimeout(()=>{t.fresh=false;g.drawImage(c,0,0);stat(`${t.d.rtt} 毫秒，0 KB/s`)},RTT+90));
 }else{g.drawImage(c,0,0);stat(`${t.d.rtt} 毫秒，0 KB/s`)}
 if(r&&b&&!matchMedia('(prefers-reduced-motion:reduce)').matches){const f=el('img','fly');f.src=url;Object.assign(f.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});document.body.append(f);$('frame').style.visibility='hidden';f.getBoundingClientRect();Object.assign(f.style,{left:b.x+'px',top:b.y+'px',width:b.w+'px',height:b.h+'px'});setTimeout(()=>{f.remove();$('frame').style.visibility=''},245)}
}
function bar(){
 $('tabs').replaceChildren(...tabs.map(t=>{const x=el('div','tab');x.setAttribute('role','tab');x.tabIndex=0;x.setAttribute('aria-selected',t===act);if(t.a){const i=el('img');i.src=t.a.icon;i.alt='';x.append(i)}
  x.append(el('span','',t.a?t.w.title:t.d.name+'的桌面'));const c=el('button','','×');c.setAttribute('aria-label','断开这个窗口');c.onclick=(e)=>{e.stopPropagation();tabs=tabs.filter(y=>y!==t);if(!tabs.length)return home();if(act===t)show(tabs.at(-1));else bar()};x.append(c);x.onclick=()=>show(t);x.onkeydown=(e)=>{if(e.key==='Enter')show(t)};return x}));
}
function home(){$('session').hidden=true;$('home').inert=false;act=null;timers.forEach(clearTimeout);render()}
$('stage').onpointerdown=()=>{if(!act)return;$('stat').textContent=`${act.d.rtt} 毫秒，${8+Math.floor(Math.random()*30)} KB/s`;timers.push(setTimeout(()=>{if(act)$('stat').textContent=`${act.d.rtt} 毫秒，0 KB/s`},900))};
$('backBtn').onclick=home;$('kbBtn').onclick=()=>toast('正式版会弹出手机键盘和组合键');$('popBtn').onclick=()=>toast('正式版会把这个应用放进独立窗口');
$('fullBtn').onclick=()=>{(document.fullscreenElement?document.exitFullscreen():$('session').requestFullscreen())?.catch?.(()=>toast('这里不能全屏'))};
new ResizeObserver(fit).observe($('stage'));

/* ---------- 弹窗 ---------- */
function dlg(build){const d=$('dlg');d.replaceChildren();build(d,()=>d.close());d.showModal()}
$('dlg').onclick=(e)=>{if(e.target===$('dlg'))$('dlg').close()};
$('addBtn').onclick=()=>dlg((d,close)=>{const l=el('label','','电脑地址'),i=el('input');i.type='text';i.id='addr';i.placeholder='例如 192.168.1.20';l.append(i);const a=el('div','acts'),n=el('button','btn','取消'),y=el('button','btn main','添加');n.onclick=close;y.onclick=()=>{if(!i.value.trim())return i.focus();close();toast('样稿不会真的连接')};a.append(n,y);d.append(el('h2','','添加设备'),el('p','','Tailscale 里的电脑会自动出现，不用手动添加。局域网里的电脑在这里填地址。'),l,a)});
$('setBtn').onclick=()=>dlg((d,close)=>{
 const row=(t,s,c)=>{const r=el('label','row');r.append(el('span','',t),el('small','',s));c.classList.add('ctl');r.append(c);return r};
 const sw=(k)=>{const i=el('input','sw');i.type='checkbox';i.checked=prefs[k];i.onchange=()=>{prefs[k]=i.checked;side()};return i};
 const seg=(k,o,f)=>{const g=el('div','seg');o.forEach(([v,n])=>{const b=el('button','',n);b.type='button';b.setAttribute('aria-pressed',prefs[k]===v);b.onclick=(e)=>{e.preventDefault();prefs[k]=v;[...g.children].forEach(x=>x.setAttribute('aria-pressed',x===b));f?.(v)};g.append(b)});return g};
 const code=el('b','','4827 1936');code.style.cssText='font-size:19px;font-variant-numeric:tabular-nums';
 const a=el('div','acts'),y=el('button','btn main','完成');y.onclick=close;a.append(y);
 d.append(el('h2','','本机设置'),
  row('允许远程控制本机','关闭后，其他设备看不到这台电脑的应用。',sw('share')),
  row('信任我的 Tailscale 设备','同一账号下的设备直接连接，不用安全码。',sw('ts')),
  row('安全码','其他设备首次连接时输入一次。',code),
  row('流量','省流量模式上限 3 Mbps，画面不动时都不耗流量。',seg('save',[['auto','自动'],['save','省流量']])),
  row('外观','',seg('theme',[['light','浅色'],['dark','深色']],(v)=>document.documentElement.dataset.theme=v)),a)});
$('q').oninput=render;
addEventListener('keydown',(e)=>{if($('dlg').open)return;if(!$('session').hidden)return;if(e.key==='/'&&document.activeElement!==$('q')){e.preventDefault();$('q').focus()}
 if(e.key==='Enter'&&document.activeElement===$('q'))document.querySelector('[data-key]')?.ondblclick()});
render();
}
