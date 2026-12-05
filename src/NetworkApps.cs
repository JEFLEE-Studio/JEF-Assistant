using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Diagnostics.Tracing.Session;
using Microsoft.Diagnostics.Tracing.Parsers;

public sealed class PulseAppTraffic {
    public string Name { get; set; }
    public double Download { get; set; }
    public double Upload { get; set; }
    public double Value { get { return Download + Upload; } }
}
public static class PulseNetwork {
    private sealed class Counter { public long Rx; public long Tx; public string Name; }
    private static readonly ConcurrentDictionary<int, Counter> Counts = new ConcurrentDictionary<int, Counter>();
    private static TraceEventSession Session;
    private static Task Reader;
    private static readonly Stopwatch Elapsed = Stopwatch.StartNew();
    private static long PreviousTime;
    public static string Error = null;
    public static int EventsLost { get { return Session == null ? 0 : Session.EventsLost; } }
    public static void Start(int parentPid) {
        Session = new TraceEventSession("PulseAppNetwork-" + parentPid);
        Session.StopOnDispose = true;
        Session.EnableKernelProvider(KernelTraceEventParser.Keywords.NetworkTCPIP);
        var kernel = Session.Source.Kernel;
        kernel.TcpIpSend += e => Record(e.ProcessID, e.size, false);
        kernel.TcpIpRecv += e => Record(e.ProcessID, e.size, true);
        kernel.TcpIpSendIPV6 += e => Record(e.ProcessID, e.size, false);
        kernel.TcpIpRecvIPV6 += e => Record(e.ProcessID, e.size, true);
        kernel.UdpIpSend += e => Record(e.ProcessID, e.size, false);
        kernel.UdpIpRecv += e => Record(e.ProcessID, e.size, true);
        kernel.UdpIpSendIPV6 += e => Record(e.ProcessID, e.size, false);
        kernel.UdpIpRecvIPV6 += e => Record(e.ProcessID, e.size, true);
        PreviousTime = Elapsed.ElapsedMilliseconds;
        Reader = Task.Run(() => { try { Session.Source.Process(); } catch (Exception e) { Error=e.Message; } });
    }
    private static void Record(int pid, int size, bool incoming) {
        if (pid <= 0 || size < 0) return;
        Counter c = Counts.GetOrAdd(pid, id => {
            string name;
            try { using(var p=Process.GetProcessById(id)) name=p.ProcessName; }
            catch { name="PID " + id; }
            return new Counter { Name=name };
        });
        if (incoming) Interlocked.Add(ref c.Rx,size); else Interlocked.Add(ref c.Tx,size);
    }
    public static PulseAppTraffic[] Sample() {
        long now=Elapsed.ElapsedMilliseconds;
        double seconds=(now-PreviousTime)/1000.0;
        PreviousTime=now;
        var byName=new Dictionary<string,PulseAppTraffic>(StringComparer.OrdinalIgnoreCase);
        foreach (var pair in Counts) {
            var counter=pair.Value;
            long rx=Interlocked.Exchange(ref counter.Rx,0), tx=Interlocked.Exchange(ref counter.Tx,0);
            if (rx==0 && tx==0) {
                try { using(var p=Process.GetProcessById(pair.Key)) { if(p.HasExited) { Counter ignored; Counts.TryRemove(pair.Key,out ignored); } } }
                catch { Counter ignored; Counts.TryRemove(pair.Key,out ignored); }
                continue;
            }
            PulseAppTraffic app;
            if (!byName.TryGetValue(counter.Name,out app)) { app=new PulseAppTraffic {Name=counter.Name}; byName.Add(counter.Name,app); }
            if (seconds>0) { app.Download+=rx/seconds; app.Upload+=tx/seconds; }
        }
        return byName.Values.OrderByDescending(a=>a.Value).Take(3).ToArray();
    }
    public static void Stop() { if(Session!=null) { Session.Dispose(); Session=null; } }
}
