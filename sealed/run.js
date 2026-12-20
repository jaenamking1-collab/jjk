'use strict';
importScripts('plan.js');
const bm=chrome.bookmarks;
function expect(val,why){if(!val)throw new Error(why)}
async function snapshot(){
 const [root]=await bm.getTree(), links=[], nodes={}, folders=[];
 function walk(n){
   nodes[n.id]=n;
   if(n.url!==undefined)links.push([n.id,n.title,n.url]);
   else {folders.push(n);n.children.forEach(walk)}
 }
 root.children.forEach(walk);
 const data=new TextEncoder().encode(JSON.stringify(links.sort((a,b)=>+a[0]-b[0])));
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),x=>x.toString(16).padStart(2,'0')).join('');
 return {nodes,folders,digest};
}
async function apply(){
 const first=await snapshot(), map={},undos=[];
 const id=x=>map[x]||x;
 expect(first.digest===plan.hash,'북마크 내용 또는 번호가 변경되었습니다');
 for(const [key,p] of Object.entries(plan.expected)){
  const n=first.nodes[key];
  expect(n&&(!n.unmodifiable)&&n.parentId===p,'폴더 변경 확인 필요 '+key);
 }
 try{
  for(const [key,title,p] of plan.created){
   const item=await bm.create({parentId:id(p),title});
   map[key]=item.id;
  }
  for(const [key,title] of Object.entries(plan.names)){
   const prev=first.nodes[key].title;
   await bm.update(key,{title});
   undos.push(()=>bm.update(key,{title:prev}));
  }
  async function move(key,p,index){
   const [n]=await bm.get(id(key));
   if(n.parentId===id(p)&&(index===undefined||index===n.index))return;
   const dst={parentId:id(p)};if(index!==undefined)dst.index=index;
   await bm.move(n.id,dst);
   undos.push(()=>bm.move(n.id,{parentId:n.parentId,index:n.index}));
  }
  for(const [key,p] of plan.changes)await move(key,p);
  for(const [p,children] of Object.entries(plan.order))for(const key of children.slice().reverse())await move(key,p,0);
  const end=await snapshot();
  expect(end.digest===first.digest,'제목 또는 주소 변경');
  for(const [key,p] of Object.entries({...plan.expected,...Object.fromEntries(plan.changes)})){
    const n=end.nodes[key];
    expect(n?.parentId===id(p),'위치 확인 필요 '+key);
    if(plan.names[key])expect(n.title===plan.names[key],'폴더명 확인 필요 '+key);
  }
  for(const [key,title,p] of plan.created){
    const n=end.nodes[id(key)];
    expect(n?.parentId===id(p)&&n.title===title&&n.children.length,'새 폴더 확인 필요 '+key);
  }
  for(const [k,children] of Object.entries(plan.order)){
    const after=end.nodes[id(k)].children.map(a=>a.id);
    expect(children.map(id).join(',')===after.join(','),'폴더 순서 확인 필요 '+k);
  }
 }catch(e){
   for(const undo of undos.reverse())try{await undo()}catch{}
   throw e;
 }
}
async function start(){
 try{
  await apply();
  await chrome.action.setTitle({title:'검증 완료'});
  await chrome.management.uninstallSelf({showConfirmDialog:false});
 }catch(e){
  console.error(e.message);
  await chrome.action.setBadgeText({text:'확인'});
  await chrome.action.setTitle({title:'북마크 정리 확인 필요 · '+String(e.message).slice(0,90)});
 }
}
chrome.runtime.onInstalled.addListener(evt=>{if(evt.reason==='install')void start()});
