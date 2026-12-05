import {spawn} from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import {macHelper} from './macos-system.mjs';

export class VaultSessionMonitor {
  constructor({vault,root,platform=process.platform}){Object.assign(this,{vault,root,platform});}
  start(){
    if(this.child||!['win32','darwin'].includes(this.platform))return;
    this.stopped=false;
    const mac=this.platform==='darwin';
    const command=mac?macHelper(this.root):'powershell.exe';
    const args=mac?['--monitor-session',String(process.pid)]:['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(this.root,'src/vault-session-monitor.ps1'),'-OwnerPid',String(process.pid)];
    const child=spawn(command,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});
    this.child=child;
    readline.createInterface({input:child.stdout}).on('line',line=>{
      if(this.child!==child||this.stopped)return;
      try{const data=JSON.parse(line.replace(/^\uFEFF/,''));if(typeof data.locked==='boolean'&&typeof data.ready==='boolean')this.vault.signal(data);}catch{}
    });
    child.stderr.resume();
    child.on('error',()=>this.vault.signal({locked:true,ready:false}));
    child.on('close',()=>{
      if(this.child!==child)return;
      this.child=null;
      this.vault.signal({locked:true,ready:false});
      if(!this.stopped)this.retry=setTimeout(()=>this.start(),5000);
    });
  }
  stop(){this.stopped=true;clearTimeout(this.retry);this.vault.lock();this.child?.kill();}
}
