import {randomUUID} from 'node:crypto';
import {filingPlan} from './mail-folders.mjs';

async function transfer(service,credentials,client,source,target,result,rows){
  const destination=await service.archiveFor(credentials.email,target),validity=String(result.uidValidity||service.folders(credentials.email).find(f=>f.path===target)?.uidValidity||destination.data.uidValidity);
  const mapped=[];
  for(const mail of rows){
    const uid=Number(result.uidMap?.get(mail.uid));if(!Number.isSafeInteger(uid)||uid<1)continue;
    const id=destination.mailId(uid,validity);mapped.push({...mail,uid,id});
    for(const field of ['overrides','localRead','starred','handled'])if(source.data[field]?.[mail.id]!==undefined)destination.data[field][id]=source.data[field][mail.id];
    for(const [key,value]of Object.entries(source.data.invoiceReview||{}))if(key.startsWith(mail.id+':'))destination.data.invoiceReview[id+key.slice(mail.id.length)]=value;
    for(const todo of service.data.todos)if(todo.sourceMail===service.mailTaskKey(source,mail)){todo.sourceMail=service.mailTaskKey(destination,{id});todo.mailId=id;todo.mailFolder=target;}
  }
  const srcStatus=await client.status(source.folder,{messages:true,unseen:true}),dstStatus=await client.status(target,{messages:true,unseen:true});
  const removed=new Set(rows.map(m=>m.uid));
  await source.ingest(source.data.items.filter(m=>!removed.has(m.uid)),{uidValidity:source.data.uidValidity,total:Number(srcStatus.messages)||0,unseen:Number(srcStatus.unseen)||0,unavailableUids:source.data.unavailableUids,syncState:source.data.syncState});
  const old=destination.data.uidValidity===validity?destination.data.items:[],newUids=new Set(mapped.map(m=>m.uid));
  if(mapped.length)await destination.ingest([...old.filter(m=>!newUids.has(m.uid)),...mapped],{uidValidity:validity,total:Number(dstStatus.messages)||0,unseen:Number(dstStatus.unseen)||0,unavailableUids:destination.data.unavailableUids,syncState:destination.data.syncState});
  for(const [folder,status]of [[source.folder,srcStatus],[target,dstStatus]]){const info=service.folders(credentials.email).find(f=>f.path===folder);if(info){info.total=Number(status.messages)||0;info.unseen=Number(status.unseen)||0;}}
  await service.save();return {mapped,validity};
}

export async function runFiling(service,credentials,undoId=null){
  if(service.filingInflight)return service.filingInflight;
  const pending=(async()=>{
    const inbox=await service.archiveFor(credentials.email),config=inbox.data.filing??={enabled:false,days:20,history:[]};config.history??=[];
    const generation=service.generations.qq;let moved=0;
    try{
      if(undoId){
        const entry=config.history.find(m=>m.id===undoId&&m.status==='moved'&&m.destinationUid);if(!entry)throw new Error('这条记录暂时无法撤回');
        const source=await service.archiveFor(credentials.email,entry.target),mail=source.get(source.mailId(entry.destinationUid,entry.destinationValidity));
        if(!mail)throw new Error('目标文件夹索引已变化，请先打开该文件夹同步');
        await service.withMailbox(credentials,async(client,box)=>{
          if(!client.capabilities?.has('MOVE'))throw new Error('邮箱暂不支持直接移动');
          if(String(box.uidValidity)!==entry.destinationValidity)throw new Error('目标文件夹已变化，请在 QQ 邮箱中核对');
          if(generation!==service.generations.qq||service.closed)throw new Error('邮箱连接已切换');
          const detail=await client.fetchOne(String(entry.destinationUid),{uid:true,envelope:true},{uid:true});
          if(!detail||mail.messageId&&detail.envelope?.messageId!==mail.messageId)throw new Error('原邮件已变化，未执行撤回');
          entry.undoStatus='pending';await inbox.save();
          const result=await client.messageMove(String(entry.destinationUid),'INBOX',{uid:true});if(!result){entry.undoStatus='uncertain';throw new Error('撤回结果暂未确认，请先在 QQ 邮箱核对');}
          await transfer(service,credentials,client,source,'INBOX',result,[mail]);entry.status='undone';entry.undoStatus='complete';entry.undoneAt=service.clock();config.ignored=[...new Set([...(config.ignored||[]),entry.fingerprint])].slice(-1000);await inbox.save();
        },65000,()=>{},{folder:entry.target,readOnly:false});
        return {ok:true,notice:'已移回收件箱，并排除此邮件的后续自动归档'};
      }
      const plan=filingPlan(inbox,service.folders(credentials.email),service.clock()).slice(0,20);
      if(!plan.length)return {ok:true,moved:0,notice:'当前授权范围暂无符合规则的待归档邮件'};
      await service.withMailbox(credentials,async(client,box)=>{
        if(!client.capabilities?.has('MOVE'))throw new Error('邮箱暂不支持直接移动，自动归档已暂停');
        if(String(box.uidValidity)!==inbox.data.uidValidity)throw new Error('收件箱索引已变化，请重新同步后整理');
        const groups=new Map();for(const item of plan){if(!groups.has(item.target))groups.set(item.target,[]);groups.get(item.target).push(item);}
        for(const [target,items]of groups){
          if(generation!==service.generations.qq||service.closed)throw new Error('邮箱连接已切换，已停止归档');
          const entries=items.map(item=>({...item,id:randomUUID(),mailId:item.id,source:'INBOX',sourceValidity:inbox.data.uidValidity,status:'pending',at:service.clock()}));
          config.history.push(...entries);config.history=config.history.slice(-10000);await inbox.save();
          const result=await client.messageMove(items.map(m=>m.uid).join(','),target,{uid:true});
          if(!result){for(const entry of entries)entry.status='uncertain';await inbox.save();throw new Error('部分移动结果暂未确认，已暂停这些邮件的重复归档，请在 QQ 邮箱核对');}
          // Persist the server acknowledgement before touching local indexes.
          for(const entry of entries){entry.destinationUid=Number(result.uidMap?.get(entry.uid))||null;entry.status=entry.destinationUid?'moved':'uncertain';entry.destinationValidity=String(result.uidValidity||service.folders(credentials.email).find(f=>f.path===target)?.uidValidity||'');}
          await inbox.save();
          const rows=items.filter(item=>result.uidMap?.has(item.uid)).map(item=>inbox.get(item.id)).filter(Boolean);if(rows.length)await transfer(service,credentials,client,inbox,target,result,rows);moved+=rows.length;
          if(rows.length!==items.length)throw new Error('部分移动尚未返回目标编号，已保留记录并停止重复操作，请在 QQ 邮箱核对');
        }
      },120000,()=>{},{folder:'INBOX',readOnly:false});
      config.error='';config.lastRunAt=service.clock();await inbox.save();return {ok:true,moved,notice:`已将 ${moved} 封邮件归入 QQ 实际文件夹，可在移动记录中撤回`};
    }catch(error){config.error=/^[\u4e00-\u9fff]/.test(error.message||'')?error.message:'自动归档暂时中断，请查看移动记录后重试';for(const entry of config.history){if(entry.status==='pending')entry.status='uncertain';if(entry.undoStatus==='pending')entry.undoStatus='uncertain';}await inbox.save();throw new Error(config.error);}
  })();
  service.filingInflight=pending;try{return await pending;}finally{if(service.filingInflight===pending)service.filingInflight=null;}
}
