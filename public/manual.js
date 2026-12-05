(()=>{
'use strict';const catalogue=window.JEF_MANUALS;if(!catalogue)return;const requested=new URLSearchParams(location.search).get('page')||'hardware',key=Object.hasOwn(catalogue,requested)?requested:'hardware',info=catalogue[key],main=document.getElementById('manualContent');const node=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};document.title=info.title+' · 使用说明书 · JEF Assistant';main.replaceChildren();
main.append(node('p','JEF ASSISTANT / 使用说明','manual-eyebrow'),node('h1',info.title),node('p',info.intro,'manual-intro'));if(key!==requested)main.append(node('p','未找到对应工具，已打开本机监控说明。','manual-note'));
function diagram(kind){const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox',kind==='flow'?'0 0 760 130':'0 0 760 230');svg.setAttribute('role','img');svg.setAttribute('aria-label',kind==='flow'?info.flow.join('，然后'):'界面示意：'+info.areas.join('、'));const el=(tag,attrs,text)=>{const e=document.createElementNS(ns,tag);for(const [k,v]of Object.entries(attrs))e.setAttribute(k,v);if(text!==undefined)e.textContent=text;svg.append(e);return e;};if(kind==='flow'){info.flow.forEach((text,i)=>{const x=8+i*254;el('rect',{x,y:15,width:234,height:95,rx:14,class:'diagram-box'});el('circle',{cx:x+28,cy:43,r:15,class:'diagram-mark'});el('text',{x:x+28,y:48,'text-anchor':'middle',class:'diagram-number'},i+1);el('text',{x:x+117,y:84,'text-anchor':'middle',class:'diagram-label'},text);if(i<2)el('path',{d:`M${x+239} 62h12m-5-5 5 5-5 5`,class:'diagram-arrow'});});}else{el('rect',{x:8,y:8,width:744,height:214,rx:16,class:'diagram-frame'});el('path',{d:'M8 53h744',class:'diagram-line'});for(let i=0;i<3;i++)el('circle',{cx:30+i*17,cy:31,r:4,class:'diagram-dot'});el('text',{x:97,y:36,class:'diagram-caption'},info.title+' · 界面区域示意');info.areas.forEach((text,i)=>{const x=25+i*244;el('rect',{x,y:70,width:222,height:132,rx:10,class:'diagram-box'});el('text',{x:x+14,y:98,class:'diagram-label'},text);el('text',{x:x+14,y:152,class:'diagram-caption'},['定位入口','核对内容','确认结果'][i]);});}const figure=node('figure',undefined,'manual-illustration');figure.append(svg,node('figcaption',kind==='flow'?'操作路线：'+info.flow.join(' → '):'界面区域示意，具体布局随窗口宽度和当前版本调整。'));return figure;}
const chapters=[['start','快速开始'],['example','操作示例'],['layout','界面与连接图'],['buttons','按钮与功能'],['privacy','保存、费用与注意事项'],['faq','常见问题']];function section(id,title){const e=node('section');e.id=id;e.append(node('h2',title));main.append(e);return e;}
const start=section('start','01 · 使用前准备与第一次操作');
if(info.preparation){
 start.append(node('h3','先准备好这些'));
 const list=node('ul');
 for(const text of info.preparation)list.append(node('li',text));
 start.append(list);
}
const ol=node('ol',undefined,'manual-steps');for(const text of info.steps)ol.append(node('li',text));start.append(diagram('flow'),ol);
const example=section('example','02 · 逐步操作与结果核对');
for(const [index,procedure] of (info.procedures||[]).entries()){
 const [title,steps,result]=procedure;
 const article=node('article',undefined,'manual-procedure');
 article.id='procedure-'+(index+1);
 article.append(node('h3',title));
 const stepsList=node('ol',undefined,'manual-steps');
 for(const text of steps)stepsList.append(node('li',text));
 article.append(stepsList,node('p',result,'manual-result'));
 example.append(article);
}
const [scenario,input,operation,result]=info.example;
example.append(node('h3','示例 · '+scenario));
const walkthrough=node('figure',undefined,'manual-example');
for(const [label,value] of [['任务与示例值',input],['实际操作',operation],['验收与排查',result]]){
 const card=node('div');
 card.append(node('strong',label),node('p',value));
 walkthrough.append(card);
}
example.append(walkthrough);

function connectionDiagram({title,left,right,links,note}){
 const ns='http://www.w3.org/2000/svg',height=84+links.length*50;
 const figure=node('figure',undefined,'manual-illustration manual-connection');
 const diagramBody=node('div',undefined,'manual-connection-scroll');
 diagramBody.tabIndex=0;
 diagramBody.setAttribute('aria-label',title);
 const svg=document.createElementNS(ns,'svg');
 svg.setAttribute('viewBox','0 0 760 '+height);
 svg.setAttribute('role','img');
 svg.setAttribute('aria-label',title+'。'+links.map(row=>row.join('，')).join('。'));
 function draw(tag,attributes,text){
  const element=document.createElementNS(ns,tag);
  for(const [key,value] of Object.entries(attributes))element.setAttribute(key,value);
  if(text!==undefined)element.textContent=text;
  svg.append(element);
 }
 for(const [x,heading] of [[15,left],[489,right]]){
  draw('rect',{x,y:12,width:256,height:height-24,rx:12,class:'diagram-box'});
  draw('text',{x:x+16,y:42,class:'diagram-caption'},heading);
 }
 links.forEach(([from,connection,to],index)=>{
  const y=81+index*50;
  draw('text',{x:31,y:y+5,class:'diagram-label'},from);
  draw('text',{x:506,y:y+5,class:'diagram-label'},to);
  draw('path',{d:`M271 ${y}H489m-7-5 7 5-7 5`,class:'diagram-arrow'});
  draw('text',{x:380,y:y-8,'text-anchor':'middle',class:'diagram-label'},connection);
 });
 diagramBody.append(svg);
 figure.append(node('h3',title),diagramBody,node('figcaption',note));
 return figure;
}

const layout=section('layout','03 · 界面与连接图');
if(info.picture){
 const figure=node('figure',undefined,'manual-screenshot'),link=node('a'),image=node('img');
 image.src=info.picture.src;image.alt=info.picture.caption;image.loading='lazy';
 link.href=info.picture.src;link.target='_blank';link.rel='noopener noreferrer';link.append(image);
 figure.append(link,node('figcaption',info.picture.caption+' 图中使用合成数据；点击图片在新窗口查看原尺寸。'));
 layout.append(figure);
}else layout.append(diagram('layout'));
for(const connection of info.connections||[])layout.append(connectionDiagram(connection));
const buttons=section('buttons','04 · 按钮、参数与默认行为');
function referenceTable(rows,heading){
 const table=node('table'),thead=node('thead'),tr=node('tr');
 tr.append(node('th',heading),node('th','用途与结果'));thead.append(tr);
 const tbody=node('tbody');
 for(const [label,description]of rows){
  const row=node('tr');row.append(node('th',label),node('td',description));tbody.append(row);
 }
 table.append(thead,tbody);
 return table;
}
buttons.append(node('h3','常用入口'),referenceTable(info.actions,'入口'));
if(info.fields)buttons.append(node('h3','参数和行为'),referenceTable(info.fields,'项目'));
const privacy=section('privacy','05 · 保存、费用与注意事项'),ul=node('ul',undefined,'manual-cautions');for(const text of info.notes)ul.append(node('li',text));privacy.append(ul);
const faq=section('faq','06 · 故障排查');for(const [question,answer]of [...(info.recovery||[]),...info.faq]){const d=node('details'),summary=node('summary',question);d.append(summary,node('p',answer));faq.append(d);}
const nav=document.getElementById('manualChapters');nav.append(node('strong','本页目录'));for(const [id,title]of chapters){const a=node('a',title);a.href='#'+id;nav.append(a);}for(const [id,page]of Object.entries(catalogue)){const a=node('a',page.title);a.href='/manual.html?page='+encodeURIComponent(id);if(id===key)a.setAttribute('aria-current','page');document.getElementById('manualCatalogue').append(a);}
if('IntersectionObserver'in window){const observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting)for(const a of nav.querySelectorAll('a'))a.setAttribute('aria-current',a.hash==='#'+entry.target.id?'location':'false');},{rootMargin:'-10% 0px -65% 0px'});for(const s of main.querySelectorAll('section'))observer.observe(s);}
document.getElementById('manualPrint').onclick=()=>window.print();
})();
