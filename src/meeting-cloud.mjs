import fs from 'node:fs/promises';
export function cloudEndpoint(value){let url;if(typeof value!=='string'||value.length>4096)throw Error('云转写地址无效');try{url=new URL(value);}catch{throw Error('云转写地址无效');}if(url.username||url.password||url.hash||url.search||!(url.protocol==='https:'||url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)))throw Error('云转写需要HTTPS地址，本机自建接口可使用HTTP');return url.href;}
const fail=(code)=>Object.assign(Error('云端转写未完成，原录音保持不变'),{code});
export async function transcribeCloudChunk({filename,mime='audio/wav',endpoint,apiKey,model,language='auto',diarized=false,signal,fetcher=fetch}){
 const url=cloudEndpoint(endpoint);if(!model||typeof model!=='string'||model.length>200||!apiKey)throw fail('CLOUD_CONFIG');const bytes=await fs.readFile(filename);if(bytes.length>25*1024*1024)throw fail('CLOUD_SIZE');
 const form=new FormData();form.set('file',new Blob([bytes],{type:mime}),'meeting.wav');form.set('model',model);form.set('response_format',diarized?'diarized_json':'verbose_json');if(language!=='auto')form.set('language',language);if(diarized)form.set('chunking_strategy','auto');else form.append('timestamp_granularities[]','segment');
 let response;try{response=await fetcher(url,{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+apiKey},body:form,signal:AbortSignal.any([AbortSignal.timeout(240000),...(signal?[signal]:[])])});}catch{throw fail(signal?.aborted?'MEETING_CANCELLED':'CLOUD_NETWORK');}
 if(!response.ok){await response.body?.cancel?.().catch(()=>{});throw fail(response.status===401||response.status===403?'CLOUD_AUTH':response.status===429?'CLOUD_RATE_LIMIT':'CLOUD_PROVIDER');}
 const parts=[];let size=0;for await(const part of response.body){size+=part.length;if(size>8*1024*1024)throw fail('CLOUD_RESPONSE');parts.push(part);}let result;try{result=JSON.parse(Buffer.concat(parts).toString());}catch{throw fail('CLOUD_RESPONSE');}
 if(!result||typeof result.text!=='string'||!result.text.trim())throw fail('CLOUD_RESPONSE');const segments=Array.isArray(result.segments)?result.segments.map(s=>({start:s.start,end:s.end,text:s.text,...(typeof s.speaker==='string'?{speaker:s.speaker}: {})})):[];
 return {transcript:result.text,segments,durationSeconds:Number(result.duration)||Math.max(0,...segments.map(s=>s.end))};
}
