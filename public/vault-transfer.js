import {encodeJef,decodeJef} from './vault-file.js';
export function createVaultTransfer({request,isUnlocked,getGeneration,message,onImported}){
 let dialog=null,working=false;
 function close(){if(dialog){for(const input of dialog.querySelectorAll('input'))input.value='';dialog.remove();dialog=null;}}
 const make=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
 function open(title){if(working)throw Error('请等待当前导入导出完成');close();const d=make('dialog');d.className='vault-transfer-dialog';d.append(make('h2',title));const status=make('p');status.className='vault-transfer-status';status.setAttribute('role','status');const cancel=make('button','关闭');cancel.type='button';cancel.onclick=close;d.append(status,cancel);d.addEventListener('cancel',event=>{if(working)event.preventDefault();else close();});document.body.append(d);dialog=d;return {d,status,cancel};}
 function guard(expected){if(!isUnlocked()||getGeneration()!==expected)throw Error('资料已锁定，本次操作已取消');}
 async function chooseDestination(name,type){
  if(window.showSaveFilePicker){const handle=await window.showSaveFilePicker({id:'jef-vault-export',suggestedName:name,types:[{description:type==='jef'?'JEF加密资料':'TXT明文资料',accept:{[type==='jef'?'application/octet-stream':'text/plain']:[type==='jef'?'.JEF':'.txt']}}]});return handle;}
  if(!confirm('当前浏览器不支持直接选择保存位置，将使用浏览器下载设置。请确保下载时询问保存位置，或保存后移动到你指定的文件夹。是否继续？'))throw new DOMException('Cancelled','AbortError');return null;
 }
 async function writeDestination(handle,bytes,name,type,expected){
  guard(expected);if(handle){const writer=await handle.createWritable();try{guard(expected);await writer.write(bytes);guard(expected);await writer.close();}catch(error){await writer.abort().catch(()=>{});throw error;}}
  else{const url=URL.createObjectURL(new Blob([bytes],{type}));try{guard(expected);const a=make('a');a.href=url;a.download=name;a.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}}
 }
 function busy(ui,value,text){working=value;for(const n of ui.d.querySelectorAll('button,input'))n.disabled=value;ui.status.textContent=text;ui.status.classList.toggle('is-busy',value);}
 function showExport(){
  const ui=open('导出私密文本'),hint=make('p','导出全部已保存资料，保留类型、字段和置顶。未保存草稿请先保存；.JEF同时保留截图，TXT仅包含文字。'),jef=make('button','导出 .JEF（加密）'),warning=make('label'),ack=make('input'),txt=make('button','导出 TXT（明文）');
  jef.type=txt.type='button';jef.className='vault-primary';ack.type='checkbox';warning.className='vault-transfer-warning';warning.append(ack,make('span','我知道TXT未加密，包含账号和密码，需自行妥善保管。'));txt.disabled=true;ack.onchange=()=>txt.disabled=!ack.checked;ui.d.insertBefore(hint,ui.status);ui.d.insertBefore(jef,ui.status);ui.d.insertBefore(warning,ui.status);ui.d.insertBefore(txt,ui.status);ui.status.textContent='.JEF需要导出时的主密码才能恢复，请另存一份备份。';
  const run=async type=>{if(working)return;const expected=getGeneration(),name='JEF-private-'+new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())+(type==='jef'?'.JEF':'.txt');let handle;try{
   guard(expected);const choosing=chooseDestination(name,type);busy(ui,true,'请选择保存位置…');handle=await choosing;guard(expected);busy(ui,true,type==='jef'?'正在生成加密备份…':'正在整理明文文本…');
   const result=await request({action:type==='jef'?'export-jef':'export-txt'});guard(expected);const bytes=type==='jef'?encodeJef(result.backup):result.text;
   await writeDestination(handle,bytes,name,type==='jef'?'application/octet-stream':'text/plain;charset=utf-8',expected);guard(expected);busy(ui,false,'已导出 '+result.count+' 条资料。');txt.disabled=!ack.checked;message(type==='jef'?'已导出.JEF加密备份，请保管导出时的主密码。':'已导出TXT明文，请妥善保管，文件不受私密锁保护。');
  }catch(error){busy(ui,false,error.name==='AbortError'?'已取消导出。':error.message);txt.disabled=!ack.checked;}finally{working=false;}};
  jef.onclick=()=>run('jef');txt.onclick=()=>run('txt');ui.d.showModal();
 }
 async function showImport(file){
  if(!file.name.toLowerCase().endsWith('.jef'))throw Error('请选择.JEF加密备份文件');if(file.size>34*1024*1024)throw Error('.JEF文件不能超过34MB');
  const expected=getGeneration(),backup=decodeJef(new Uint8Array(await file.arrayBuffer()));guard(expected);
  const ui=open('导入 .JEF 加密资料'),hint=make('p','合并到当前资料库，完全相同的资料自动跳过。同名但内容不同的资料分别保留，不覆盖现有资料或工具密钥。'),label=make('label','备份文件对应的主密码'),password=make('input'),submit=make('button','验证并导入全部资料');password.type='password';password.autocomplete='off';password.minLength=6;password.required=true;submit.type='button';submit.className='vault-primary';label.append(password);ui.d.insertBefore(hint,ui.status);ui.d.insertBefore(label,ui.status);ui.d.insertBefore(submit,ui.status);ui.status.textContent=file.name;
  submit.onclick=async()=>{if(working||!password.reportValidity())return;const value=password.value;password.value='';busy(ui,true,'正在验证密码并合并加密资料…');try{guard(expected);const result=await request({action:'import-jef',backup,password:value});guard(expected);close();working=false;await onImported(result);message('导入完成：新增 '+result.imported+' 条，跳过重复 '+result.skipped+' 条。');}catch(error){busy(ui,false,error.message);}finally{working=false;}};ui.d.showModal();password.focus();
 }
 return {showExport,showImport,close};
}
