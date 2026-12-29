// 网页端：密码页、应用列表、远程窗口、设置。同一套代码按容器宽度变成手机布局。
const WEB_STATES=[['list','应用列表'],['pair','输入密码'],['offline','不在线'],['win','远程窗口'],['wset','设置']];
const OSI={mac:'laptop',win:'pc',linux:'server'};
const V={dev:devices[0],q:'',tabs:[],act:null,sel:null,dlg:null,save:'auto',menu:null};
const shots=new Map();
const shot=(d,k)=>{const key=d.os+k;if(!shots.has(key)){const c=draw[k](d.os==='mac');const s=canvas(760,Math.round(760*c.height/c.width),(g,w,h)=>{g.imageSmoothingQuality='high';g.drawImage(c,0,0,w,h)});shots.set(key,{c,url:s.toDataURL('image/jpeg',.88)})}return shots.get(key)};
const esc=(s)=>s.replace(/[&<>"']/g,(c)=>`&#${c.charCodeAt(0)};`);
const DESK={id:'desk',title:'整个桌面',k:'desk'};
const findWin=(id)=>{if(id==='desk')return{a:null,w:DESK};for(const a of V.dev.apps)for(const w of a.wins)if(w.id===id)return{a,w}};
function webHTML(phone){
 return `<section class="win web${phone?' phone':''}"><div class="wroot">${V.act?sessionHTML():homeHTML()}${V.dlg?dlgHTML():''}</div></section>`;
}
function homeHTML(){
 const d=V.dev;
 return `<div class="home"><nav class="side" aria-label="电脑"><div class="brand"><img src="icon.svg" alt="" width="26" height="26">RemoteApp</div>
  <div class="devs">${devices.map(x=>`<button class="sd" data-act="dev" data-v="${x.id}" aria-current="${x===d}"><span class="hi">${ic(OSI[x.os])}${x.on?'<i class="on"></i>':''}</span><b>${x.name}</b><small>${x.on?(x.trust?x.rtt+' 毫秒':'需要密码'):x.seen}</small></button>`).join('')}</div>
  <div class="sbot"><button class="nav" data-act="add">${ic('plus')}<span>添加电脑</span></button><button class="nav" data-act="wset">${ic('gear')}<span>设置</span></button></div></nav>
  <main class="main">${mainHTML(d)}</main></div>`;
}
function mainHTML(d){
 const head=`<header class="mh"><div><h1>${d.name}</h1><p>${d.on?`<i class="on"></i>${d.trust?d.link:'需要密码'}<span>${d.sys}</span>${d.trust?`<span class="mono">${d.rtt} 毫秒</span>`:''}`:`${d.seen}<span>${d.sys}</span>`}</p></div>${d.on&&d.trust?`<label class="find">${ic('search',16)}<input id="q" type="search" placeholder="搜索窗口和应用" aria-label="搜索窗口和应用" autocomplete="off" value="${esc(V.q)}"></label>`:''}</header>`;
 if(!d.on)return head+`<div class="card mid"><span class="hi big">${ic('power',26)}</span><h2>这台电脑不在线</h2><p>确认它已开机并联网。支持网络唤醒的电脑可以直接叫醒。</p><button class="btn" data-act="wake">唤醒电脑</button></div>`;
 if(!d.trust)return head+`<form class="card mid" id="pairForm"><span class="hi big">${ic('lock',26)}</span><h2>输入连接密码</h2><p>就是那台电脑第一次使用时设置的密码。只需输入一次，之后自动连接。</p><div class="inp"><input id="pp" type="password" aria-label="连接密码" autocomplete="off"><button type="button" data-act="eye" aria-label="显示或隐藏密码">${ic('eye',18)}</button></div><small id="ppMsg">样稿里输入任意内容即可</small><button class="btn big">连接</button></form>`;
 return head+`<div id="apps">${appsHTML(d)}</div>`;
}
function appsHTML(d){
 const q=V.q.trim().toLowerCase(),hit=(s)=>!q||s.toLowerCase().includes(q);let run='',off='';
 const card=(a,w)=>`<button class="rw" data-open="${w.id}" aria-selected="${V.sel===w.id}"><span class="shot"><img src="${shot(d,w.k).url}" alt=""></span><span class="cap">${a?`<img src="${a.icon}" alt="">`:`<span class="hi">${ic(OSI[d.os],16)}</span>`}<b>${w.title}</b><small>${a?a.name:'远程桌面'}</small></span></button>`;
 d.apps.forEach(a=>a.wins.forEach(w=>{if(hit(a.name+' '+w.title))run+=card(a,w)}));if(hit('整个桌面 远程桌面'))run+=card(null,DESK);
 d.apps.filter(a=>!a.wins.length&&hit(a.name)).forEach(a=>off+=`<button class="app" data-launch="${a.id}"><img src="${a.icon}" alt=""><span>${a.name}</span></button>`);
 return (run?`<div class="sec"><h2>正在运行</h2><span class="tip">双击打开</span></div><div class="runs">${run}</div>`:'')+(off?`<div class="sec"><h2>全部应用</h2></div><div class="card apps">${off}</div>`:'')+(!run&&!off?`<div class="card mid"><h2>没有找到“${esc(V.q)}”</h2><p>换个名字试试，或清空搜索查看全部应用。</p></div>`:'');
}
function sessionHTML(){
 const t=V.act;
 return `<div class="sess"><div class="sbar"><button class="ib" data-act="home" aria-label="返回应用列表" title="返回应用列表">${ic('back')}</button><div class="tabs" role="tablist">${V.tabs.map((x,i)=>`<div class="tab" role="tab" tabindex="0" data-tab="${i}" aria-selected="${x===t}">${x.a?`<img src="${x.a.icon}" alt="">`:ic(OSI[x.d.os],16)}<span>${x.a?x.w.title:x.d.name+'的桌面'}</span><button data-close="${i}" aria-label="断开这个窗口">${ic('close',14)}</button></div>`).join('')}</div>
  <span class="stat mono" id="stat">${t.fresh?'':t.d.rtt+' 毫秒，0 KB/s'}</span><div class="tg"><button class="ib" data-act="kb" aria-pressed="${V.menu==='kb'}" aria-label="屏幕键盘" title="屏幕键盘">${ic('keyboard')}</button><button class="ib" data-act="tools" aria-pressed="${V.menu==='tools'}" aria-label="文件、剪贴板和画面设置" title="文件、剪贴板和画面设置">${ic('tools')}</button><button class="ib" data-act="full" aria-label="全屏" title="全屏">${ic('full')}</button></div></div>
  <div class="screen" id="screen"><img src="${shot(t.d,t.w.k).c.toDataURL('image/png')}" alt="${t.a?t.w.title:'整个桌面'}的远程画面" class="${t.fresh?'fresh':''}">${t.fresh?'<div class="load"><i class="spin"></i>正在接入</div>':''}
  ${V.menu==='tools'?`<div class="menu"><button data-act="soon">${ic('down')}<span>传文件到那台电脑</span></button><button data-act="soon">${ic('link')}<span>同步剪贴板</span></button>${row('流量','',seg('save',[['auto','自动'],['save','省流量']],V.save,'流量'))}</div>`:''}</div>
  ${V.menu==='kb'?`<div class="keys">${['Esc','Tab','Ctrl','Alt',t.d.os==='mac'?'⌘':'Win','←','↑','↓','→'].map(k=>`<button data-act="key">${k}</button>`).join('')}</div>`:''}</div>`;
}
function dlgHTML(){
 const b=V.dlg==='add'?`<h2>添加电脑</h2><p>Tailscale 里的电脑会自动出现，不用添加。局域网或 VPN 里的电脑在这里填地址。</p><label class="fl">电脑地址<div class="inp"><input id="addr" placeholder="例如 192.168.1.20:7544" autocomplete="off"></div></label><div class="acts"><button class="btn sec2" data-act="closedlg">取消</button><button class="btn" data-act="addok">添加</button></div>`
 :`<h2>设置</h2><div class="list rows"><div class="row full"><b>皮肤</b>${skinPick()}</div>${row('系统变深色时','',nightPick(H.night))}${row('流量','省流量模式上限 3 Mbps',seg('save',[['auto','自动'],['save','省流量']],V.save,'流量'))}${row('语言','',seg('lang',[['sys','跟随系统'],['zh','中文'],['en','English']],H.lang,'语言'))}</div><div class="acts"><button class="btn" data-act="closedlg">完成</button></div>`;
 return `<div class="scrim" data-act="scrim"><div class="dlg" role="dialog" aria-modal="true">${b}</div></div>`;
}
