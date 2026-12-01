function filterHeldSalesDom(value){
 const query=String(value||'').trim().toLowerCase();
 const cards=[...document.querySelectorAll('#page [data-held-search]')];
 let shown=0;
 cards.forEach(card=>{const match=!query||card.getAttribute('data-held-search').includes(query);card.style.display=match?'':'none';if(match)shown++});
 const none=document.getElementById('heldNoMatch');if(none)none.style.display=cards.length&&!shown?'':'none';
}
function searchHeldSales(value){
 // Only show or hide the cards already on screen. Redrawing the page here selected the typed
 // text, so the next letter replaced everything typed before it.
 window.heldCustomerQuery=String(value||'');
 filterHeldSalesDom(window.heldCustomerQuery);
}
