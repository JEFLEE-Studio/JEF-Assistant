using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
[assembly:System.Reflection.AssemblyTitle("JEF assistant")]
[assembly:System.Reflection.AssemblyVersion("1.22.0.0")]
static class DesktopProgram {
    internal const string Title="JEF Assistant 公开版";
    internal static readonly string Root=AppDomain.CurrentDomain.BaseDirectory;
    internal static string Home;
    internal static string GetArg(string[] args,string key){int index=Array.IndexOf(args,key);return index>=0&&index+1<args.Length ? args[index+1] : null;}
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindow(string cls,string title);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window,int command);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern int SetCurrentProcessExplicitAppUserModelID(string id);
    [STAThread] static int Main(string[] args){
        Home=Environment.GetEnvironmentVariable("PULSE_HOME");
        if(String.IsNullOrWhiteSpace(Home))Home=(Directory.Exists(@"D:\") ? @"D:\JEF Assistant Public" : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"JEF-Assistant-Public"));
        Directory.CreateDirectory(Home);
        if(args.Contains("--self-test"))return SelfTest(args).GetAwaiter().GetResult();
        bool owned=false;
        using(var mutex=new Mutex(false,"Local\\PULSE.DesktopWidget.v1")){
            try{owned=mutex.WaitOne(0);}catch(AbandonedMutexException){owned=true;}
            if(!owned){var handle=FindWindow(null,Title);if(handle!=IntPtr.Zero){ShowWindow(handle,9);SetForegroundWindow(handle);}return 0;}
            try {
                SetProcessDPIAware();SetCurrentProcessExplicitAppUserModelID("JEF.Public.Assistant");
                Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new PulseWindow());return 0;
            }catch(Exception e){MessageBox.Show(e.Message,Title);return 1;}finally{mutex.ReleaseMutex();}
        }
    }
    static async Task<int> SelfTest(string[] args){
        var report=new System.Collections.Generic.Dictionary<string,object>();int code=0;
        using(var server=new LocalServer()){
            try{
                report["icon"]=File.Exists(Path.Combine(Root,"pulse.ico"));
                string browser;try{browser=CoreWebView2Environment.GetAvailableBrowserVersionString();}catch{browser="not-installed; browser fallback available";}
                report["webview2"]=browser;
                await server.Start();report["url"]=server.Url;
                report["node"]=Path.GetFullPath(server.NodePath).StartsWith(Root,StringComparison.OrdinalIgnoreCase);
                using(var client=new WebClient()){
                    client.Encoding=System.Text.Encoding.UTF8;
                    var json=new JavaScriptSerializer();
                    var state=json.Deserialize<System.Collections.Generic.Dictionary<string,object>>(await client.DownloadStringTaskAsync(server.Url+"/api/metrics"));
                    report["cpuThreads"]=((System.Collections.Generic.Dictionary<string,object>)state["cpu"])["threads"];
                    report["mode"]=state["mode"];
                    string html=await client.DownloadStringTaskAsync(server.Url+"/");
                    report["ui"]=html.Contains("networkApps")&&html.Contains("memoryApps")&&html.Contains("modeButton");
                    if(!(bool)report["ui"])throw new Exception("Packaged UI assets are incomplete");
                    report["accountPanel"]=html.Contains("accountTodayTokens")&&html.Contains("accountRunway")&&html.Contains("cloud.js");
                    if(!(bool)report["accountPanel"])throw new Exception("Account panel assets are incomplete");
                    string accountStyles=await client.DownloadStringTaskAsync(server.Url+"/cloud.css");
                    report["accountGrouping"]=html.Contains("accountTodayCost")&&html.Contains("accountFinanceTitle")&&html.Contains("accountUsageTitle")&&accountStyles.Contains(".account-groups");
                    if(!(bool)report["accountGrouping"])throw new Exception("Account categories or daily spending are missing");
                    var account=json.Deserialize<System.Collections.Generic.Dictionary<string,object>>(await client.DownloadStringTaskAsync(server.Url+"/api/coolstart"));
                    report["accountState"]=account["status"];
                    string shortcut=Path.Combine(Home,"PULSE-test.lnk");WriteShortcut(shortcut);report["shortcut"]=File.Exists(shortcut)&&new FileInfo(shortcut).Length>0;
                    var request=(HttpWebRequest)WebRequest.Create(server.Url+"/api/events");request.Timeout=20000;
                    using(var response=await request.GetResponseAsync())using(var reader=new StreamReader(response.GetResponseStream())){
                        var deadline=DateTime.UtcNow.AddSeconds(30);bool hardware=false;
                        while(DateTime.UtcNow<deadline){string line=await reader.ReadLineAsync();if(line==null)break;if(!line.StartsWith("data: "))continue;
                            var snapshot=json.Deserialize<System.Collections.Generic.Dictionary<string,object>>(line.Substring(6));
                            var status=(System.Collections.Generic.Dictionary<string,object>)snapshot["collector"];
                            if((string)status["status"]=="live"){
                                var hw=(System.Collections.Generic.Dictionary<string,object>)snapshot["hardware"];
                                var sampling=(System.Collections.Generic.Dictionary<string,object>)hw["sampling"];
                                if((bool)sampling["nativeCounters"]){
                                    hardware=true;report["nativeCounters"]=true;report["rankingSeconds"]=sampling["rankingSeconds"];
                                    var top=(System.Collections.Generic.Dictionary<string,object>)hw["topApps"];
                                    var battery=hw["battery"] as System.Collections.Generic.Dictionary<string,object>;
                                    if(battery!=null){
                                        object health;
                                        if(!battery.TryGetValue("healthPercent",out health))throw new Exception("Battery health calculation is missing");
                                        report["batteryHealthAvailable"]=health!=null;
                                        if(health!=null){
                                            double expected=Convert.ToDouble(battery["fullMWh"])/Convert.ToDouble(battery["designMWh"])*100;
                                            if(Math.Abs(Convert.ToDouble(health)-expected)>0.000001)throw new Exception("Battery health does not match capacity ratio");
                                            report["batteryHealthPercent"]=health;report["batteryDesignMWh"]=battery["designMWh"];report["batteryFullMWh"]=battery["fullMWh"];
                                        }
                                    }
                                    report["memoryRankingAvailable"]=top["memoryAvailable"];
                                    var memory=top["memory"] as System.Collections.IList;
                                    report["memoryRankingCount"]=memory==null ? 0 : memory.Count;
                                    if((bool)top["memoryAvailable"]){
                                        if(memory==null||memory.Count==0||memory.Count>3)throw new Exception("Memory ranking is incomplete");
                                        double previous=Double.MaxValue;
                                        foreach(var item in memory){var app=(System.Collections.Generic.Dictionary<string,object>)item;double value=Convert.ToDouble(app["value"]);if(value<=100||value>previous||String.IsNullOrWhiteSpace((string)app["name"]))throw new Exception("Memory ranking has invalid byte values or ordering");previous=value;}
                                        report["memoryRankingBytes"]=true;
                                    }
                                    break;
                                }
                            }
                        }
                        if(!hardware)throw new Exception("Hardware sampling did not become ready");
                    }
                }
                await server.Stop();report["shutdown"]=server.Exited;
                report["ok"]=true;
            }catch(Exception e){report["ok"]=false;report["error"]=e.ToString();code=1;}
            await server.Stop();
        }
        string output=GetArg(args,"--report")??Path.Combine(Home,"self-test.json");
        File.WriteAllText(output,new JavaScriptSerializer().Serialize(report));return code;
    }
    internal static void WriteShortcut(string file){
        Type type=Type.GetTypeFromProgID("WScript.Shell");object shell=Activator.CreateInstance(type);
        object link=type.InvokeMember("CreateShortcut",System.Reflection.BindingFlags.InvokeMethod,null,shell,new object[]{file});Type lt=link.GetType();
        try{
            lt.InvokeMember("TargetPath",System.Reflection.BindingFlags.SetProperty,null,link,new object[]{Application.ExecutablePath});
            lt.InvokeMember("WorkingDirectory",System.Reflection.BindingFlags.SetProperty,null,link,new object[]{Root});
            lt.InvokeMember("IconLocation",System.Reflection.BindingFlags.SetProperty,null,link,new object[]{Path.Combine(Root,"pulse.ico")+",0"});
            lt.InvokeMember("Description",System.Reflection.BindingFlags.SetProperty,null,link,new object[]{"JEF assistant · 电脑监控与办公助理"});
            lt.InvokeMember("Save",System.Reflection.BindingFlags.InvokeMethod,null,link,null);
        }finally{Marshal.FinalReleaseComObject(link);Marshal.FinalReleaseComObject(shell);}
    }
}
sealed class LocalServer:IDisposable {
    Process process;
    readonly string token=Guid.NewGuid().ToString("N")+Guid.NewGuid().ToString("N");
    public string Url {get;private set;}
    public string NodePath {get{return Path.Combine(DesktopProgram.Root,"runtime","node.exe");}}
    public bool Exited {get{return process==null||process.HasExited;}}
    public async Task Start(){
        int port;var listener=new TcpListener(IPAddress.Loopback,0);listener.Start();port=((IPEndPoint)listener.LocalEndpoint).Port;listener.Stop();
        Url="http://127.0.0.1:"+port;
        var start=new ProcessStartInfo(NodePath,"server.mjs");start.WorkingDirectory=DesktopProgram.Root;start.UseShellExecute=false;start.CreateNoWindow=true;
        start.RedirectStandardError=true;start.RedirectStandardOutput=true;
        string data=Path.Combine(DesktopProgram.Home,"data");Directory.CreateDirectory(data);
        start.EnvironmentVariables["PULSE_PORT"]=port.ToString();start.EnvironmentVariables["PULSE_DATA_DIR"]=data;
        start.EnvironmentVariables["PULSE_DESKTOP_TOKEN"]=token;start.EnvironmentVariables["PULSE_PARENT_PID"]=Process.GetCurrentProcess().Id.ToString();
        process=new Process();process.StartInfo=start;
        process.ErrorDataReceived+=(s,e)=>{if(e.Data!=null)try{File.AppendAllText(Path.Combine(data,"desktop-error.log"),e.Data+Environment.NewLine);}catch{}};
        process.Start();process.BeginErrorReadLine();process.BeginOutputReadLine();
        var until=DateTime.UtcNow.AddSeconds(20);
        while(DateTime.UtcNow<until){
            if(process.HasExited)throw new Exception("本地服务未能启动，可查看 JEF assistant 数据目录中的日志。");
            try{using(var client=new WebClient()){string result=await client.DownloadStringTaskAsync(Url+"/api/metrics");if(result.Contains("\"version\":1"))return;}}catch{}
            await Task.Delay(150);
        }
        throw new Exception("本地服务启动超时，请重新打开 JEF assistant。");
    }
    public async Task<bool> WantsRestart(){
        if(Url==null)return false;
        try{using(var client=new WebClient()){client.Headers["X-Pulse-Token"]=token;var data=new JavaScriptSerializer().Deserialize<System.Collections.Generic.Dictionary<string,object>>(await client.DownloadStringTaskAsync(Url+"/api/distribution?host=1"));return data.ContainsKey("restart")&&(bool)data["restart"];}}catch{return false;}
    }
    public async Task Stop(){
        if(process==null||process.HasExited)return;
        try{using(var client=new WebClient()){client.Headers["X-Pulse-Token"]=token;await Task.WhenAny(client.UploadStringTaskAsync(Url+"/api/desktop/shutdown","POST",""),Task.Delay(2500));}}catch{}
        if(!await Task.Run(()=>process.WaitForExit(6000))){try{process.Kill();}catch{}}
    }
    public void Dispose(){if(process!=null){if(!process.HasExited){try{process.Kill();}catch{}}process.Dispose();}}
}
sealed class PulseWindow:Form {
    readonly LocalServer server=new LocalServer();
    readonly NotifyIcon tray;
    readonly Label splash;
    WebView2 view;
    bool canClose=false,closing=false,restoreMaximized=false,restartForUpdate=false,updatePolling=false; System.Windows.Forms.Timer updatePoll;
    public PulseWindow(){
        Text=DesktopProgram.Title;Icon=new Icon(Path.Combine(DesktopProgram.Root,"pulse.ico"));BackColor=Color.FromArgb(11,14,19);
        var screen=Screen.FromPoint(Cursor.Position).WorkingArea;
        Size=new Size(Math.Min(1700,screen.Width-32),Math.Min(1080,screen.Height-32));MinimumSize=new Size(620,480);
        StartPosition=FormStartPosition.Manual;Location=new Point(screen.Left+(screen.Width-Width)/2,screen.Top+(screen.Height-Height)/2);
        if(screen.Width<=2560||screen.Height<=1200){WindowState=FormWindowState.Maximized;restoreMaximized=true;}
        splash=new Label{Dock=DockStyle.Fill,Text="JEF assistant\n\n正在唤醒你的设备…",ForeColor=Color.FromArgb(141,239,193),Font=new Font("Segoe UI",18),TextAlign=ContentAlignment.MiddleCenter};Controls.Add(splash);
        var menu=new ContextMenuStrip();menu.Items.Add("打开 JEF assistant",null,(s,e)=>Restore());menu.Items.Add("创建桌面快捷方式",null,(s,e)=>CreateShortcut());menu.Items.Add(new ToolStripSeparator());menu.Items.Add("退出并停止采集",null,(s,e)=>Close());
        tray=new NotifyIcon{Icon=Icon,Text=DesktopProgram.Title,ContextMenuStrip=menu,Visible=true};tray.DoubleClick+=(s,e)=>Restore();
        Resize+=(s,e)=>{if(WindowState==FormWindowState.Minimized){Hide();}else{restoreMaximized=WindowState==FormWindowState.Maximized;}};
        FormClosing+=OnClosing;Shown+=OnShown;
    }
    void Restore(){Show();WindowState=restoreMaximized ? FormWindowState.Maximized : FormWindowState.Normal;Activate();}
    async void OnShown(object sender,EventArgs args){
        try {
            await server.Start();if(closing)return;updatePoll=new System.Windows.Forms.Timer{Interval=1200};updatePoll.Tick+=async(s,e)=>{if(closing||updatePolling)return;updatePolling=true;try{if(await server.WantsRestart()){restartForUpdate=true;Close();}}finally{updatePolling=false;}};updatePoll.Start();
            try {
                var environment=await CoreWebView2Environment.CreateAsync(null,Path.Combine(DesktopProgram.Home,"browser"));
                if(closing)return;
                view=new WebView2{Dock=DockStyle.Fill,DefaultBackgroundColor=BackColor};Controls.Add(view);view.BringToFront();
                await view.EnsureCoreWebView2Async(environment);if(closing)return;
                view.CoreWebView2.Settings.AreDefaultContextMenusEnabled=false;
                view.CoreWebView2.Settings.IsPasswordAutosaveEnabled=false;
                view.CoreWebView2.Settings.IsGeneralAutofillEnabled=false;
                view.CoreWebView2.NewWindowRequested+=(s,e)=>{e.Handled=true;OpenExternal(e.Uri);};
                view.CoreWebView2.NavigationStarting+=(s,e)=>{if(!e.Uri.StartsWith(server.Url+"/",StringComparison.OrdinalIgnoreCase)&&e.Uri!=server.Url&&e.Uri!="about:blank"){e.Cancel=true;OpenExternal(e.Uri);}};
                view.CoreWebView2.DocumentTitleChanged+=(s,e)=>{Text=DesktopProgram.Title;};
                view.Source=new Uri(server.Url);splash.Hide();
            }catch(WebView2RuntimeNotFoundException){
                Process.Start(new ProcessStartInfo(server.Url){UseShellExecute=true});splash.Text="JEF assistant 已在默认浏览器中打开\n\n此窗口可最小化到托盘；退出时会停止采集。";
            }
        }catch(Exception e){splash.Text="JEF assistant 暂时无法打开\n\n"+e.Message;}
    }
    void OpenExternal(string url){Uri parsed;if(Uri.TryCreate(url,UriKind.Absolute,out parsed)&&(parsed.Scheme=="https"||parsed.Scheme=="http"))try{Process.Start(new ProcessStartInfo(url){UseShellExecute=true});}catch{}}
    void CreateShortcut(){
        try {
            string file=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),"JEF assistant.lnk");
            DesktopProgram.WriteShortcut(file);
            tray.ShowBalloonTip(2500,"桌面入口已创建","以后双击薄荷绿脉搏图标即可打开。",ToolTipIcon.Info);
        }catch(Exception e){MessageBox.Show("未能创建快捷方式："+e.Message,DesktopProgram.Title);}
    }
    async void OnClosing(object sender,FormClosingEventArgs e){
        if(canClose)return;e.Cancel=true;if(closing)return;closing=true;
        if(view!=null)view.Dispose();splash.Show();splash.Text="正在停止采集…";
                if(updatePoll!=null){updatePoll.Stop();updatePoll.Dispose();}
        await server.Stop();server.Dispose();
        if(restartForUpdate){
            var start=new ProcessStartInfo(Path.Combine(DesktopProgram.Root,"runtime","node.exe"),"distribution-runtime.mjs --restart-after "+Process.GetCurrentProcess().Id);
            start.WorkingDirectory=DesktopProgram.Root;start.UseShellExecute=false;start.CreateNoWindow=true;
            start.EnvironmentVariables["PULSE_HOME"]=DesktopProgram.Home;start.EnvironmentVariables["PULSE_DATA_DIR"]=Path.Combine(DesktopProgram.Home,"data");
            try{Process.Start(start);}catch{MessageBox.Show("更新已下载，请退出后重新打开 JEF Assistant。",DesktopProgram.Title);}
        }
        tray.Visible=false;tray.Dispose();canClose=true;Close();
    }
}

