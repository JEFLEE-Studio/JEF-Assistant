import {spawn} from 'node:child_process';import readline from 'node:readline';import path from 'node:path';
export class VaultSessionMonitor{
 constructor({vault,root,platform=process.platform}){this.vault=vault;this.root=root;this.platform=platform;}
 start(){if(this.child||this.platform!=='win32')return;this.stopped=false;const child=spawn('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(this.root,'src/vault-session-monitor.ps1'),'-OwnerPid',String(process.pid)],{windowsHide:true,stdio:['ignore','pipe','pipe']});this.child=child;readline.createInterface({input:child.stdout}).on('line',line=>{try{const d=JSON.parse(line.replace(/^\uFEFF/,''));if(typeof d.locked==='boolean'&&typeof d.ready==='boolean')this.vault.signal(d);}catch{}});child.stderr.on('data',()=>{});child.on('error',()=>this.vault.signal({locked:true,ready:false}));child.on('exit',()=>{this.child=null;this.vault.signal({locked:true,ready:false});if(!this.stopped)this.retry=setTimeout(()=>this.start(),5000);});}
 stop(){this.stopped=true;clearTimeout(this.retry);this.vault.lock();this.child?.kill();}
}
