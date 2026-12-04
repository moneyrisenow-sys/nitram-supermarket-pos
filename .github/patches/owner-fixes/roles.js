function nitramAllowedPages(){return (ROLE_PAGES[S.activeRole]||ROLE_PAGES.Cashier).filter(p=>p!=='supplier'||S.activeRole==='Owner')}
function nitramHomePage(){const allowed=nitramAllowedPages();return ['sale','dispatch'].find(p=>allowed.includes(p))||allowed[0]||'noaccess'}
function nitramNoAccess(){return '<div class="title"><div><h1>No screens assigned</h1><p>The '+escapeScanHtml(S.activeRole)+' role has no screens. Ask the Owner to change your role under Settings, Users &amp; Roles.</p></div></div>'}
function nitramRoleTabs(role){
 const names={sale:'New Sale',held:'Held Sales',sales:'Sales History',products:'Products',stock:'Stock',dispatch:'Dispatch',supplier:'Supplier',expenses:'Expenses',dashboard:'Dashboard',shifts:'Shifts',settings:'Settings'};
 return (ROLE_PAGES[role]||[]).map(p=>names[p]).join(', ')||'None';
}
function nitramPageForTab(title){return ({'New Sale':'sale','Held Sales':'held','Sales History':'sales','Products':'products','Stock':'stock','Dispatch':'dispatch','Supplier':'supplier','Expenses':'expenses','Dashboard':'dashboard','Shifts':'shifts','Settings':'settings'})[title]}
function nitramMarkActiveTab(page){document.querySelectorAll('.nav button').forEach(b=>b.classList.toggle('active',nitramPageForTab(b.title)===page))}
function applyRoleNavigation(){
 const allowed=nitramAllowedPages();
 document.querySelectorAll('.nav button').forEach(btn=>{btn.style.display=allowed.includes(nitramPageForTab(btn.title))?'':'none'});
 // Roles without checkout do not get the sale scanning box at the top.
 const scanBox=document.querySelector('.top .search');if(scanBox)scanBox.style.visibility=allowed.includes('sale')?'':'hidden';
}
