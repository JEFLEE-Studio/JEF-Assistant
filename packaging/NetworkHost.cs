using System;
using System.IO;
using System.Diagnostics;
using System.Security.Principal;
using System.Threading;
using System.Web.Script.Serialization;
static class NetworkHost {
    static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
    static string Folder;
    static void Write(string status,object apps,string message=null){
        var item=new {timestamp=(long)(DateTime.UtcNow-new DateTime(1970,1,1)).TotalMilliseconds,status=status,apps=apps,message=message,eventsLost=status=="live" ? PulseNetwork.EventsLost : 0};
        for(int i=0;i<3;i++)try{File.WriteAllText(Path.Combine(Folder,".network-apps.json"),Json.Serialize(item));return;}catch(IOException){Thread.Sleep(25);}
    }
    static bool Alive(int pid){try{using(var p=Process.GetProcessById(pid))return !p.HasExited;}catch{return false;}}
    static int Main(string[] args){
        if(args.Length!=2)return 2;int pid=int.Parse(args[0]);Folder=args[1];
        if(!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator)){Write("permission",new object[0],"逐应用网速需要以管理员身份运行 PULSE");return 0;}
        try {
            PulseNetwork.Start(pid);Write("live",new object[0]);
            while(Alive(pid)&&!File.Exists(Path.Combine(Folder,".pulse-network.stop"))){Thread.Sleep(3000);if(PulseNetwork.Error!=null)throw new Exception(PulseNetwork.Error);var apps=Array.ConvertAll(PulseNetwork.Sample(),x=>new{name=x.Name,download=x.Download,upload=x.Upload,value=x.Value});Write("live",apps);}
            return 0;
        }catch(Exception e){Write("error",new object[0],e.Message);return 1;}finally{PulseNetwork.Stop();}
    }
}
