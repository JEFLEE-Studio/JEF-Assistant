export function vaultLinkParts(text){
 text=String(text||'');const parts=[];let cursor=0;for(const match of text.matchAll(/(?:https?:\/\/|\bwww\.)[^\s<>"'`\u0000-\u001f\u007f\u3000-\u303f\uff00-\uffef]+/gi)){
  let value=match[0].replace(/[.,;:!?]+$/g,'');for(const [open,close]of [['(',')'],['[',']'],['{','}']])while(value.endsWith(close)&&value.split(close).length>value.split(open).length)value=value.slice(0,-1);
  try{const url=new URL(/^www\./i.test(value)?'https://'+value:value);if(!['http:','https:'].includes(url.protocol)||!url.hostname||url.username||url.password)continue;if(match.index>cursor)parts.push({type:'text',text:text.slice(cursor,match.index)});parts.push({type:'link',text:value,href:url.href});cursor=match.index+value.length;}catch{}
 }if(cursor<text.length)parts.push({type:'text',text:text.slice(cursor)});return parts;
}
export function vaultLinks(text){
 const found=new Map();for(const part of vaultLinkParts(text))if(part.type==='link'){const label=part.text.replace(/^https?:\/\//i,'');found.set(part.href,{href:part.href,label:label.length>64?label.slice(0,60)+'…':label});}return [...found.values()];
}

const listPrefix=/^(\s*)(?:- \[([ xX])\] ?|([→➜•*-]) +|(\d{1,6})[.)] +)/;
export function vaultBodyLines(text){
 const pieces=String(text).split(/(\r\n|\n|\r)/),lines=[];let offset=0;
 for(let i=0;i<pieces.length;i+=2){const raw=pieces[i],match=listPrefix.exec(raw),prefix=match?.[0]||'',kind=match?.[2]!==undefined?'check':match?.[4]?'number':match?.[3]?'arrow':'text';lines.push({raw,text:raw.slice(prefix.length),prefix,kind,indent:match?.[1]||'',number:match?.[4],checked:/[xX]/.test(match?.[2]||''),checkIndex:kind==='check'?offset+prefix.indexOf('[')+1:null,offset,ending:pieces[i+1]||''});offset+=raw.length+(pieces[i+1]?.length||0);}return lines;
}
export function vaultInlineTokens(text,depth=0){
 if(depth>=6)return vaultLinkParts(text);const tokens=[];let cursor=0;
 for(const match of text.matchAll(/\*\*|\[color=(#[0-9a-fA-F]{6})\]/g)){
  if(match.index<cursor)continue;const begin=match.index+match[0].length;let closing=-1,after=-1;
  if(match[0]==='**'){closing=text.indexOf('**',begin);after=closing+2;}
  else{const tags=/\[color=#[0-9a-fA-F]{6}\]|\[\/color\]/g;tags.lastIndex=begin;let count=1,tag;while((tag=tags.exec(text))){count+=tag[0]==='[/color]'?-1:1;if(!count){closing=tag.index;after=tags.lastIndex;break;}}}
  if(closing<0||closing===begin)continue;
  if(match.index>cursor)tokens.push(...vaultLinkParts(text.slice(cursor,match.index)));
  const children=vaultInlineTokens(text.slice(begin,closing),depth+1);tokens.push(match[0]==='**'?{type:'bold',children}:{type:'color',color:match[1],children});cursor=after;
 }if(cursor<text.length)tokens.push(...vaultLinkParts(text.slice(cursor)));return tokens;
}
export function formatVaultSelection(text,start,end,action,color='#d9a441'){
 start=Math.max(0,Math.min(start,text.length));end=Math.max(start,Math.min(end,text.length));
 if(['check','arrow','number'].includes(action)){
  const from=(start>0?text.lastIndexOf('\n',start-1)+1:0),edge=end>start&&text[end-1]==='\n'?end-1:end,breakAt=text.indexOf('\n',edge),to=breakAt<0?text.length:breakAt;
  const content=text.slice(from,to).split('\n').map((line,index)=>{const ending=line.endsWith('\r')?'\r':'',raw=ending?line.slice(0,-1):line,match=listPrefix.exec(raw),indent=match?.[1]||raw.match(/^\s*/)[0],value=match?raw.slice(match[0].length):raw.slice(indent.length);return indent+(action==='check'?'- [ ] ':action==='arrow'?'→ ':String(index+1)+'. ')+value+ending;}).join('\n');
  return {text:text.slice(0,from)+content+text.slice(to),start:from+content.length,end:from+content.length};
 }
 if(action==='bold'&&text.slice(Math.max(0,start-2),start)==='**'&&text.slice(end,end+2)==='**'){start-=2;end+=2;}
 const colorBefore=text.slice(0,start).match(/\[color=#[0-9a-fA-F]{6}\]$/);if((action==='color'||action==='clearColor')&&colorBefore&&text.slice(end,end+8)==='[/color]'){start-=colorBefore[0].length;end+=8;}
 if(action!=='bold'&&action!=='color'&&action!=='clearColor')throw Error('不支持的文字格式');
 if(action==='color'&&!/^#[0-9a-fA-F]{6}$/.test(color))throw Error('请选择有效的文字颜色');
 if(action==='clearColor'&&start===end)return {text,start,end};
 const value=text.slice(start,end)||'重点文字',content=value.split(/(\r\n|\n|\r)/).map((line,index)=>{
  if(index%2||!line)return line;const match=listPrefix.exec(line),prefix=match?.[0]||'',plain=line.slice(prefix.length);
  if(action==='bold')return prefix+(plain.startsWith('**')&&plain.endsWith('**')?plain.slice(2,-2):'**'+plain+'**');
  const stripped=plain.replace(/\[color=#[0-9a-fA-F]{6}\]|\[\/color\]/g,'');return prefix+(action==='clearColor'?stripped:'[color='+color+']'+stripped+'[/color]');
 }).join('');const placeholder=start===end&&action!=='clearColor',offset=action==='bold'?2:('[color='+color+']').length;return {text:text.slice(0,start)+content+text.slice(end),start:placeholder?start+offset:start+content.length,end:placeholder?start+offset+value.length:start+content.length};
}
export function continueVaultList(text,start,end=start){
 if(start!==end)return null;const from=(start>0?text.lastIndexOf('\n',start-1)+1:0),raw=text.slice(from,start),match=listPrefix.exec(raw);if(!match)return null;
 if(!raw.slice(match[0].length).trim())return {text:text.slice(0,from)+text.slice(start),start:from,end:from};
 const prefix=match[1]+(match[2]!==undefined?'- [ ] ':match[4]?String(Number(match[4])+1)+'. ':'→ '),insert='\n'+prefix;return {text:text.slice(0,start)+insert+text.slice(end),start:start+insert.length,end:start+insert.length};
}
