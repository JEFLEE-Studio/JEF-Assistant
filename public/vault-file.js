import {noteBodyText} from './vault-note-document.js';
const magic='JEF-PRIVATE-VAULT:1\n';
export function encodeJef(backup){return new TextEncoder().encode(magic+JSON.stringify({format:'jef-private-file',version:1,vault:backup}));}
export function decodeJef(bytes){
 if(bytes.byteLength>34*1024*1024)throw Error('.JEF文件不能超过34MB');
 let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw Error('.JEF文件编码损坏');}if(!text.startsWith(magic))throw Error('不是有效的.JEF加密备份文件');
 let data;try{data=JSON.parse(text.slice(magic.length));}catch{throw Error('.JEF文件内容损坏');}
 if(data.format!=='jef-private-file'||data.version!==1||data.vault?.format!=='jef-private-vault'||data.vault.version!==1)throw Error('.JEF版本或格式不受支持');return data.vault;
}
export function vaultPlainText(items){
 const dates=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
 const names={account:'账户密码',tax:'公司税务',note:'私密文本',github:'GitHub 项目'},keys={company:'公司抬头',taxId:'税号',username:'账号 / 用户名',secret:'密码',url:'网址',tags:'标签'};
 return '\uFEFFJEF Assistant 私密资料明文导出\r\n注意：本文件未加密，可能包含账号密码。截图请另存.JEF加密备份。\r\n\r\n'+items.map((item,index)=>{
  const lines=['═'.repeat(36),`${index+1}. ${item.title}`,`资料类型：${names[item.kind]||item.kind}`,`置顶：${item.pinned?'是':'否'}`];
  for(const key of ['createdAt','updatedAt'])if(Number.isFinite(item[key]))lines.push((key==='createdAt'?'创建时间：':'更新时间：')+dates.format(new Date(item[key]))+'（北京时间）');
  for(const [key,label]of Object.entries(keys))if(item[key])lines.push((item.kind==='github'&&key==='url'?'开源链接':label)+'：'+item[key]);
  lines.push(item.kind==='github'?'项目简介：':'正文 / 备注：',noteBodyText(item.body));if(item.images?.length)lines.push(`截图：${item.images.length}张（图片保存在.JEF加密备份中）`);return lines.join('\r\n');
 }).join('\r\n\r\n\r\n')+'\r\n';
}
