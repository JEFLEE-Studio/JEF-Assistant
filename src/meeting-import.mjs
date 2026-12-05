import {createHash} from 'node:crypto';
import https from 'node:https';import {lookup} from 'node:dns/promises';import net from 'node:net';
import {convert} from 'html-to-text';
const MAX=4*1024*1024;
const error=text=>new Error(text);
function publicAddress(address){if(net.isIPv4(address)){const [a,b]=address.split('.').map(Number);return !(a===0||a===10||a===127||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&b===168||a>=224||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19));}return net.isIPv6(address)&&!address.toLowerCase().startsWith('::')&&!/^(f[cd]|fe[89ab])/i.test(address);}
export async function readPublicMeetingUrl(value,{requester,redirects=0}={}){
 let url;try{url=new URL(value);}catch{throw error('请输入有效的公开会议纪要链接');}
 if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443'||['localhost','localhost.localdomain'].includes(url.hostname.toLowerCase()))throw error('会议链接只支持不含账号密码的公网HTTPS地址');
 if(requester)return requester(url.href);
 const host=url.hostname.replace(/^\[|\]$/g,''),addresses=await lookup(host,{all:true});if(!addresses.length||addresses.some(r=>!publicAddress(r.address)))throw error('不能从会议导入访问本机或内网地址，请选择本地文件');
 return new Promise((resolve,reject)=>{const req=https.get(url,{headers:{'User-Agent':'JEF-Assistant/meeting-import','Accept':'application/json,text/html,text/plain'},lookup:(name,options,callback)=>options.all?callback(null,[addresses[0]]):callback(null,addresses[0].address,addresses[0].family)},res=>{
  if([301,302,303,307,308].includes(res.statusCode)){res.resume();if(redirects>=3||!res.headers.location){reject(error('链接跳转过多，请导出纪要文件再导入'));return;}resolve(readPublicMeetingUrl(new URL(res.headers.location,url).href,{redirects:redirects+1}));return;}
  if(res.statusCode!==200){res.resume();reject(error('纪要链接暂时不可读取，可能需要登录、提取码或已过期；可导出文件后导入'));return;}const chunks=[];let bytes=0;res.on('data',part=>{bytes+=part.length;if(bytes>MAX){req.destroy(error('链接内容超过4MB，请导出文本文件后导入'));return;}chunks.push(part);});res.on('end',()=>resolve({text:Buffer.concat(chunks).toString('utf8'),type:res.headers['content-type']||'',url:url.href}));res.on('error',()=>reject(error('纪要链接读取中断，请重试')));
 });req.setTimeout(25000,()=>req.destroy(error('纪要链接读取超时，请稍后重试')));req.on('error',e=>reject(error(/^[\u4e00-\u9fff]/.test(e.message)?e.message:'纪要链接暂时无法连接，请稍后重试')));});
}
export function plainMeetingContent(value){
 if(typeof value==='string'){if(/<\/?(?:html|body|p|div|h[1-6]|ul|li|br|table)\b/i.test(value))return convert(value,{wordwrap:false,selectors:[{selector:'script',format:'skip'},{selector:'style',format:'skip'},{selector:'a',options:{ignoreHref:true}},{selector:'img',format:'skip'}]});return value;}
 if(Array.isArray(value))return value.map(plainMeetingContent).filter(Boolean).join('\n');if(!value||typeof value!=='object')return '';
 if(value.type==='text'&&typeof value.text==='string')return value.text;
 for(const key of ['content','text','markdown','summary','overview','transcript','ai_content','data_content'])if(value[key]){const result=plainMeetingContent(value[key]);if(result)return result;}
 return Object.entries(value).filter(([k])=>!/(key|token|url|href|id|time|password|secret)/i.test(k)).map(([key,entry])=>key+'\n'+plainMeetingContent(entry)).join('\n');
}
export function normalizeImportedMeeting({title,content,sourceUrl='',createdAt,sourceType='file',sourceId='',durationSeconds=0}){
 const body=plainMeetingContent(content).replace(/\u0000/g,'').trim();if(body.length<10)throw error('未读取到足够的纪要正文，请确认链接权限，或导出TXT/Markdown文件后导入');if(body.length>100000)throw error('纪要最多10万字，请拆分后导入');
 const name=String(title||'导入的会议纪要').replace(/[\r\n\u0000]/g,' ').slice(0,200).trim();const stamp=Number(createdAt);return {title:name,content:body,createdAt:Number.isFinite(stamp)&&stamp>0?stamp:null,durationSeconds:Number.isFinite(durationSeconds)?Math.min(86400,Math.max(0,durationSeconds)):0,source:{type:sourceType,url:sourceUrl,id:sourceId,hash:createHash('sha256').update(body.replace(/\s+/g,'')).digest('hex')}};
}
export async function importMeetingLink(value,{reader=readPublicMeetingUrl}={}){
 let url;try{url=new URL(value);}catch{throw error('请输入有效的会议链接');}
 if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443')throw error('会议链接仅支持不含账号密码的HTTPS地址');
 const plaud=['web.plaud.cn','app.plaud.cn','page.plaud.cn','api.plaud.cn','web.plaud.ai','app.plaud.ai','api.plaud.ai'].includes(url.hostname);
 if(plaud){const token=url.pathname.match(/\/(?:share|file\/share)\/([A-Za-z0-9_-]{8,160})\/?$/)?.[1]||url.hash.match(/^#\/?([A-Za-z0-9_-]{8,160})$/)?.[1];if(!token)throw error('PLAUD分享链接格式无法识别，请使用完整分享地址');const api=url.hostname.endsWith('.cn')?'https://api.plaud.cn':'https://api.plaud.ai';const result=await reader(api+'/file/share-content/'+token);let data;try{data=JSON.parse(result.text);}catch{throw error('PLAUD未返回可读取的纪要，请导出文件后导入');}if(data.status!==0||!data.data_file)throw error('PLAUD分享未开放或已过期，请检查分享权限');const file=data.data_file;if(data.is_ai_content!==1)throw error('此PLAUD链接未开放AI纪要，请开启纪要分享或导出文件');const content=file.ai_content||file.notes_list?.filter(n=>n.data_content).map(n=>n.data_content).join('\n');let parsed=content;try{parsed=JSON.parse(content);}catch{}return normalizeImportedMeeting({title:file.filename,content:parsed,sourceUrl:url.href,sourceType:'plaud',sourceId:file.id,createdAt:file.start_time,durationSeconds:(file.duration||0)/1000});}
 const result=await reader(url.href);let title=result.text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]||url.hostname,content=result.text;if(result.type.includes('json')){try{const data=JSON.parse(content);title=data.title||title;content=plainMeetingContent(data);}catch{throw error('会议链接返回的数据无法识别，请导出文本文件');}}return normalizeImportedMeeting({title,content,sourceUrl:url.href,sourceType:'link'});
}
