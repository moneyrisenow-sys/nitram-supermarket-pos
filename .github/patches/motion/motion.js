// ===== Motion (added by the motion patch) =====
// Quiet animations played right after a page has been drawn. They use the browser's own animation engine on
// elements that are already on screen, never change what is shown or how anything behaves, finish within about a
// second, and are skipped when the computer asks for reduced motion. Any problem in here is swallowed so that it can
// never get in the way of a sale.
const nitramMotionState={page:null,cart:null,total:null};
function nitramMotionCalm(){try{return !!(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches)||typeof Element.prototype.animate!=='function'}catch(e){return true}}
// When you move to another page its blocks rise in one after another, and the cards pop in.
function nitramMotionEnter(page){
 const ease='cubic-bezier(.2,.8,.2,1)',rise=[{opacity:0,transform:'translateY(14px)'},{opacity:1,transform:'none'}],pop=[{opacity:0,transform:'translateY(10px) scale(.96)'},{opacity:1,transform:'none'}];
 [...page.children].forEach((el,i)=>{
  if(el.classList.contains('cards')||el.classList.contains('dash-metrics'))[...el.children].forEach((c,k)=>c.animate(pop,{duration:480,delay:60+Math.min(k,6)*55,easing:ease,fill:'backwards'}));
  else el.animate(rise,{duration:440,delay:Math.min(i,4)*55,easing:ease,fill:'backwards'});
 });
}
// Called by render() after it has put a page on screen. Moving to another page plays the entrance once; a re-draw of the
// same page (a cart tap, a typed quantity) does not replay it, it only highlights the cart line that changed and gives the
// total a small bump when its value changed.
function nitramMotionAfterRender(page,p){
 try{
  const st=nitramMotionState,calm=nitramMotionCalm(),changed=st.page!==p;
  st.page=p;
  if(changed&&!calm)nitramMotionEnter(page);
  if(p==='sale'){
   const cart=S.cart||[],now=new Map(cart.map(x=>[String(x.id),Number(x.qty)])),big=page.querySelector('.totalbox .big'),text=big?big.textContent:null;
   if(!calm&&!changed&&st.cart){
    page.querySelectorAll('.sale-table tbody tr').forEach((tr,i)=>{const item=cart[cart.length-1-i];if(!item)return;if(st.cart.get(String(item.id))!==Number(item.qty))tr.querySelectorAll('td').forEach(td=>td.animate([{backgroundColor:'rgba(134,239,172,.55)'},{backgroundColor:'rgba(134,239,172,0)'}],{duration:1100,easing:'ease-out'}))});
    if(big&&st.total!==null&&st.total!==text)big.animate([{transform:'scale(1)',transformOrigin:'right center'},{transform:'scale(1.09)',transformOrigin:'right center'},{transform:'scale(1)',transformOrigin:'right center'}],{duration:340,easing:'cubic-bezier(.3,1.4,.5,1)'});
   }
   st.cart=now;st.total=text;
  }
 }catch(e){}
}
