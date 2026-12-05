param([int]$OwnerPid)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
public class VaultSessionWindow : Form {
 [DllImport("wtsapi32.dll")] static extern bool WTSRegisterSessionNotification(IntPtr hWnd,int flags);
 [DllImport("wtsapi32.dll")] static extern bool WTSUnRegisterSessionNotification(IntPtr hWnd);
 [DllImport("user32.dll",SetLastError=true)] static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
 [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h,int n,StringBuilder text,int length,out int needed);
 bool IsLocked(){IntPtr desktop=OpenInputDesktop(0,false,0x0101);if(desktop==IntPtr.Zero)return true;try{int needed;var name=new StringBuilder(256);return !GetUserObjectInformation(desktop,2,name,512,out needed)||name.ToString()!="Default";}finally{CloseDesktop(desktop);}}
 public static int OwnerPid;
 bool locked=true; bool sessionLocked=false; bool registered=false; Timer timer=new Timer();
 public VaultSessionWindow(){ ShowInTaskbar=false; FormBorderStyle=FormBorderStyle.None; timer.Interval=1000; timer.Tick+=(s,e)=>Probe(); var handle=Handle; }
 protected override void SetVisibleCore(bool value){base.SetVisibleCore(false);}
 protected override void OnHandleCreated(EventArgs e){base.OnHandleCreated(e);registered=WTSRegisterSessionNotification(Handle,0);locked=IsLocked();Probe();timer.Start();}
 void Emit(){Console.WriteLine("{\"ready\":"+(registered?"true":"false")+",\"locked\":"+(locked?"true":"false")+"}");Console.Out.Flush();}
 void Probe(){try{System.Diagnostics.Process.GetProcessById(OwnerPid);}catch{Application.Exit();return;}locked=sessionLocked||IsLocked();Emit();}
 protected override void WndProc(ref Message m){if(m.Msg==0x02B1){int ev=m.WParam.ToInt32();if(ev==7||ev==4||ev==2){sessionLocked=true;locked=true;Emit();}if(ev==8||ev==3||ev==1){sessionLocked=false;locked=false;Probe();}}if(m.Msg==0x0218&&m.WParam.ToInt32()==4){locked=true;Emit();}base.WndProc(ref m);}
 protected override void OnLoad(EventArgs e){base.OnLoad(e);IntPtr desktop=OpenInputDesktop(0,false,0x0100);locked=desktop==IntPtr.Zero;if(desktop!=IntPtr.Zero)CloseDesktop(desktop);Emit();}
 protected override void Dispose(bool disposing){timer.Dispose();if(registered)WTSUnRegisterSessionNotification(Handle);base.Dispose(disposing);}
}
"@ -ReferencedAssemblies System.Windows.Forms,System.Drawing
[VaultSessionWindow]::OwnerPid=$OwnerPid
[System.Windows.Forms.Application]::Run((New-Object VaultSessionWindow))

