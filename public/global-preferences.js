/* Browser-wide preferences. Never read, export or clear module credentials. */
(()=>{
  const key='jef.globalPreferences.v1',defaults={theme:'dark',textSize:'standard',motion:'system',clockFormat:'24',clockSeconds:true,showUsage:true,unreadDots:true,autoRefresh:true,startPage:'hardware'};
  const choices={theme:['dark','light','system'],textSize:['standard','large'],motion:['system','reduce'],clockFormat:['24','12'],startPage:['hardware','api','mailbox','office','wechat','meetings','news','vault','esp32','epaper']};
  function normalize(value){const result={...defaults};if(!value||typeof value!=='object'||Array.isArray(value))return result;for(const k of Object.keys(defaults)){if(choices[k]){if(choices[k].includes(value[k]))result[k]=value[k];}else if(typeof value[k]==='boolean')result[k]=value[k];}result.startPage='hardware';return result;}
  let saved,legacy;try{saved=JSON.parse(localStorage.getItem(key));legacy=JSON.parse(localStorage.getItem('pulse.theme'));}catch{}
  let value=normalize(saved||{theme:legacy==='light'?'light':'dark'}),persisted=true;
  const media=typeof matchMedia==='function'?matchMedia('(prefers-color-scheme: dark)'):null;
  const theme=()=>value.theme==='system'?(media?.matches?'dark':'light'):value.theme;
  function apply(){if(typeof document==='undefined')return;const root=document.documentElement;root.dataset.textSize=value.textSize;root.dataset.motion=value.motion;root.dataset.usage=value.showUsage?'visible':'hidden';if(!window.jefApplyTheme)root.dataset.theme=theme();}
  function announce(previous){apply();if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent('jef:preferencesChanged',{detail:{preferences:{...value},previous,theme:theme(),persisted}}));}
  function set(patch){const previous={...value};value=normalize({...value,...patch});try{localStorage.setItem(key,JSON.stringify(value));persisted=true;}catch{persisted=false;}announce(previous);return {preferences:{...value},persisted};}
  function startupView(location,history){try{const url=new URL(location.href);url.searchParams.delete('view');url.hash='hardware';history.replaceState(history.state,'',url.href);}catch{}return 'hardware';}
  const api={startupView,get:()=>({...value}),defaults:()=>({...defaults}),normalize,set,resolvedTheme:theme,export:()=>({app:'JEF assistant',kind:'global-preferences',version:1,preferences:{...value}}),import(input){if(input?.app!=='JEF assistant'||input.kind!=='global-preferences'||input.version!==1||!input.preferences||typeof input.preferences!=='object'||Array.isArray(input.preferences))throw Error('请选择JEF assistant导出的偏好文件');for(const [k,v]of Object.entries(input.preferences))if(!(k in defaults)||(choices[k]?!choices[k].includes(v):typeof v!=='boolean'))throw Error('偏好文件包含不支持的设置值');return set(normalize(input.preferences));},reset:()=>set(defaults)};
  globalThis.jefPreferences=api;apply();
  media?.addEventListener('change',()=>{if(value.theme==='system')announce({...value});});
  if(typeof window!=='undefined')window.addEventListener('storage',event=>{if(event.key!==key)return;try{const previous={...value};value=normalize(JSON.parse(event.newValue));persisted=true;announce(previous);}catch{}});
})();
