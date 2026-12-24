using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace AutoMuteAudio
{
    /// <summary>Windows volume mixer sessions on every active output device.</summary>
    public sealed class CoreAudioBackend : IAudioBackend
    {
        public IList<IVolumeSession> GetSessions()
        {
            var found = new List<IVolumeSession>();
            var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
            try
            {
                if (enumerator.EnumAudioEndpoints(0 /* render */, 1 /* active */, out var devices) != 0) return found;
                devices.GetCount(out var deviceCount);
                for (uint d = 0; d < deviceCount; d++)
                {
                    if (devices.Item(d, out var device) != 0) continue;
                    // One broken device must not hide the sessions of the others.
                    try { AddSessions(device, found); }
                    catch (COMException) { }
                    finally { Marshal.ReleaseComObject(device); }
                }
                Marshal.ReleaseComObject(devices);
            }
            finally { Marshal.ReleaseComObject(enumerator); }
            return found;
        }

        static void AddSessions(IMMDevice device, List<IVolumeSession> found)
        {
            var iid = typeof(IAudioSessionManager2).GUID;
            if (device.Activate(ref iid, 23 /* CLSCTX_ALL */, IntPtr.Zero, out var activated) != 0) return;
            var manager = (IAudioSessionManager2)activated;
            try
            {
                if (manager.GetSessionEnumerator(out var sessions) != 0) return;
                sessions.GetCount(out var count);
                for (var i = 0; i < count; i++)
                {
                    if (sessions.GetSession(i, out var control) != 0) continue;
                    var session = Session.TryCreate(control);
                    if (session != null) found.Add(session);
                }
                Marshal.ReleaseComObject(sessions);
            }
            finally { Marshal.ReleaseComObject(manager); }
        }

        public sealed class Session : IVolumeSession
        {
            static Guid context = new Guid("5b0e2f6c-54a5-4a4e-9f0f-7f0d2c1f6a11");
            readonly ISimpleAudioVolume volume;

            public string Id { get; private set; }
            public string Process { get; private set; }
            public bool Active { get; private set; }

            Session(ISimpleAudioVolume volume) { this.volume = volume; }

            public static Session TryCreate(object control)
            {
                var info = (IAudioSessionControl2)control;
                info.GetProcessId(out var pid);
                if (pid == 0) return null; // System sounds.
                string name;
                try { using (var process = System.Diagnostics.Process.GetProcessById((int)pid)) name = process.ProcessName; }
                catch (ArgumentException) { return null; }          // Already exited.
                catch (InvalidOperationException) { return null; }
                info.GetSessionInstanceIdentifier(out var id);
                info.GetState(out var state);
                return new Session((ISimpleAudioVolume)control)
                {
                    Id = id ?? name + ":" + pid,
                    Process = name.ToLowerInvariant(),
                    Active = state == 1
                };
            }

            public bool Muted
            {
                get { return volume.GetMute(out var muted) == 0 && muted; }
                set { volume.SetMute(value, ref context); }
            }

            public float Volume
            {
                get { return volume.GetMasterVolume(out var level) == 0 ? level : 0; }
                set { volume.SetMasterVolume(Math.Max(0, Math.Min(1, value)), ref context); }
            }
        }

        // Method order below is the COM vtable order and must not change.

        [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
        class MMDeviceEnumerator { }

        [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDeviceEnumerator
        {
            [PreserveSig] int EnumAudioEndpoints(int flow, int stateMask, out IMMDeviceCollection devices);
        }

        [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDeviceCollection
        {
            [PreserveSig] int GetCount(out uint count);
            [PreserveSig] int Item(uint index, out IMMDevice device);
        }

        [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDevice
        {
            [PreserveSig] int Activate(ref Guid iid, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
        }

        [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionManager2
        {
            [PreserveSig] int GetAudioSessionControl(IntPtr session, int flags, out IntPtr control);
            [PreserveSig] int GetSimpleAudioVolume(IntPtr session, int flags, out IntPtr volume);
            [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessions);
        }

        [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionEnumerator
        {
            [PreserveSig] int GetCount(out int count);
            [PreserveSig] int GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
        }

        [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionControl2
        {
            [PreserveSig] int GetState(out int state);
            [PreserveSig] int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
            [PreserveSig] int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, ref Guid context);
            [PreserveSig] int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
            [PreserveSig] int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid context);
            [PreserveSig] int GetGroupingParam(out Guid group);
            [PreserveSig] int SetGroupingParam(ref Guid group, ref Guid context);
            [PreserveSig] int RegisterAudioSessionNotification(IntPtr client);
            [PreserveSig] int UnregisterAudioSessionNotification(IntPtr client);
            [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
            [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
            [PreserveSig] int GetProcessId(out uint pid);
        }

        [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface ISimpleAudioVolume
        {
            [PreserveSig] int SetMasterVolume(float level, ref Guid context);
            [PreserveSig] int GetMasterVolume(out float level);
            [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool muted, ref Guid context);
            [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool muted);
        }
    }
}
