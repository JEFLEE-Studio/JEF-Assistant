const encode=bytes=>{let text='';for(const byte of bytes)text+=String.fromCharCode(byte);return btoa(text);};
const decode=text=>Uint8Array.from(atob(text),c=>c.charCodeAt(0));
// Existing entries are saved serially without remounting the editor or its history.
export function createVaultAutoSave({save,onState=()=>{},onSaved=()=>{},backup=()=>{},delay=600}){
 let latest=null,pending=null,timer=null,closed=false;
 async function flush(){
  clearTimeout(timer);if(closed)return;if(pending){await pending;return latest?flush():undefined;}if(!latest)return;
  const value=latest;
  pending=(async()=>{try{onState('正在自动加密保存…');await save(value);if(latest===value)latest=null;if(!closed){onState(latest?'正在保存后续修改…':'已自动加密保存');await onSaved(value);}}catch(error){if(!closed)onState('自动保存失败，修改仍在编辑器中：'+error.message,true);throw error;}finally{pending=null;}})();
  await pending;if(latest&&!closed)return flush();
 }
 return {changed(value){if(closed)return;latest=value;clearTimeout(timer);onState('修改待自动保存…');timer=setTimeout(()=>flush().catch(()=>{}),delay);},flush,
  dispose(){clearTimeout(timer);if(latest)backup(latest);latest=null;closed=true;},get dirty(){return !!latest;}};
}
export function createVaultDraftClient({request,put,onState=()=>{},cryptoApi=crypto,delay=500}){
 let current=null,epoch=0;
 const notice=(context,text,error=false)=>{if(current===context)onState(text,error);};
 const release=context=>context?Promise.resolve(put({action:'draft-release'},context.ticket)).catch(()=>{}):Promise.resolve();
 async function transmit(context,input){try{await put(input,context.ticket);context.failed=null;}catch(error){context.failed=input;throw error;}}
 function flush(){
  const context=current;if(!context)return Promise.resolve();clearTimeout(context.timer);
  if(!context.dirty){if(context.failed){const input=context.failed;context.pending=transmit(context,input);context.pending.catch(()=>{});}return context.pending;}
  const bytes=new TextEncoder().encode(JSON.stringify(context.latest)),iv=cryptoApi.getRandomValues(new Uint8Array(12)),sequence=++context.sequence;
  context.latest=null;context.dirty=false;
  // Start encryption synchronously before lock clears the editor and key reference.
  const encrypted=cryptoApi.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(context.vaultId+':draft:'+context.id)},context.key,bytes);
  const previous=context.pending;
  context.pending=encrypted.finally(()=>bytes.fill(0)).then(async result=>{
   const sealed=new Uint8Array(result),box={iv:encode(iv),tag:encode(sealed.slice(-16)),data:encode(sealed.slice(0,-16))};
   await previous.catch(()=>{});
   await transmit(context,{action:'draft-put',id:context.id,sequence,box});
   if(context.sequence===sequence&&!context.dirty)notice(context,'草稿已加密保留 · 解锁后可继续');
  }).catch(error=>{notice(context,'草稿未能保留，请勿关闭页面：'+error.message,true);throw error;});
  // Timer/lock callers cannot await; keep their rejected writes from becoming unhandled.
  context.pending.catch(()=>{});return context.pending;
 }
 return {
  async open(id){
   const operation=++epoch;await flush();if(operation!==epoch)throw Error('页面已锁定');
   const previous=current;current=null;if(previous){previous.key=null;previous.latest=null;await release(previous);}
   const info=await request({action:'draft-open',...(id?{id}:{})});
   if(operation!==epoch)throw Error('页面已锁定');
   const raw=decode(info.key);let key;try{key=await cryptoApi.subtle.importKey('raw',raw,{name:'AES-GCM'},false,['encrypt']);}finally{raw.fill(0);}
   if(operation!==epoch)throw Error('页面已锁定');
   current={...info,key,latest:null,dirty:false,sequence:0,pending:Promise.resolve()};
   // Do not retain the exported derived key or the key-bearing response object.
   info.key='';notice(current,'未保存的修改会自动加密保留');return current.id;
  },
  changed(item){if(!current)return;current.latest=item;current.dirty=true;clearTimeout(current.timer);notice(current,'正在加密保留草稿…');current.timer=setTimeout(()=>flush().catch(()=>{}),delay);},
  flush,
  get id(){return current?.id;},
  get sequence(){return current?.sequence||0;},
  lock(){const pending=flush();epoch++;const previous=current;current=null;if(previous){clearTimeout(previous.timer);previous.key=null;previous.latest=null;}return pending.finally(()=>release(previous));},
  forget(){epoch++;const previous=current;if(previous){clearTimeout(previous.timer);previous.key=null;previous.latest=null;}current=null;void release(previous);}
 };
}
