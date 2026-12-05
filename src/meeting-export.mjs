import {fileURLToPath} from 'node:url';
import PDFDocument from 'pdfkit';
import fs from 'node:fs';
import {meetingHighlights,meetingMindmap,meetingTranscript,speakerStats} from '../public/meeting-content.js';
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sections=new Set(['all','summary','actions','mindmap','transcript']);
export async function renderMeetingPdf(item,section='all'){
 if(!sections.has(section))throw Error('PDF导出范围无效');const font=[fileURLToPath(new URL('../assets/fonts/NotoSansSC-Regular.ttf',import.meta.url)),'C:/Windows/Fonts/simhei.ttf','C:/Windows/Fonts/msyh.ttc'].find(p=>fs.existsSync(p));if(!font)throw Error('本机缺少中文PDF字体');
 const doc=new PDFDocument({size:'A4',margin:44,bufferPages:true,info:{Title:item.title,Author:'JEF assistant'}}),buffers=[];
 const ready=new Promise((resolve,reject)=>{doc.on('data',part=>buffers.push(part));doc.on('end',()=>resolve(Buffer.concat(buffers)));doc.on('error',reject);});
 doc.font(font,font.endsWith('.ttc')?'MicrosoftYaHei':undefined);const width=doc.page.width-88;
 const line=(text,{size=10,color='#344454',indent=0}={})=>{doc.fontSize(size).fillColor(color).text(String(text||''),44+indent,doc.y,{width:width-indent,lineGap:5});doc.moveDown(.35);};
 const heading=title=>{if(doc.y>doc.page.height-140)doc.addPage();doc.moveDown(.5);line(title,{size:14,color:'#18745e'});};
 try{
 line('JEF assistant  /  MEETING NOTES',{size:9,color:'#698077'});line(item.title,{size:22,color:'#172b28'});line(new Date(item.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+' · '+Math.round((item.durationSeconds||0)/60)+' 分钟',{size:9,color:'#738078'});
 const summary=item.summary;
 if(section==='all'||section==='summary'){
  heading('核心预览');for(const [i,value]of meetingHighlights(summary).entries())line((i+1)+'. '+value,{size:11});
  if(!summary)line('尚未生成AI纪要。');else{heading('会议概览');line(summary.overview);for(const topic of summary.topics||[]){heading(topic.title);line(topic.content);}for(const [title,rows]of [['已确认决策',summary.decisions],['风险与待确认',summary.risks],['下一步',summary.nextSteps]])if(rows?.length){heading(title);for(const value of rows)line('- '+value);}for(const row of summary.speakerNotes||[]){heading(row.speaker+' · 发言要点');for(const point of row.points)line('- '+point);}}
  if(item.notes){heading('个人笔记');line(item.notes);}
 }
 if(section==='all'||section==='actions'){heading('行动清单');if(!summary?.actions?.length)line('尚无明确的行动项。');for(const [i,row]of (summary?.actions||[]).entries()){line((i+1)+'. '+row.title,{size:12});line('负责人：'+(row.owner||'待确认')+'   截止：'+(row.due||'待确认'),{size:9,color:'#6b7976'});line('原文依据：'+row.evidence,{size:9});}}
 if(section==='all'||section==='mindmap'){
  if(section==='all')doc.addPage();heading('会议思维导图');line('由已生成纪要整理 · 层级结构',{size:9,color:'#6b7976'});const map=meetingMindmap(item);line(map.title,{size:16});
  for(const branch of map.children){heading('└ '+branch.title);for(const child of branch.children||[]){if(doc.y>doc.page.height-160)doc.addPage();const top=doc.y;doc.save().strokeColor('#9fc8b6').lineWidth(1).moveTo(51,top).lineTo(51,top+16).lineTo(65,top+16).stroke().restore();line(child.title,{indent:26,size:11});for(const leaf of child.children||[])line(leaf.title,{indent:40,size:9,color:'#5e6d69'});}}
 }
 if(section==='all'||section==='transcript'){
  if(section==='all')doc.addPage();heading('发言人与逐字稿');for(const person of speakerStats(item))line(person.name+' · '+Math.round(person.seconds)+'秒 · '+person.segments+'段',{size:9,color:'#647770'});
  line(meetingTranscript(item)||'尚未转写。',{size:10});
 }
 const range=doc.bufferedPageRange();for(let i=range.start;i<range.start+range.count;i++){doc.switchToPage(i);const bottom=doc.page.margins.bottom;doc.page.margins.bottom=0;doc.fontSize(8).fillColor('#8a9691').text('JEF assistant  ·  '+(i+1)+' / '+range.count,44,doc.page.height-30,{width,lineBreak:false,align:'right'});doc.page.margins.bottom=bottom;}doc.end();return await ready;
 }catch(error){doc.destroy();throw error;}
}
export function renderMeetingHtml(item){const s=item.summary,map=meetingMindmap(item),tree=n=>'<li><span>'+escape(n.title)+'</span>'+(n.children?.length?'<ul>'+n.children.map(tree).join('')+'</ul>':'')+'</li>';return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:"><title>'+escape(item.title)+'</title><style>body{max-width:960px;margin:40px auto;padding:24px;font:16px/1.8 system-ui;background:#f7faf8;color:#20362e}h1,h2{color:#17654f}section,article{padding:20px;background:white;border:1px solid #dbe6df;border-radius:12px;margin:18px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere}li{margin:8px 0}small{color:#61766b}.tree ul{border-left:1px solid #a8c8b7;list-style:none;padding-left:24px}@media print{body{margin:0;background:white}section,article{break-inside:avoid}h2{break-after:avoid}}</style><h1>'+escape(item.title)+'</h1><small>JEF assistant · 离线分享报告</small><section><h2>核心预览</h2><ol>'+meetingHighlights(s).map(x=>'<li>'+escape(x)+'</li>').join('')+'</ol></section><article><h2>会议纪要</h2><pre>'+escape(s?.overview||'尚未生成')+'</pre>'+(s?.topics||[]).map(t=>'<h3>'+escape(t.title)+'</h3><pre>'+escape(t.content)+'</pre>').join('')+'<h3>决策 / 风险 / 下一步</h3><ul>'+[...(s?.decisions||[]),...(s?.risks||[]),...(s?.nextSteps||[])].map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul></article><article><h2>待办事项</h2><ol>'+(s?.actions||[]).map(t=>'<li><b>'+escape(t.title)+'</b><br>'+escape(t.owner||'负责人待定')+' · '+escape(t.due||'日期待定')+'<pre>'+escape(t.evidence)+'</pre></li>').join('')+'</ol></article><article class="tree"><h2>思维导图</h2><ul>'+tree(map)+'</ul></article><article><h2>逐字稿</h2><pre>'+escape(meetingTranscript(item))+'</pre></article><article><h2>个人笔记</h2><pre>'+escape(item.notes||'')+'</pre></article></html>';}
