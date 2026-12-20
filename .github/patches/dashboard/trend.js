// ---- Dashboard: the Sales Trend as a real chart with a period dropdown (added by apply-dashboard.mjs) ----
// Draws one column for each hour, day, week or month, with a money scale, an average line, the value on top of each
// column and a tooltip on every column. It only reads the sales the Dashboard already has and never changes any data.
// It is separate from the "Report period" at the top of the Dashboard, which keeps deciding the figures in the cards.
const nitramTrendModes=[['today','Today (by hour)'],['yesterday','Yesterday (by hour)'],['7d','Last 7 days (daily)'],['14d','Last 14 days (daily)'],['30d','Last 30 days (daily)'],['month','This month (daily)'],['12w','Last 12 weeks (weekly)'],['year','This year (monthly)'],['12m','Last 12 months (monthly)']];
// Which stretch of time, cut into which columns, and which earlier stretch it is compared with. Pure: nothing is read from the screen.
function nitramTrendPlan(mode,now){
 const day=d=>{const x=new Date(d);x.setHours(0,0,0,0);return x},addDays=(d,n)=>{const x=new Date(d);x.setDate(x.getDate()+n);return x},monthStart=(d,n)=>new Date(d.getFullYear(),d.getMonth()+n,1);
 const today=day(now),tomorrow=addDays(today,1),short=d=>d.toLocaleDateString('en-GB',{day:'numeric',month:'short'}),long=d=>d.toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'});
 const buckets=[];let unit,start,end,prevStart,prevEnd,prevLabel;
 const days=(from,count)=>{for(let i=0;i<count;i++){const s=addDays(from,i);buckets.push({label:short(s),full:long(s),start:s})}};
 if(mode==='today'||mode==='yesterday'){
  unit='hour';start=mode==='today'?today:addDays(today,-1);end=addDays(start,1);prevStart=addDays(start,-1);
  prevEnd=mode==='today'?new Date(prevStart.getTime()+(now.getTime()-start.getTime())):start;prevLabel=mode==='today'?'yesterday so far':'the day before';
  for(let h=0;h<24;h++){const s=new Date(start);s.setHours(h,0,0,0);buckets.push({label:String(h).padStart(2,'0'),full:String(h).padStart(2,'0')+':00 to '+String((h+1)%24).padStart(2,'0')+':00',start:s})}
 }else if(mode==='7d'||mode==='14d'||mode==='30d'){
  const n=mode==='7d'?7:mode==='14d'?14:30;unit='day';start=addDays(today,-(n-1));end=tomorrow;prevStart=addDays(start,-n);prevEnd=start;prevLabel='the previous '+n+' days';days(start,n);
 }else if(mode==='month'){
  unit='day';start=monthStart(today,0);end=tomorrow;const n=Math.round((tomorrow-start)/86400000);prevStart=monthStart(today,-1);prevEnd=new Date(Math.min(addDays(prevStart,n).getTime(),start.getTime()));prevLabel='the same days last month';days(start,n);
 }else if(mode==='12w'){
  unit='week';const weekStart=addDays(today,-((today.getDay()+6)%7));start=addDays(weekStart,-77);end=tomorrow;prevStart=addDays(start,-84);prevEnd=start;prevLabel='the 12 weeks before';
  for(let i=0;i<12;i++){const s=addDays(start,i*7);buckets.push({label:short(s),full:'Week of '+short(s),start:s})}
 }else{
  unit='month';end=tomorrow;
  if(mode==='year'){start=new Date(today.getFullYear(),0,1);prevStart=new Date(today.getFullYear()-1,0,1);prevEnd=new Date(today.getFullYear()-1,today.getMonth(),today.getDate()+1);prevLabel='the same dates last year'}
  else{start=monthStart(today,-11);prevStart=monthStart(start,-12);prevEnd=start;prevLabel='the 12 months before'}
  for(let i=0;i<12;i++){const s=monthStart(start,i);buckets.push({label:s.toLocaleDateString('en-GB',{month:'short'}),full:s.toLocaleDateString('en-GB',{month:'long',year:'numeric'}),start:s})}
 }
 return {unit,start,end,prevStart,prevEnd,prevLabel,buckets};
}
// Adds up the sales (after returns) into the columns. A sale with no usable date or amount is skipped, never turned into NaN.
function nitramTrendData(mode,sales,saleDate,saleValue,now){
 now=now||new Date();
 const plan=nitramTrendPlan(mode,now),list=plan.buckets.map(b=>({label:b.label,full:b.full,from:b.start.getTime(),value:0,count:0}));
 const a=plan.start.getTime(),z=plan.end.getTime(),pa=plan.prevStart.getTime(),pz=plan.prevEnd.getTime();let prev=0;
 (Array.isArray(sales)?sales:[]).forEach(s=>{
  const d=saleDate(s);if(!d)return;const t=d.getTime();if(!Number.isFinite(t))return;
  const v=Number(saleValue(s));if(!Number.isFinite(v))return;
  if(t>=a&&t<z){for(let i=list.length-1;i>=0;i--){if(t>=list[i].from){list[i].value+=v;list[i].count++;break}}}
  else if(t>=pa&&t<pz)prev+=v;
 });
 const cents=x=>Math.round(x*100)/100;
 list.forEach(b=>{b.value=cents(b.value)});
 const total=cents(list.reduce((n,b)=>n+b.value,0)),elapsed=Math.max(1,list.filter(b=>b.from<=now.getTime()).length);
 return {mode,unit:plan.unit,list,total,prev:cents(prev),prevLabel:plan.prevLabel,elapsed,average:cents(total/elapsed)};
}
function nitramTrendShort(v){v=Math.round(v*100)/100;if(v>=1e6)return (Math.round(v/1e5)/10)+'M';if(v>=1e3)return (Math.round(v/100)/10)+'K';return String(v)}
// A tidy top for the scale: four equal steps of 1, 2, 2.5 or 5 times a power of ten.
function nitramTrendScale(max){if(!(max>0))return {top:1000,step:250};const raw=max/4,pow=Math.pow(10,Math.floor(Math.log10(raw))),f=raw/pow,m=f<=1?1:f<=2?2:f<=2.5?2.5:f<=5?5:10,step=m*pow;return {top:step*4,step}}
function nitramTrendSvg(data,label){
 const W=620,H=240,L=50,R=12,T=18,B=34,pw=W-L-R,ph=H-T-B,base=T+ph,n=data.list.length,max=Math.max(0,...data.list.map(b=>b.value)),sc=nitramTrendScale(max),slot=pw/n;
 const best=max>0?data.list.findIndex(b=>b.value===max):-1,every=Math.ceil(n/8),f=x=>x.toFixed(2),dense=n>14;
 // one point per period, in the middle of its slot; the height is the sales on the same scale as the grid
 const pts=data.list.map((b,i)=>({x:L+(i+.5)*slot,y:base-(b.value>0?Math.min(ph,b.value/sc.top*ph):0)}));
 let g='<defs><linearGradient id="nitramTrendFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#079455" stop-opacity=".30"/><stop offset="1" stop-color="#079455" stop-opacity="0"/></linearGradient></defs>';
 for(let k=0;k<=4;k++){const y=T+ph-ph*k/4;g+=`<line x1="${L}" y1="${f(y)}" x2="${W-R}" y2="${f(y)}" stroke="${k?'#e7edf2':'#cbd5e1'}" stroke-width="1"/><text x="${L-6}" y="${f(y+3)}" text-anchor="end" font-size="10" fill="#667085">${nitramTrendShort(sc.step*k)}</text>`}
 if(data.total>0&&data.elapsed>=3){const y=base-Math.min(ph,data.average/sc.top*ph);g+=`<line x1="${L}" y1="${f(y)}" x2="${W-R}" y2="${f(y)}" stroke="#f79009" stroke-width="1.5" stroke-dasharray="5 4"/><text x="${L+4}" y="${f(y-4)}" text-anchor="start" font-size="10" fill="#b54708" stroke="#fff" stroke-width="3" paint-order="stroke" stroke-linejoin="round">average ${nitramTrendShort(data.average)}</text>`}
 // the line and the soft area under it (drawn in with a short animation; see the .trend-* styles)
 if(n>1&&data.total>0){const d=pts.map((p,i)=>(i?'L':'M')+f(p.x)+' '+f(p.y)).join(' ');
  g+=`<path class="trend-area" d="${d} L${f(pts[n-1].x)} ${f(base)} L${f(pts[0].x)} ${f(base)} Z" fill="url(#nitramTrendFill)"/><path class="trend-line" pathLength="1" d="${d}"/>`}
 data.list.forEach((b,i)=>{
  const p=pts[i],zero=!(b.value>0),r=(zero?(dense?2.2:3.6):(dense?3.6:5))+(i===best?1.5:0),delay=(.15+.75*i/Math.max(1,n-1)).toFixed(2);
  g+=`<g class="trend-g"><rect x="${f(L+i*slot)}" y="${T}" width="${f(slot)}" height="${ph}" fill="#000" fill-opacity="0"/><line class="trend-guide" x1="${f(p.x)}" y1="${T}" x2="${f(p.x)}" y2="${f(base)}"/>`
   +`<circle class="trend-pt${zero?' zero':''}${i===best?' best':''}" data-i="${i}" data-v="${zero?0:b.value}" data-n="${b.count}" cx="${f(p.x)}" cy="${f(p.y)}" r="${r}" style="animation-delay:${delay}s"/>`
   +`<title>${escapeScanHtml(b.full)}: ${escapeScanHtml(money(b.value))} · ${b.count} sale${b.count===1?'':'s'}</title></g>`;
  if(n<=14&&!zero)g+=`<text class="trend-val" style="animation-delay:${(+delay+.12).toFixed(2)}s" x="${f(p.x)}" y="${f(p.y-r-5)}" text-anchor="middle" font-size="10" font-weight="700" fill="#172033" stroke="#fff" stroke-width="3" paint-order="stroke" stroke-linejoin="round">${nitramTrendShort(b.value)}</text>`;
  if(i%every===0)g+=`<text x="${f(p.x)}" y="${H-14}" text-anchor="middle" font-size="10" fill="#667085">${escapeScanHtml(b.label)}</text>`;
 });
 if(!(data.total>0))g+=`<text x="${f(L+pw/2)}" y="${f(T+ph/2)}" text-anchor="middle" font-size="13" fill="#667085">No sales in this period</text>`;
 return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeScanHtml(label)}">${g}</svg>`;
}
// The inside of the Sales Trend card: heading with the dropdown, the chart, and four figures under it.
function nitramTrendCardBody(sales,saleDate,saleValue){
 const mode=nitramTrendModes.some(m=>m[0]===window.dashTrend)?window.dashTrend:'7d',data=nitramTrendData(mode,sales,saleDate,saleValue,new Date());
 const name=(nitramTrendModes.find(m=>m[0]===mode)||[])[1]||'',per=data.unit,best=data.total>0?data.list.reduce((a,b)=>b.value>a.value?b:a):null;
 const change=data.prev>0?(data.total-data.prev)/data.prev*100:null,changeText=change===null?'No earlier sales to compare with':(change>=0?'+':'')+change.toFixed(1)+'% vs '+data.prevLabel;
 return `<div class=dash-panel-head><h3>Sales Trend</h3><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end"><span class=pill>Sales (KES)</span><select id="dashTrend" aria-label="Sales trend period" style="padding:6px 8px;border-radius:8px;border:1px solid #d0d5dd;font-size:12px;font-weight:700" onchange="window.dashTrend=this.value;render('dashboard')">${nitramTrendModes.map(m=>`<option value="${m[0]}" ${m[0]===mode?'selected':''}>${m[1]}</option>`).join('')}</select></div></div>`
  +`<div class=trend-chart id="dashTrendChart">${nitramTrendSvg(data,'Sales trend, '+name+': total '+money(data.total))}</div>`
  +`<div class=trend-foot style="display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px;align-items:start;padding-top:8px"><span>Total<br><b id="trendTotal">${money(data.total)}</b></span><span>Average per ${per}<br><b id="trendAvg">${money(data.average)}</b></span><span>Best ${per}<br><b id="trendBest">${best?escapeScanHtml(best.full)+' · '+money(best.value):'—'}</b></span><span>Compared with earlier<br><b id="trendChange">${escapeScanHtml(changeText)}</b></span></div>`;
}
