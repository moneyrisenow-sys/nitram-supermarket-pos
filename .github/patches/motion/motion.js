// ===== Motion (added by the motion patch) =====
// Animations played right after a page has been drawn. They use the browser's own animation engine on elements that are
// already on screen, never change what is shown or how anything behaves, and finish within about a second. They are ON by
// default whatever Windows says (many shop computers have Windows' "Animation effects" switched off, which used to hide
// everything). Settings > Store preferences > Animations can turn them Off, or make them Follow the Windows setting. Any
// problem in here is swallowed so that it can never get in the way of a sale.
const nitramMotionState={page:null,cart:null,total:null};
function nitramMotionMode(){const m=typeof S==='object'&&S?S.animations:'';return m==='off'||m==='follow'?m:'on'}
function nitramApplyMotionMode(){try{document.documentElement.setAttribute('data-motion',nitramMotionMode())}catch(e){}}
function nitramMotionCalm(){
 try{
  if(typeof Element.prototype.animate!=='function')return true;
  const mode=nitramMotionMode();
  if(mode==='off')return true;
  if(mode==='follow')return !!(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  return false;
 }catch(e){return true}
}
function setAnimationMode(mode){
 if(!['on','follow','off'].includes(mode))return;
 S.animations=mode;nitramApplyMotionMode();save();render('settings');
 toast(mode==='on'?'Animations are on':mode==='off'?'Animations are off':'Animations follow the Windows setting');
}
// A number on a card counts up to its value. The real text is never changed: the counting is drawn by the stylesheet (::after)
// over the real text, so copying, reading the screen and every calculation see the true figure from the first moment.
function nitramMotionCount(el,delay){
 const m=el.textContent.trim().match(/^([^\d-]*)(-?\d[\d,]*(?:\.\d+)?)([^\d]*)$/);if(!m)return;
 const target=Number(m[2].replace(/,/g,''));if(!Number.isFinite(target)||target===0)return;
 const dec=(m[2].split('.')[1]||'').length,fmt=v=>m[1]+v.toLocaleString('en-US',{minimumFractionDigits:dec,maximumFractionDigits:dec})+m[3];
 const begin=performance.now()+delay,total=950;
 el.style.setProperty('--nm-color',getComputedStyle(el).color);el.dataset.count=fmt(0);el.classList.add('nm-counting');
 const tick=now=>{
  if(!el.isConnected)return;
  const t=Math.min(1,Math.max(0,(now-begin)/total));el.dataset.count=fmt(target*(1-Math.pow(1-t,4)));
  if(t<1)requestAnimationFrame(tick);else{el.classList.remove('nm-counting');delete el.dataset.count;el.style.removeProperty('--nm-color')}
 };
 requestAnimationFrame(tick);
}
// When you move to another page its blocks rise in one after another, the cards pop in with their numbers counting up,
// and the first rows of each table slide in.
function nitramMotionEnter(page){
 const ease='cubic-bezier(.2,.8,.2,1)',rise=[{opacity:0,transform:'translateY(22px)'},{opacity:1,transform:'none'}],pop=[{opacity:0,transform:'translateY(18px) scale(.92)'},{opacity:1,transform:'none'}],slide=[{opacity:0,transform:'translateX(-18px)'},{opacity:1,transform:'none'}];
 [...page.children].forEach((el,i)=>{
  if(el.classList.contains('cards')||el.classList.contains('dash-metrics'))[...el.children].forEach((c,k)=>{
   const delay=70+Math.min(k,7)*75;c.animate(pop,{duration:620,delay,easing:ease,fill:'backwards'});
   c.querySelectorAll('.metric').forEach(m=>nitramMotionCount(m,delay+120));
  });
  else el.animate(rise,{duration:560,delay:Math.min(i,5)*75,easing:ease,fill:'backwards'});
 });
 page.querySelectorAll('tbody').forEach(body=>[...body.rows].slice(0,14).forEach((tr,i)=>tr.animate(slide,{duration:420,delay:260+i*35,easing:ease,fill:'backwards'})));
}
// Called by render() after it has put a page on screen. Moving to another page plays the entrance once; a re-draw of the
// same page (a cart tap, a typed quantity) does not replay it. In the cart, a new item slides in, a changed line is
// highlighted, and the total gives a small bump when its value changed.
function nitramMotionAfterRender(page,p){
 try{
  nitramApplyMotionMode();
  const st=nitramMotionState,calm=nitramMotionCalm(),changed=st.page!==p;
  st.page=p;
  if(changed&&!calm)nitramMotionEnter(page);
  if(p==='sale'){
   const cart=S.cart||[],now=new Map(cart.map(x=>[String(x.id),Number(x.qty)])),big=page.querySelector('.totalbox .big'),text=big?big.textContent:null;
   if(!calm&&!changed&&st.cart){
    page.querySelectorAll('.sale-table tbody tr').forEach((tr,i)=>{
     const item=cart[cart.length-1-i];if(!item)return;
     const was=st.cart.get(String(item.id));
     if(was===undefined)tr.animate([{opacity:0,transform:'translateX(34px)'},{opacity:1,transform:'none'}],{duration:420,easing:'cubic-bezier(.2,.9,.3,1.1)'});
     if(was!==Number(item.qty))tr.querySelectorAll('td').forEach(td=>td.animate([{backgroundColor:'rgba(134,239,172,.6)'},{backgroundColor:'rgba(134,239,172,0)'}],{duration:1200,easing:'ease-out'}));
    });
    if(big&&st.total!==null&&st.total!==text)big.animate([{transform:'scale(1)',transformOrigin:'right center'},{transform:'scale(1.14)',transformOrigin:'right center'},{transform:'scale(1)',transformOrigin:'right center'}],{duration:420,easing:'cubic-bezier(.3,1.4,.5,1)'});
   }
   st.cart=now;st.total=text;
  }
 }catch(e){}
}
