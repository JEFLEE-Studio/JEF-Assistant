// Small coordinators keep manual refreshes bounded without changing sampling modes.
export function createMetricsRefresh({getSnapshot,getSample,start,finish,clock=Date.now,schedule=setInterval,cancel=clearInterval,cooldownMs=3000,timeoutMs=16000,pollMs=200}){
  let pending=null,lastAttempt=null;
  return function refresh(){
    if(pending)return pending;
    const started=clock();
    if(lastAttempt!==null&&started-lastAttempt<cooldownMs)return Promise.resolve({...getSnapshot(),refresh:{status:'cooldown',retryAt:lastAttempt+cooldownMs}});
    lastAttempt=started;
    const previousRankingAt=getSample().rankingAt;
    let timer;
    pending=new Promise(resolve=>{
      const complete=status=>{if(timer!==undefined)cancel(timer);finish();resolve({...getSnapshot(),refresh:{status}});};
      try{start();}catch{complete('partial');return;}
      const check=()=>{
        const sample=getSample(),rankingAt=sample.rankingAt;
        const fresh=Number.isFinite(sample.sampledAt)&&sample.sampledAt>=started&&Number.isFinite(rankingAt)&&rankingAt>=started&&(!Number.isFinite(previousRankingAt)||rankingAt>previousRankingAt);
        if(fresh||clock()-started>=timeoutMs||['error','unsupported'].includes(sample.status))complete(fresh?'updated':'partial');
      };
      timer=schedule(check,pollMs);check();
    }).finally(()=>{pending=null;});
    return pending;
  };
}

export function createWeatherLookup({fetchForecast,clock=Date.now,ttlMs=900000,minIntervalMs=30000,maxEntries=30}){
  const cache=new Map(),pending=new Map(),attempts=new Map();
  const setBounded=(map,key,value)=>{if(!map.has(key)&&map.size>=maxEntries)map.delete(map.keys().next().value);map.set(key,value);};
  return function weather(latitude,longitude,{force=false}={}){
    const key=`${latitude.toFixed(3)},${longitude.toFixed(3)}`,cached=cache.get(key),now=clock();
    if(pending.has(key))return pending.get(key);
    if(cached&&now-cached.fetchedAt<(force?minIntervalMs:ttlMs))return Promise.resolve(cached);
    if(attempts.has(key)&&now-attempts.get(key)<minIntervalMs){
      if(cached)return Promise.resolve({...cached,stale:true});
      return Promise.reject(new Error('天气正在等待重试，请稍后查看'));
    }
    setBounded(attempts,key,now);
    const job=(async()=>{
      // Set the shared promise before invoking an injected provider, including a synchronous failure.
      await Promise.resolve();
      try{
        const result={...await fetchForecast(latitude,longitude),fetchedAt:clock(),stale:false};
        setBounded(cache,key,result);return result;
      }catch(error){if(cached)return {...cached,stale:true};throw error;}
      finally{pending.delete(key);}
    })();
    pending.set(key,job);return job;
  };
}
