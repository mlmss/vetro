using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading;

// One-shot, opt-in Tizen Sensor C API probe. Never sets sensor attributes,
// timers, power state or native Art configuration. A listener can nonetheless
// activate a sensor; the fixed deadline and cleanup are intentional.
internal static class Program
{
    const string Lib = "libcapi-system-sensor.so.0.2.5";
    const string Glib = "libglib-2.0.so.0";
    const int AllSensors = -1;
    const int DurationMs = 30000;
    const int MaxSamples = 160;

    [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)] static extern int sensor_get_sensor_list(int type, out IntPtr list, out int count);
    [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)] static extern int sensor_get_name(IntPtr sensor, out IntPtr name);
    [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)] static extern int sensor_get_type(IntPtr sensor, out int type);
    [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)] static extern int sensor_create_listener(IntPtr sensor, out IntPtr listener);
    [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)] static extern int sensor_destroy_listener(IntPtr listener);
    [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)] static extern int sensor_listener_start(IntPtr listener);
    [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)] static extern int sensor_listener_stop(IntPtr listener);
    [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)] static extern int sensor_listener_set_event_cb(IntPtr listener, uint interval, EventCallback callback, IntPtr user);
    [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)] static extern int sensor_listener_unset_event_cb(IntPtr listener);
    [DllImport("libc.so.6", CallingConvention=CallingConvention.Cdecl)] static extern void free(IntPtr p);
    [DllImport(Glib, CallingConvention=CallingConvention.Cdecl)] static extern int g_main_context_iteration(IntPtr context, int mayBlock);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void EventCallback(IntPtr sensor, IntPtr data, IntPtr user);
    // Matches the public TizenFX sensor_event_s interop structure.
    [StructLayout(LayoutKind.Sequential)] struct SensorEvent
    {
        public int accuracy;
        public ulong timestamp;
        public int value_count;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst=16)] public float[] values;
    }
    sealed class Sensor
    {
        public int Index;
        public int Type;
        public string Name;
        public IntPtr Handle;
        // These three TV-specific type IDs were enumerated on the target TV.
        // Their meaning is deliberately unknown until controlled light tests.
        public bool UnclassifiedTv => Type == 1282 || Type == 1283 || Type == 1284;
        public bool Candidate => UnclassifiedTv || Type == 7 || Name.IndexOf("motion",StringComparison.OrdinalIgnoreCase)>=0 ||
            Name.IndexOf("radar",StringComparison.OrdinalIgnoreCase)>=0 || Name.IndexOf("light",StringComparison.OrdinalIgnoreCase)>=0 ||
            Name.IndexOf("illumination",StringComparison.OrdinalIgnoreCase)>=0 || Name.IndexOf("presence",StringComparison.OrdinalIgnoreCase)>=0;
        public object Public() => new {index=Index,type=Type,name=Name,candidate=Candidate,unclassifiedTv=UnclassifiedTv};
    }
    static void Check(int code,string operation) { if(code!=0) throw new InvalidOperationException(operation+": "+code.ToString(CultureInfo.InvariantCulture)); }
    static List<Sensor> Inventory()
    {
        IntPtr list=IntPtr.Zero; int count=0;
        try {
            Check(sensor_get_sensor_list(AllSensors,out list,out count),"sensor_get_sensor_list");
            if(count<0||count>256||(count>0&&list==IntPtr.Zero))throw new InvalidOperationException("Invalid sensor list");
            var result=new List<Sensor>();
            for(int i=0;i<count;i++){
                IntPtr handle=Marshal.ReadIntPtr(list,i*IntPtr.Size);if(handle==IntPtr.Zero)continue;
                int type;if(sensor_get_type(handle,out type)!=0)continue;
                IntPtr name=IntPtr.Zero; string text="";
                try {if(sensor_get_name(handle,out name)==0&&name!=IntPtr.Zero)text=Marshal.PtrToStringAnsi(name)??"";}
                finally {if(name!=IntPtr.Zero)free(name);}
                if(text.Length>128)text=text.Substring(0,128);
                result.Add(new Sensor{Index=i,Type=type,Name=text,Handle=handle});
            }
            return result;
        } finally {if(list!=IntPtr.Zero)free(list);}
    }
    static object Sample(Sensor sensor)
    {
        IntPtr listener=IntPtr.Zero;
        bool registered=false,started=false;
        int stop=0,unset=0,destroy=0,invalid=0,dropped=0;
        var samples=new List<object>(); var watch=new Stopwatch();
        EventCallback callback=(s,p,u)=>{
            if(p==IntPtr.Zero)return;
            lock(samples){
                if(samples.Count>=MaxSamples){dropped++;return;}
                try {
                    var e=Marshal.PtrToStructure<SensorEvent>(p);
                    if(e.value_count<1||e.value_count>16||e.values==null){invalid++;return;}
                    var values=new List<float>();
                    for(int i=0;i<e.value_count;i++){float v=e.values[i];if(float.IsNaN(v)||float.IsInfinity(v)){invalid++;return;}values.Add(v);}
                    samples.Add(new{elapsedMs=watch.ElapsedMilliseconds,deviceTimestamp=e.timestamp.ToString(CultureInfo.InvariantCulture),accuracy=e.accuracy,values=values});
                }catch(Exception){invalid++;}
            }
        };
        try {
            Check(sensor_create_listener(sensor.Handle,out listener),"sensor_create_listener");
            Check(sensor_listener_set_event_cb(listener,500,callback,IntPtr.Zero),"sensor_listener_set_event_cb");registered=true;
            watch.Start();Check(sensor_listener_start(listener),"sensor_listener_start");started=true;
            while(watch.ElapsedMilliseconds<DurationMs){
                // Tizen callbacks can be delivered through GLib's default main context.
                for(int i=0;i<16&&g_main_context_iteration(IntPtr.Zero,0)!=0;i++){}
                Thread.Sleep(20);
            }
        }finally{
            if(started)stop=sensor_listener_stop(listener);
            if(registered)unset=sensor_listener_unset_event_cb(listener);
            if(listener!=IntPtr.Zero)destroy=sensor_destroy_listener(listener);
            GC.KeepAlive(callback);
        }
        lock(samples)return new{mode="sample",sensor=sensor.Public(),durationMs=watch.ElapsedMilliseconds,samples,invalid,dropped,cleanup=new{stop,unset,destroy},verifiedMeaning=false};
    }
    // The stream only observes both sensors. It cannot issue TV commands.
    // The service closes the loopback connection on disable; the helper also
    // has a hard per-session lifetime of two or twelve hours. No sensor attributes or system state writes.
    static void StreamSensors(int port, string token, int seconds)
    {
        if((seconds!=7200&&seconds!=43200)||port<1024||port>65535||token.Length!=48||!System.Text.RegularExpressions.Regex.IsMatch(token,"^[0-9a-f]{48}$"))
            throw new InvalidOperationException("Invalid stream arguments");
        var sensors=Inventory();
        var motion=sensors.FindAll(s=>s.Type==1281&&s.Name=="MOTION_RF");
        var light=sensors.FindAll(s=>s.Type==1284&&s.Name=="tv");
        if(motion.Count!=1||light.Count!=1)throw new InvalidOperationException("Expected unique verified TV sensors");
        var watch=Stopwatch.StartNew();
        var handles=new IntPtr[2];var registered=new bool[2];var started=new bool[2];
        var callbacks=new EventCallback[2];var last=new long[]{-1,-1};var values=new float[2];
        try {
            for(int i=0;i<2;i++){
                int channel=i;
                callbacks[i]=(s,p,u)=>{
                    if(p==IntPtr.Zero)return;
                    try{
                        var e=Marshal.PtrToStructure<SensorEvent>(p);
                        if(e.accuracy<2||e.values==null||e.value_count!=(channel==0?1:4))return;
                        float v=e.values[0];if(float.IsNaN(v)||float.IsInfinity(v)||v<0||(channel==0&&v!=0&&v!=1))return;
                        lock(last){values[channel]=v;last[channel]=watch.ElapsedMilliseconds;}
                    }catch(Exception){}
                };
                Check(sensor_create_listener(i==0?motion[0].Handle:light[0].Handle,out handles[i]),"sensor_create_listener");
                Check(sensor_listener_set_event_cb(handles[i],500,callbacks[i],IntPtr.Zero),"sensor_listener_set_event_cb");registered[i]=true;
                Check(sensor_listener_start(handles[i]),"sensor_listener_start");started[i]=true;
            }
            using(var tcp=new System.Net.Sockets.TcpClient()){
                tcp.SendTimeout=1000;tcp.Connect("127.0.0.1",port);
                using(var writer=new System.IO.StreamWriter(tcp.GetStream(),new System.Text.UTF8Encoding(false)) {AutoFlush=true}){
                    writer.WriteLine(token);
                    long next=0;
                    while(watch.ElapsedMilliseconds<(long)seconds*1000){
                        for(int i=0;i<16&&g_main_context_iteration(IntPtr.Zero,0)!=0;i++){}
                        long now=watch.ElapsedMilliseconds;
                        if(now>=next){
                            next=now+500;
                            lock(last){
                                if(last[0]>=0&&last[1]>=0)
                                    writer.WriteLine(JsonSerializer.Serialize(new{motion=values[0],light=values[1],motionAge=now-last[0],lightAge=now-last[1]}));
                            }
                        }
                        if(tcp.Client.Poll(0,System.Net.Sockets.SelectMode.SelectRead)&&tcp.Available==0)break;
                        Thread.Sleep(20);
                    }
                }
            }
        }finally{
            for(int i=1;i>=0;i--){
                if(started[i])sensor_listener_stop(handles[i]);
                if(registered[i])sensor_listener_unset_event_cb(handles[i]);
                if(handles[i]!=IntPtr.Zero)sensor_destroy_listener(handles[i]);
            }
            GC.KeepAlive(callbacks);
        }
    }

    static int Main(string[] args)
    {
        try {
            if(args.Length==4&&args[0]=="stream"&&int.TryParse(args[1],out int port)&&int.TryParse(args[3],out int seconds)){StreamSensors(port,args[2],seconds);return 0;}
            if(args.Length==1&&args[0]=="list") {
                var pub=new List<object>();
                foreach(var s in Inventory())pub.Add(s.Public());
                Console.WriteLine(JsonSerializer.Serialize(new{mode="list",sensors=pub}));return 0;
            }
            if(args.Length==3&&args[0]=="sample"&&int.TryParse(args[1],out int type)&&int.TryParse(args[2],out int index)){
                var match=Inventory().Find(s=>s.Type==type&&s.Index==index&&s.Candidate);
                if(match==null)throw new InvalidOperationException("Selected sensor missing or not an eligible diagnostic candidate; list again");
                Console.WriteLine(JsonSerializer.Serialize(Sample(match)));return 0;
            }
            throw new InvalidOperationException("Expected list or sample TYPE INDEX");
        }catch(Exception e){Console.Error.WriteLine(e.GetType().Name+": "+e.Message);return 1;}
    }
}
