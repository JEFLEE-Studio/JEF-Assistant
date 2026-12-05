using System;
using System.IO;
using System.IO.Compression;
using System.Diagnostics;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;
[assembly:System.Reflection.AssemblyTitle("JEF assistant")]
[assembly:System.Reflection.AssemblyDescription("JEF assistant Windows 助理")]
[assembly:System.Reflection.AssemblyVersion("1.22.0.0")]
static class Bootstrap {
    static string Quote(string s){return "\""+s.Replace("\"","\\\"")+"\"";}
    [STAThread] static int Main(string[] args){
        try {
            string source=System.Reflection.Assembly.GetExecutingAssembly().Location;
            string home=Environment.GetEnvironmentVariable("PULSE_HOME");
            if(String.IsNullOrWhiteSpace(home))home=(Directory.Exists(@"D:\") ? @"D:\JEF Assistant Public" : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"JEF-Assistant-Public"));
            home=Path.GetFullPath(home);
            string folder;
            using(var stream=File.OpenRead(source))using(var reader=new BinaryReader(stream)){
                if(stream.Length<56)throw new Exception("程序文件不完整，请重新接收原文件。");
                stream.Seek(-56,SeekOrigin.End);
                if(Encoding.ASCII.GetString(reader.ReadBytes(8))!="PLSPKG01")throw new Exception("程序文件不完整，请重新接收原文件。");
                long offset=reader.ReadInt64(),length=reader.ReadInt64();byte[] hash=reader.ReadBytes(32);
                if(offset<1024||length<=0||offset+length!=stream.Length-56)throw new Exception("程序文件校验失败。");
                string id=BitConverter.ToString(hash).Replace("-","").ToLowerInvariant();
                folder=Path.Combine(home,"versions",id.Substring(0,16));
                using(var gate=new Mutex(false,"Local\\PULSE.Extract."+id.Substring(0,16))){
                    try{if(!gate.WaitOne(60000))throw new Exception("另一个 JEF assistant 正在准备运行，请稍后再试。");}catch(AbandonedMutexException){}
                    try {
                        string marker=Path.Combine(folder,".ready");
                        if(!File.Exists(marker)||File.ReadAllText(marker)!=id){
                            string staging=folder+".stage-"+Guid.NewGuid().ToString("N");
                            Directory.CreateDirectory(staging);
                            try {
                                string archive=Path.Combine(staging,"contents.zip");stream.Position=offset;
                                using(var output=File.Create(archive)){byte[] buffer=new byte[65536];long left=length;while(left>0){int got=stream.Read(buffer,0,(int)Math.Min(buffer.Length,left));if(got==0)throw new EndOfStreamException();output.Write(buffer,0,got);left-=got;}}
                                using(var sha=SHA256.Create())using(var input=File.OpenRead(archive))if(!sha.ComputeHash(input).SequenceEqual(hash))throw new Exception("文件传输不完整，校验未通过。请重新接收。");
                                string content=Path.Combine(staging,"app");Directory.CreateDirectory(content);
                                using(var zip=ZipFile.OpenRead(archive)){
                                    if(zip.Entries.Count>30000)throw new Exception("程序包内容异常。");long total=0;
                                    foreach(var entry in zip.Entries){
                                        total+=entry.Length;if(total>2500L*1024*1024)throw new Exception("程序包内容过大。");
                                        string target=Path.GetFullPath(Path.Combine(content,entry.FullName.Replace('/',Path.DirectorySeparatorChar)));
                                        if(!target.StartsWith(content+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new Exception("程序包路径异常。");
                                        if(entry.Name.Length==0){Directory.CreateDirectory(target);continue;}
                                        Directory.CreateDirectory(Path.GetDirectoryName(target));
                                        using(var input=entry.Open())using(var output=new FileStream(target,FileMode.CreateNew))input.CopyTo(output);
                                    }
                                }
                                File.Delete(archive);File.WriteAllText(Path.Combine(staging,".ready"),id);
                                Directory.CreateDirectory(Path.GetDirectoryName(folder));
                                if(Directory.Exists(folder))throw new Exception("缓存文件不完整，请从设置中清理旧版后重试。");
                                Directory.Move(staging,folder);
                            }catch{try{Directory.Delete(staging,true);}catch{}throw;}
                        }
                    }finally{gate.ReleaseMutex();}
                }
            }
            if(!args.Contains("--self-test")){
                var updateStart=new ProcessStartInfo(Path.Combine(folder,"app","runtime","node.exe"),"distribution-runtime.mjs --apply-update");
                updateStart.WorkingDirectory=Path.Combine(folder,"app");updateStart.UseShellExecute=false;updateStart.CreateNoWindow=true;
                updateStart.EnvironmentVariables["PULSE_HOME"]=home;updateStart.EnvironmentVariables["PULSE_DATA_DIR"]=Path.Combine(home,"data");
                using(var pending=Process.Start(updateStart)){if(pending.WaitForExit(30000)&&pending.ExitCode==10)return 0;}
            }
            var start=new ProcessStartInfo(Path.Combine(folder,"app","Pulse.App.exe"));
            start.UseShellExecute=false;start.WorkingDirectory=Path.GetDirectoryName(start.FileName);
            start.EnvironmentVariables["PULSE_HOME"]=home;
            start.Arguments="--launcher "+Quote(source)+" "+String.Join(" ",args.Select(Quote));
            using(var process=Process.Start(start)){
                if(args.Contains("--self-test")){if(!process.WaitForExit(90000)){process.Kill();return 3;}return process.ExitCode;}
            }
            return 0;
        }catch(Exception e){if(args.Contains("--self-test")){Console.Error.WriteLine(e);return 1;}MessageBox.Show(e.Message,"JEF assistant 无法启动",MessageBoxButtons.OK,MessageBoxIcon.Information);return 1;}
    }
}

