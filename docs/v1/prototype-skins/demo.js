// 演示数据和演示画面，不连接任何电脑。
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
 {id:'mbp',name:'办公室 Mac',shape:'cookie',color:'blue',os:'mac',sys:'macOS',on:1,rtt:312,link:'Tailscale 直连',trust:1,apps:[A('sheet','表格','表','#1F6F4A',[W('s1','门店销售汇总.xlsx','sheet')]),A('term','终端','终','#2E2E2E',[W('t1','deploy — 部署日志','term')]),A('db','数据库管理','库','#2A475F',[W('d1','orders @ 生产库','db')]),A('chat','聊天','聊','#2E5D4A',[W('c1','项目群','chat')]),...rest()]},
 {id:'win',name:'财务电脑',shape:'clover',color:'green',os:'win',sys:'Windows 11',on:1,rtt:46,link:'局域网',trust:0,apps:[A('sheet','表格','表','#1F6F4A',[W('s1','门店销售汇总.xlsx','sheet')]),A('chat','聊天','聊','#2E5D4A',[W('c1','项目群','chat')]),...rest().slice(0,7)]},
 {id:'srv',name:'部署机',shape:'burst',color:'coral',os:'linux',sys:'Ubuntu 26.04',on:1,rtt:288,link:'Tailscale 直连',trust:1,apps:[A('term','终端','终','#2E2E2E',[W('t1','deploy — 部署日志','term')]),A('db','数据库管理','库','#2A475F',[W('d1','orders @ 生产库','db')]),...rest().slice(1,6)]},
 {id:'old',name:'家里旧笔记本',shape:'pebble',color:'violet',os:'win',sys:'Windows 10',on:0,seen:'3 天前在线',trust:1,apps:[]}];

