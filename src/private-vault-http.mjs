import {githubIntroduction} from '../public/vault-github.js';

export async function privateVaultHttp(req,res,url,vault,{start=()=>{}}={}){
 const json=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));};
 try{
  if(!['127.0.0.1','localhost','[::1]'].includes((req.headers.host||'').replace(/:\d+$/,''))){json({error:'Host rejected'},403);return;}
  if(req.headers.origin&&req.headers.origin!==`http://${req.headers.host}`){json({error:'Origin rejected'},403);return;}
  start();const token=(req.headers.authorization||'').replace(/^Bearer /,'');
  if(req.method==='GET'&&url.pathname==='/api/private-vault/status'){const status=await vault.status();let authenticated=false;try{vault.session(token,{touch:req.headers['x-vault-viewing']==='1'});authenticated=true;}catch{}json({...status,authenticated,...(authenticated?{autoLockMinutes:vault.idleMinutes}:{})});return;}
  if(req.method!=='POST'||url.pathname!=='/api/private-vault/action'){json({error:'操作不存在'},405);return;}
  if(req.headers.origin!==`http://${req.headers.host}`){json({error:'Origin required'},403);return;}
  let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>40*1024*1024){json({error:'资料过大'},413);return;}}
  const input=JSON.parse(body);
  if(input.action==='github-introduction'){
   const session=vault.session(token);
   let summary;
   try{summary=await githubIntroduction(input.url);}
   catch(error){throw /^[\u4e00-\u9fff]/.test(error.message)?error:Error('无法连接 GitHub，请稍后重试');}
   if(vault.session(token)!==session)throw Error('资料已锁定，请重新解锁');
   json(summary);
   return;
  }
  json(await vault.action(input,token));
 }catch(error){json({error:/^[\u4e00-\u9fff]/.test(error.message||'')?error.message:'私密资料操作失败，原文件已保留'},400);}
}
