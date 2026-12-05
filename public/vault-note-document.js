import {vaultBodyLines,vaultInlineTokens} from './vault-note-format.js';
export const NOTE_PREFIX='\u001eJEF-NOTE:1\n',NOTE_MAX_SOURCE=250000,NOTE_MAX_TEXT=50000;
export function noteUrl(value){try{if(typeof value!=='string'||value.length>8192)return null;const url=new URL(value);return ['http:','https:'].includes(url.protocol)&&url.hostname&&!url.username&&!url.password?url.href:null;}catch{return null;}}
export function normalizeNoteDocument(doc){
 let count=0,characters=0;
 function visit(node,depth=0){
  if(!node||typeof node!=='object'||depth>16||++count>12000)throw Error('正文排版过于复杂');
  const type=node.type,allowed=['doc','paragraph','text','hardBreak','horizontalRule','bulletList','orderedList','listItem','taskList','taskItem'];if(!allowed.includes(type))throw Error('正文含不支持的排版');
  if(type==='text'){
   if(typeof node.text!=='string'||(characters+=node.text.length)>NOTE_MAX_TEXT)throw Error('正文最多50000字符');const result={type,text:node.text};
   if(node.marks!==undefined&&(!Array.isArray(node.marks)||node.marks.length>3))throw Error('正文格式无效');const marks=[];const seen=new Set();for(const mark of node.marks||[]){if(seen.has(mark?.type))throw Error('正文格式无效');seen.add(mark?.type);if(mark?.type==='bold')marks.push({type:'bold'});else if(mark.type==='textStyle'&&/^#[0-9a-f]{6}$/i.test(mark.attrs?.color))marks.push({type:'textStyle',attrs:{color:mark.attrs.color}});else if(mark.type==='link'){const href=noteUrl(mark.attrs?.href);if(!href)throw Error('链接仅支持不含账号密码的HTTP或HTTPS地址');marks.push({type:'link',attrs:{href}});}else throw Error('正文格式无效');}if(marks.length)result.marks=marks;return result;
  }
  if(type==='hardBreak'||type==='horizontalRule')return {type};
  if(node.content!==undefined&&!Array.isArray(node.content))throw Error('正文内容格式无效');const content=(node.content||[]).map(n=>visit(n,depth+1));
  const valid=type==='doc'?['paragraph','horizontalRule','bulletList','orderedList','taskList']:type==='paragraph'?['text','hardBreak']:type==='taskList'?['taskItem']:['bulletList','orderedList'].includes(type)?['listItem']:['paragraph','horizontalRule','bulletList','orderedList','taskList'];
  if(content.some(n=>!valid.includes(n.type)))throw Error('正文层级格式无效');
  if(['listItem','taskItem'].includes(type)&&content[0]?.type!=='paragraph')throw Error('列表条目缺少正文');
  if(['bulletList','orderedList','taskList'].includes(type)&&!content.length)throw Error('列表不能为空');
  const result={type,content};if(type==='orderedList'){const start=node.attrs?.start??1;if(!Number.isSafeInteger(start)||start<1||start>1000000)throw Error('数字序号无效');result.attrs={start};}if(type==='taskItem')result.attrs={checked:node.attrs?.checked===true};return result;
 }
 const result=visit(doc);if(result.type!=='doc')throw Error('正文格式无效');if(!result.content.length)result.content=[{type:'paragraph',content:[]}];return result;
}
function legacyText(tokens,marks=[]){return tokens.flatMap(part=>{
 if(part.type==='bold')return legacyText(part.children,[...marks,{type:'bold'}]);if(part.type==='color')return legacyText(part.children,[...marks,{type:'textStyle',attrs:{color:part.color}}]);
 const text=part.text;if(!text)return [];const validHref=part.type==='link'?noteUrl(part.href):null;return [{type:'text',text,...(marks.length||validHref?{marks:[...marks,...(validHref?[{type:'link',attrs:{href:validHref}}]:[])]}:{})}];
});}
export function parseNoteBody(body=''){
 if(typeof body!=='string')throw Error('正文格式无效');if(body.startsWith(NOTE_PREFIX)){if(body.length>NOTE_MAX_SOURCE)throw Error('正文排版数据过大');let doc;try{doc=JSON.parse(body.slice(NOTE_PREFIX.length));}catch{throw Error('正文排版数据损坏，原资料已保留');}return normalizeNoteDocument(doc);}
 const content=[];let list=null;
 for(const line of vaultBodyLines(body)){const paragraph={type:'paragraph',content:legacyText(vaultInlineTokens(line.text))};if(line.kind==='text'){content.push(paragraph);list=null;continue;}const type=line.kind==='check'?'taskList':line.kind==='number'?'orderedList':'bulletList';if(!list||list.type!==type){list={type,content:[],...(type==='orderedList'?{attrs:{start:Number(line.number)||1}}:{})};content.push(list);}list.content.push({type:type==='taskList'?'taskItem':'listItem',...(type==='taskList'?{attrs:{checked:line.checked}}:{}),content:[paragraph]});}
 return normalizeNoteDocument({type:'doc',content});
}
export function encodeNoteDocument(doc){const normalized=normalizeNoteDocument(doc),body=NOTE_PREFIX+JSON.stringify(normalized);if(body.length>NOTE_MAX_SOURCE)throw Error('正文排版数据过大，请减少内容或拆分资料');return body;}
export function normalizeNoteBody(body){if(typeof body!=='string')throw Error('正文格式无效');if(body.startsWith(NOTE_PREFIX))return encodeNoteDocument(parseNoteBody(body));if(body.length>NOTE_MAX_TEXT)throw Error('正文最多50000字符');return body;}
export function noteBodyText(body){
 if(!String(body||'').startsWith(NOTE_PREFIX))return String(body||'');const doc=parseNoteBody(body);
 function inline(nodes){let result='',label='',href=null;const flush=()=>{if(label)result+=label+(href&&label!==href?'（'+href+'）':'');label='';};for(const n of nodes){if(n.type==='hardBreak'){flush();href=null;result+='\n';continue;}const next=n.marks?.find(m=>m.type==='link')?.attrs.href||null;if(next!==href){flush();href=next;}label+=n.text||'';}flush();return result;}
 function blocks(nodes,indent=''){return nodes.map(n=>{
  if(n.type==='paragraph')return indent+inline(n.content);
  if(n.type==='horizontalRule')return indent+'────────────';
  return n.content.map((item,index)=>{const marker=n.type==='taskList'?(item.attrs?.checked?'- [x] ':'- [ ] '):n.type==='orderedList'?String((n.attrs?.start||1)+index)+'. ':'→ ';return indent+marker+inline(item.content[0].content)+(item.content.length>1?'\n'+blocks(item.content.slice(1),indent+'  '):'');}).join('\n');
 }).join('\n');}return blocks(doc.content);
}
