using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;

public sealed class PulseUsage { public string name {get;set;} public double value {get;set;} }
public sealed class PulsePerfSnapshot {
    public PulseUsage[] Cpu {get;set;} public PulseUsage[] Gpu {get;set;} public PulseUsage[] Memory {get;set;}
    public double? GpuUsage {get;set;} public double? Shared {get;set;} public double? Dedicated {get;set;}
    public double? DiskRead {get;set;} public double? DiskWrite {get;set;}
    public bool CpuAvailable {get;set;} public bool GpuAvailable {get;set;} public bool MemoryAvailable {get;set;} public int Processes {get;set;}
}
public static class PulseCounters {
    [DllImport("pdh.dll",CharSet=CharSet.Unicode)] static extern uint PdhOpenQuery(string path,IntPtr user,out IntPtr query);
    [DllImport("pdh.dll",CharSet=CharSet.Unicode)] static extern uint PdhAddEnglishCounter(IntPtr query,string path,IntPtr user,out IntPtr counter);
    [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr query);
    [DllImport("pdh.dll",CharSet=CharSet.Unicode)] static extern uint PdhGetFormattedCounterArray(IntPtr counter,uint format,ref uint size,ref uint count,IntPtr items);
    [DllImport("pdh.dll")] static extern uint PdhCloseQuery(IntPtr query);
    [StructLayout(LayoutKind.Sequential)] struct Value { public uint Status; public double Number; }
    [StructLayout(LayoutKind.Sequential)] struct Item { public IntPtr Name; public Value Value; }
    static IntPtr Query;
    static readonly Dictionary<string,IntPtr> Handles=new Dictionary<string,IntPtr>();
    static readonly Regex GpuPattern=new Regex(@"^pid_(\d+)_(.+)$",RegexOptions.Compiled);
    public static void Start() {
        if(PdhOpenQuery(null,IntPtr.Zero,out Query)!=0)return;
        Add("cpu",@"\Process(*)\% Processor Time"); Add("pid",@"\Process(*)\ID Process");
        Add("memory",@"\Process(*)\Working Set - Private");
        Add("gpu",@"\GPU Engine(*)\Utilization Percentage");
        Add("shared",@"\GPU Adapter Memory(*)\Shared Usage"); Add("dedicated",@"\GPU Adapter Memory(*)\Dedicated Usage");
        Add("read",@"\PhysicalDisk(*)\Disk Read Bytes/sec"); Add("write",@"\PhysicalDisk(*)\Disk Write Bytes/sec");
        PdhCollectQueryData(Query);
    }
    static void Add(string key,string path) { IntPtr counter; if(PdhAddEnglishCounter(Query,path,IntPtr.Zero,out counter)==0)Handles[key]=counter; }
    static Dictionary<string,double> Read(string key) {
        var result=new Dictionary<string,double>(StringComparer.OrdinalIgnoreCase); IntPtr handle;
        if(!Handles.TryGetValue(key,out handle))return result;
        uint size=0,count=0;
        uint status=PdhGetFormattedCounterArray(handle,0x8200,ref size,ref count,IntPtr.Zero);
        if(status!=0x800007D2 || size==0 || size>16*1024*1024)return result;
        IntPtr buffer=Marshal.AllocHGlobal((int)size);
        try {
            if(PdhGetFormattedCounterArray(handle,0x8200,ref size,ref count,buffer)!=0)return result;
            int stride=Marshal.SizeOf(typeof(Item));
            for(int i=0;i<count;i++) {
                var item=(Item)Marshal.PtrToStructure(IntPtr.Add(buffer,i*stride),typeof(Item));
                if(item.Value.Status<=1 && !Double.IsNaN(item.Value.Number) && item.Value.Number>=0) {
                    string name=Marshal.PtrToStringUni(item.Name), unique=name;int duplicate=0;
                    // PDH returns duplicate process instance names without # indices.
                    // Preserve their order in both CPU and PID arrays before joining.
                    while(result.ContainsKey(unique))unique=name+"#"+(++duplicate);
                    result[unique]=item.Value.Number;
                }
            }
        } finally {Marshal.FreeHGlobal(buffer);}
        return result;
    }
    static void AddValue(Dictionary<string,double> values,string key,double value) { double old;values.TryGetValue(key,out old);values[key]=old+value; }
    static PulseUsage[] Top(Dictionary<string,double> values) {return values.OrderByDescending(x=>x.Value).Take(3).Select(x=>new PulseUsage{name=x.Key,value=Math.Min(100,x.Value)}).ToArray();}
    static double? Total(Dictionary<string,double> values) {return values.Count>0 ? (double?)values.Values.Sum() : null;}
    public static PulsePerfSnapshot Sample(int logicalCount) {
        if(Query!=IntPtr.Zero)PdhCollectQueryData(Query);
        var cpu=Read("cpu");var pids=Read("pid");var gpu=Read("gpu");var memory=Read("memory");
        var pidNames=new Dictionary<int,string>();var cpuApps=new Dictionary<string,double>(StringComparer.OrdinalIgnoreCase);
        var memoryApps=new Dictionary<string,double>(StringComparer.OrdinalIgnoreCase);
        foreach(var pair in pids) {
            if(pair.Key=="_Total" || pair.Value<=0)continue;
            string name=Regex.Replace(pair.Key,@"#\d+$","");pidNames[(int)pair.Value]=name;
            double value;if(cpu.TryGetValue(pair.Key,out value))AddValue(cpuApps,name,value/Math.Max(1,logicalCount));
            if(memory.TryGetValue(pair.Key,out value))AddValue(memoryApps,name,value);
        }
        var engines=new Dictionary<string,double>();var appEngines=new Dictionary<string,double>();
        foreach(var pair in gpu) {
            var match=GpuPattern.Match(pair.Key);if(!match.Success)continue;
            string engine=match.Groups[2].Value;AddValue(engines,engine,pair.Value);
            int pid=Int32.Parse(match.Groups[1].Value);string name;
            if(!pidNames.TryGetValue(pid,out name))name="PID "+pid;
            AddValue(appEngines,name+"|"+engine,pair.Value);
        }
        var gpuApps=new Dictionary<string,double>(StringComparer.OrdinalIgnoreCase);
        foreach(var pair in appEngines) {string name=pair.Key.Split('|')[0];double old;if(!gpuApps.TryGetValue(name,out old)||pair.Value>old)gpuApps[name]=pair.Value;}
        double read,write;bool hasRead=Read("read").TryGetValue("_Total",out read),hasWrite=Read("write").TryGetValue("_Total",out write);
        return new PulsePerfSnapshot {
            Cpu=Top(cpuApps),Gpu=Top(gpuApps),CpuAvailable=cpuApps.Count>0,GpuAvailable=gpu.Count>0,
            Memory=memoryApps.OrderByDescending(x=>x.Value).Take(3).Select(x=>new PulseUsage{name=x.Key,value=x.Value}).ToArray(),MemoryAvailable=memoryApps.Count>0,
            GpuUsage=engines.Count>0 ? (double?)Math.Min(100,engines.Values.Max()) : null,
            Shared=Total(Read("shared")),Dedicated=Total(Read("dedicated")),
            DiskRead=hasRead ? (double?)read : null,DiskWrite=hasWrite ? (double?)write : null,Processes=pidNames.Count
        };
    }
    public static void Stop() {if(Query!=IntPtr.Zero){PdhCloseQuery(Query);Query=IntPtr.Zero;}}
}
