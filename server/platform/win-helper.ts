// PowerShell helper. It stays open and answers one JSON line for each request, so the dial is fast.
// The C# must stay at C# 5, because Windows PowerShell 5.1 compiles it.
export const CSHARP = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Panel {
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int flow, int mask, out IMMDeviceCollection col);
    [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice dev);
  }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection {
    [PreserveSig] int GetCount(out uint n);
    [PreserveSig] int Item(uint i, out IMMDevice dev);
  }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
    [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore store);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
  }
  [StructLayout(LayoutKind.Sequential)] struct PropertyKey { public Guid fmt; public int pid; }
  [StructLayout(LayoutKind.Sequential)] struct PropVariant { public ushort vt; public ushort r1; public ushort r2; public ushort r3; public IntPtr p; public IntPtr p2; }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    [PreserveSig] int GetCount(out int n);
    [PreserveSig] int GetAt(int i, out PropertyKey key);
    [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant v);
  }
  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    [PreserveSig] int RegisterControlChangeNotify(IntPtr p);
    [PreserveSig] int UnregisterControlChangeNotify(IntPtr p);
    [PreserveSig] int GetChannelCount(out int n);
    [PreserveSig] int SetMasterVolumeLevel(float db, ref Guid ctx);
    [PreserveSig] int SetMasterVolumeLevelScalar(float v, ref Guid ctx);
    [PreserveSig] int GetMasterVolumeLevel(out float db);
    [PreserveSig] int GetMasterVolumeLevelScalar(out float v);
    [PreserveSig] int SetChannelVolumeLevel(uint c, float db, ref Guid ctx);
    [PreserveSig] int SetChannelVolumeLevelScalar(uint c, float v, ref Guid ctx);
    [PreserveSig] int GetChannelVolumeLevel(uint c, out float db);
    [PreserveSig] int GetChannelVolumeLevelScalar(uint c, out float v);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid ctx);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
  }
  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionManager2 {
    [PreserveSig] int GetAudioSessionControl(IntPtr g, int f, out IntPtr c);
    [PreserveSig] int GetSimpleAudioVolume(IntPtr g, int f, out IntPtr v);
    [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator e);
  }
  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionEnumerator {
    [PreserveSig] int GetCount(out int n);
    [PreserveSig] int GetSession(int i, [MarshalAs(UnmanagedType.IUnknown)] out object s);
  }
  [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl2 {
    [PreserveSig] int GetState(out int s);
    [PreserveSig] int GetDisplayName(out IntPtr p);
    [PreserveSig] int SetDisplayName(IntPtr p, IntPtr ctx);
    [PreserveSig] int GetIconPath(out IntPtr p);
    [PreserveSig] int SetIconPath(IntPtr p, IntPtr ctx);
    [PreserveSig] int GetGroupingParam(out Guid g);
    [PreserveSig] int SetGroupingParam(IntPtr g, IntPtr ctx);
    [PreserveSig] int RegisterAudioSessionNotification(IntPtr p);
    [PreserveSig] int UnregisterAudioSessionNotification(IntPtr p);
    [PreserveSig] int GetSessionIdentifier(out IntPtr p);
    [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr p);
    [PreserveSig] int GetProcessId(out uint pid);
    [PreserveSig] int IsSystemSoundsSession();
  }
  [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ISimpleAudioVolume {
    [PreserveSig] int SetMasterVolume(float v, ref Guid ctx);
    [PreserveSig] int GetMasterVolume(out float v);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid ctx);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
  }
  [ComImport, Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPolicyConfig {
    [PreserveSig] int GetMixFormat(); [PreserveSig] int GetDeviceFormat(); [PreserveSig] int ResetDeviceFormat();
    [PreserveSig] int SetDeviceFormat(); [PreserveSig] int GetProcessingPeriod(); [PreserveSig] int SetProcessingPeriod();
    [PreserveSig] int GetShareMode(); [PreserveSig] int SetShareMode(); [PreserveSig] int GetPropertyValue(); [PreserveSig] int SetPropertyValue();
    [PreserveSig] int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string id, int role);
  }

  public class Item { public string id; public string name; public int volume; public bool muted; public bool active; }

  public static class Audio {
    static Guid none = Guid.Empty;
    static IMMDeviceEnumerator Enumerator() {
      return (IMMDeviceEnumerator)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")));
    }
    static void Check(int hr) { if (hr < 0) Marshal.ThrowExceptionForHR(hr); }
    static IMMDevice Default(int flow) {
      IMMDevice d;
      return Enumerator().GetDefaultAudioEndpoint(flow, 1, out d) == 0 ? d : null;
    }
    static T Get<T>(IMMDevice d, string iid) {
      Guid g = new Guid(iid); object o;
      Check(d.Activate(ref g, 23, IntPtr.Zero, out o));
      return (T)o;
    }
    static IAudioEndpointVolume Endpoint(int flow) {
      IMMDevice d = Default(flow);
      if (d == null) throw new Exception(flow == 0 ? "No audio output" : "No microphone");
      return Get<IAudioEndpointVolume>(d, "5CDF2C82-841E-4546-9722-0CF74078229A");
    }
    public static Item Level(int flow) {
      if (Default(flow) == null) return null;
      IAudioEndpointVolume e = Endpoint(flow);
      float v; bool m;
      Check(e.GetMasterVolumeLevelScalar(out v)); Check(e.GetMute(out m));
      Item r = new Item(); r.volume = (int)Math.Round(v * 100); r.muted = m; return r;
    }
    public static void SetVolume(int flow, float v) { Check(Endpoint(flow).SetMasterVolumeLevelScalar(v, ref none)); }
    public static void SetMute(int flow, bool m) { Check(Endpoint(flow).SetMute(m, ref none)); }

    static List<KeyValuePair<string, ISimpleAudioVolume>> Sessions() {
      List<KeyValuePair<string, ISimpleAudioVolume>> list = new List<KeyValuePair<string, ISimpleAudioVolume>>();
      IMMDevice d = Default(0);
      if (d == null) return list;
      IAudioSessionEnumerator en; int n;
      Check(Get<IAudioSessionManager2>(d, "77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F").GetSessionEnumerator(out en));
      Check(en.GetCount(out n));
      for (int i = 0; i < n; i++) {
        object s; int state; uint pid;
        if (en.GetSession(i, out s) < 0) continue;
        IAudioSessionControl2 c = (IAudioSessionControl2)s;
        if (c.GetState(out state) < 0 || state == 2) continue;
        string name;
        if (c.IsSystemSoundsSession() == 0) name = "System sounds";
        else {
          if (c.GetProcessId(out pid) < 0 || pid == 0) continue;
          try { using (Process p = Process.GetProcessById((int)pid)) name = p.ProcessName; } catch { continue; }
        }
        list.Add(new KeyValuePair<string, ISimpleAudioVolume>(name, (ISimpleAudioVolume)s));
      }
      return list;
    }
    public static Item[] Apps() {
      List<Item> r = new List<Item>(); HashSet<string> seen = new HashSet<string>();
      foreach (KeyValuePair<string, ISimpleAudioVolume> s in Sessions()) {
        if (!seen.Add(s.Key)) continue;
        float v; bool m;
        if (s.Value.GetMasterVolume(out v) < 0 || s.Value.GetMute(out m) < 0) continue;
        Item i = new Item(); i.name = s.Key; i.volume = (int)Math.Round(v * 100); i.muted = m; r.Add(i);
      }
      return r.ToArray();
    }
    public static void SetApp(string name, float volume, int mute) {
      bool found = false;
      foreach (KeyValuePair<string, ISimpleAudioVolume> s in Sessions()) {
        if (!string.Equals(s.Key, name, StringComparison.OrdinalIgnoreCase)) continue;
        found = true;
        if (volume >= 0) Check(s.Value.SetMasterVolume(volume, ref none));
        if (mute >= 0) Check(s.Value.SetMute(mute == 1, ref none));
      }
      if (!found) throw new Exception(name + " does not play audio");
    }
    public static Item[] Outputs() {
      List<Item> r = new List<Item>();
      IMMDeviceCollection col; uint n; string cur = null;
      IMMDevice def = Default(0);
      if (def != null) def.GetId(out cur);
      Check(Enumerator().EnumAudioEndpoints(0, 1, out col)); Check(col.GetCount(out n));
      for (uint i = 0; i < n; i++) {
        IMMDevice d; IPropertyStore st; PropVariant v; Item it = new Item();
        Check(col.Item(i, out d)); Check(d.GetId(out it.id));
        it.name = it.id; it.active = it.id == cur;
        PropertyKey k = new PropertyKey(); k.fmt = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"); k.pid = 14;
        if (d.OpenPropertyStore(0, out st) == 0 && st.GetValue(ref k, out v) == 0 && v.vt == 31) it.name = Marshal.PtrToStringUni(v.p);
        r.Add(it);
      }
      return r.ToArray();
    }
    public static void SetOutput(string id) {
      IPolicyConfig p = (IPolicyConfig)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")));
      for (int role = 0; role < 3; role++) Check(p.SetDefaultEndpoint(id, role));
    }
  }

  [ComImport, Guid("BCC18B79-BA16-442F-80C4-8A59C30C463B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItemImageFactory { [PreserveSig] int GetImage(Size size, int flags, out IntPtr bitmap); }
  [StructLayout(LayoutKind.Sequential)] struct Size { public int w; public int h; }
  [StructLayout(LayoutKind.Sequential)] struct BitmapInfo { public int type; public int width; public int height; public int stride; public ushort planes; public ushort bpp; public IntPtr bits; }
  [ComImport, Guid("2E941141-7F97-4756-BA1D-9DECDE894A3D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IApplicationActivationManager {
    [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string id, [MarshalAs(UnmanagedType.LPWStr)] string args, int options, out uint pid);
  }

  public static class Programs {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHCreateItemFromParsingName(string path, IntPtr ctx, ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object item);
    [DllImport("gdi32.dll", CharSet = CharSet.Unicode)] static extern int GetObject(IntPtr h, int size, out BitmapInfo info);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);

    /// Raw BGRA pixels of the program icon: width, height, then the rows from the top.
    public static byte[] Icon(string path, int size, out int width, out int height) {
      Guid iid = new Guid("BCC18B79-BA16-442F-80C4-8A59C30C463B"); object item; IntPtr h;
      width = height = 0;
      if (SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out item) < 0) return null;
      Size s = new Size(); s.w = size; s.h = size;
      if (((IShellItemImageFactory)item).GetImage(s, 4, out h) < 0) return null;
      try {
        BitmapInfo b;
        if (GetObject(h, Marshal.SizeOf(typeof(BitmapInfo)), out b) == 0 || b.bpp != 32 || b.bits == IntPtr.Zero) return null;
        byte[] raw = new byte[b.stride * b.height], px = new byte[raw.Length];
        Marshal.Copy(b.bits, raw, 0, raw.Length);
        for (int y = 0; y < b.height; y++) Array.Copy(raw, (b.height - 1 - y) * b.stride, px, y * b.stride, b.stride);
        width = b.width; height = b.height;
        return px;
      } finally { DeleteObject(h); }
    }
    public static void Activate(string id, string args) {
      uint pid;
      IApplicationActivationManager m = (IApplicationActivationManager)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")));
      int hr = m.ActivateApplication(id, args, 0, out pid);
      if (hr < 0) Marshal.ThrowExceptionForHR(hr);
    }
  }

  public static class Keys {
    [StructLayout(LayoutKind.Sequential)] struct MouseInput { public int dx; public int dy; public uint data; public uint flags; public uint time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KeyInput { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct Union { [FieldOffset(0)] public MouseInput mi; [FieldOffset(0)] public KeyInput ki; }
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public Union u; }
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, Input[] inputs, int size);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
    [DllImport("user32.dll")] public static extern bool LockWorkStation();
    static readonly HashSet<int> extended = new HashSet<int>(new int[] { 0x21,0x22,0x23,0x24,0x25,0x26,0x27,0x28,0x2C,0x2D,0x2E,0x5B,0xB0,0xB1,0xB2,0xB3 });

    static Input Make(ushort vk, ushort scan, uint flags) {
      Input i = new Input(); i.type = 1; i.u.ki.vk = vk; i.u.ki.scan = scan; i.u.ki.flags = flags; return i;
    }
    static void Send(List<Input> l) {
      if (l.Count > 0 && SendInput((uint)l.Count, l.ToArray(), Marshal.SizeOf(typeof(Input))) == 0) throw new Exception("Windows blocked the key input");
    }
    public static void Press(int[] vks) {
      List<Input> l = new List<Input>();
      foreach (int k in vks) l.Add(Make((ushort)k, (ushort)MapVirtualKey((uint)k, 0), extended.Contains(k) ? 1u : 0u));
      for (int i = vks.Length - 1; i >= 0; i--) l.Add(Make((ushort)vks[i], (ushort)MapVirtualKey((uint)vks[i], 0), extended.Contains(vks[i]) ? 3u : 2u));
      Send(l);
    }
    public static void Type(string s) {
      List<Input> l = new List<Input>();
      foreach (char c in s.Replace("\r\n", "\n")) {
        if (c == '\n') { l.Add(Make(13, 28, 0)); l.Add(Make(13, 28, 2)); }
        else { l.Add(Make(0, c, 4)); l.Add(Make(0, c, 6)); }
      }
      Send(l);
    }
  }
}`

const LOOP = String.raw`
# Windows media session (Windows 10 and later). WinRT calls are async, so wait for the task.
$script:media = $null
function Await($op, [Type]$type) {
  $m = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*1' } | Select-Object -First 1
  $t = $m.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $t.Wait(4000)) { throw 'The media player did not answer' }
  $t.Result
}
function Session {
  if (-not $script:media) {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
    $null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
    $script:media = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  }
  $script:media.GetCurrentSession()
}
function MediaInfo($s) { Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]) }

[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::Out.WriteLine('{"ready":true}')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if (-not $line) { continue }
  $q = $null
  try {
    $q = $line | ConvertFrom-Json
    $r = $null
    switch ($q.op) {
      'audio' { $r = @{ master = [Panel.Audio]::Level(0); mic = [Panel.Audio]::Level(1); apps = @([Panel.Audio]::Apps()); outputs = @([Panel.Audio]::Outputs()) } }
      'volume' { if ($q.app) { [Panel.Audio]::SetApp($q.app, [float]$q.value, -1) } else { [Panel.Audio]::SetVolume([int]$q.flow, [float]$q.value) } }
      'mute' { if ($q.app) { [Panel.Audio]::SetApp($q.app, -1, [int]$q.value) } else { [Panel.Audio]::SetMute([int]$q.flow, [bool]$q.value) } }
      'output' { [Panel.Audio]::SetOutput($q.id) }
      'keys' { [Panel.Keys]::Press([int[]]@($q.vks)) }
      'type' { [Panel.Keys]::Type([string]$q.text) }
      'open' {
        if ($q.target -like 'shell:*') { Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + $q.target + '"') }
        else { Start-Process -FilePath ([Environment]::ExpandEnvironmentVariables($q.target)) }
      }
      'song' {
        $s = Session
        if ($s) {
          $p = MediaInfo $s; $t = $s.GetTimelineProperties()
          $playing = [string]$s.GetPlaybackInfo().PlaybackStatus -eq 'Playing'
          $pos = $t.Position.TotalSeconds
          if ($playing -and $t.LastUpdatedTime.Year -gt 2000) { $pos += ([DateTimeOffset]::Now - $t.LastUpdatedTime).TotalSeconds }
          if ($p.Title) { $r = @{ title = [string]$p.Title; artist = [string]$p.Artist; album = [string]$p.AlbumTitle; playing = $playing; position = [Math]::Min($pos, $t.EndTime.TotalSeconds); duration = $t.EndTime.TotalSeconds } }
        }
      }
      'art' {
        $s = Session
        if ($s) {
          $ref = (MediaInfo $s).Thumbnail
          if ($ref) {
            $st = Await ($ref.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
            # PowerShell cannot call the methods of this WinRT object, but .NET can read it as a stream.
            $read = [System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsStreamForRead' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IInputStream' } | Select-Object -First 1
            $in = $read.Invoke($null, @($st))
            $ms = New-Object System.IO.MemoryStream
            try { if ($in.Length -lt 8MB) { $in.CopyTo($ms) } } finally { $in.Dispose() }
            if ($ms.Length) { $r = 'data:image/x;base64,' + [Convert]::ToBase64String($ms.ToArray()) }
          }
        }
      }
      'seek' { $s = Session; if ($s) { $null = Await ($s.TryChangePlaybackPositionAsync([int64]$q.seconds * 10000000)) ([bool]) } }
      'icon' {
        $w = 0; $h = 0
        $px = [Panel.Programs]::Icon($q.target, 96, [ref]$w, [ref]$h)
        if ($px) {
          Add-Type -AssemblyName System.Drawing
          $bmp = New-Object System.Drawing.Bitmap $w, $h, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
          $d = $bmp.LockBits((New-Object System.Drawing.Rectangle 0, 0, $w, $h), 'WriteOnly', $bmp.PixelFormat)
          [Runtime.InteropServices.Marshal]::Copy($px, 0, $d.Scan0, $px.Length); $bmp.UnlockBits($d)
          $ms = New-Object System.IO.MemoryStream; $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
          $r = 'data:image/png;base64,' + [Convert]::ToBase64String($ms.ToArray())
        }
      }
      'launch' {
        $id = $q.target -replace '^shell:AppsFolder\\', ''
        if ($id -match '!') { [Panel.Programs]::Activate($id, $q.args) }
        else {
          # The Start menu shortcut has the path of the program and its own flags.
          $dirs = @([Environment]::GetFolderPath('StartMenu'), [Environment]::GetFolderPath('CommonStartMenu'))
          $lnk = Get-ChildItem -LiteralPath $dirs -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue | Where-Object { $_.BaseName -eq $q.name } | Select-Object -First 1
          if (-not $lnk) { throw "Cannot use flags with $($q.name). Use 'Run a command' for this program." }
          $sc = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk.FullName)
          $a = @{ FilePath = $sc.TargetPath; ArgumentList = ($sc.Arguments + ' ' + $q.args).Trim() }
          if ($sc.WorkingDirectory -and (Test-Path -LiteralPath $sc.WorkingDirectory)) { $a.WorkingDirectory = $sc.WorkingDirectory }
          Start-Process @a
        }
      }
      'programs' { $r = @(Get-StartApps | ForEach-Object { @{ n = $_.Name; i = $_.AppID } }) }
      'lock' { [void][Panel.Keys]::LockWorkStation() }
      'sleep' { Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false) }
      'gpu' {
        $s = (Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -ErrorAction Stop | Where-Object { $_.Name -like '*engtype_3D' } | Measure-Object -Property UtilizationPercentage -Sum).Sum
        $r = [double]$s
      }
      'net' {
        $rx = 0; $tx = 0
        foreach ($n in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
          if ($n.OperationalStatus -ne 'Up' -or @('Loopback', 'Tunnel') -contains [string]$n.NetworkInterfaceType) { continue }
          # Virtual switches and filter drivers count the same traffic again.
          if ($n.GetIPProperties().GatewayAddresses.Count -eq 0) { continue }
          $st = $n.GetIPStatistics(); $rx += $st.BytesReceived; $tx += $st.BytesSent
        }
        $r = @{ rx = $rx; tx = $tx }
      }
      default { throw "Unknown request" }
    }
    $o = @{ id = $q.id_; ok = $true; result = $r }
  } catch {
    $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }
    $o = @{ id = $q.id_; ok = $false; error = $e.Message }
  }
  [Console]::Out.WriteLine((ConvertTo-Json $o -Depth 5 -Compress))
}`

export const HELPER_PS1 = `$ErrorActionPreference = 'Stop'\nAdd-Type -TypeDefinition @'\n${CSHARP}\n'@\n${LOOP}\n`
