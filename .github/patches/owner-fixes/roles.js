function nitramAllowedPages(){return (ROLE_PAGES[S.activeRole]||ROLE_PAGES.Cashier).filter(p=>p!=='supplier'||S.activeRole==='Owner')}
function nitramHomePage(){const allowed=nitramAllowedPages();return ['sale','dispatch'].find(p=>allowed.includes(p))||allowed[0]}
function nitramPageForTab(title){return ({'New Sale':'sale','Held Sales':'held','Sales History':'sales','Products':'products','Stock':'stock','Dispatch':'dispatch','Supplier':'supplier','Expenses':'expenses','Dashboard':'dashboard','Shifts':'shifts','Settings':'settings'})[title]}
function nitramMarkActiveTab(page){document.querySelectorAll('.nav button').forEach(b=>b.classList.toggle('active',nitramPageForTab(b.title)===page))}
function applyRoleNavigation(){
 const allowed=nitramAllowedPages();
 document.querySelectorAll('.nav button').forEach(btn=>{btn.style.display=allowed.includes(nitramPageForTab(btn.title))?'':'none'});
 // Roles without checkout do not get the sale scanning box at the top.
 const scanBox=document.querySelector('.top .search');if(scanBox)scanBox.style.visibility=allowed.includes('sale')?'':'hidden';
}
