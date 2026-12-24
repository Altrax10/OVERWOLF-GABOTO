using System;
using System.Globalization;
using System.IO;
using System.Media;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Threading;
using AutoMuteAudio;

/// <summary>
/// Checks the shipped DLL against real Windows: plays a tone, then turns this program's own
/// volume down and back up through the plugin. Needs an output device.
/// </summary>
static class Program
{
    const string Me = "ammsmoke";
    static readonly AudioPlugin plugin = new AudioPlugin();

    static int Main()
    {
        using (var player = new SoundPlayer(Tone()))
        {
            player.PlayLooping();
            Thread.Sleep(1500);

            Ask(cb => plugin.restore(Me + "=0.6", cb));
            Expect(0.6, "user's own volume");
            Console.WriteLine(Ask(cb => plugin.setLevel(Me + ":pause", 0, 300, cb)));
            Thread.Sleep(3000);
            Expect(0, "silent");
            Ask(plugin.ping);
            Refuses(cb => plugin.openVideo(@"C:\Windows\System32\notepad.exe", cb));
            Refuses(cb => plugin.openVideo(@"C:\missing.mp4", cb));
            RenamesOnlyItsOwnClips();
            Ask(cb => plugin.heal("nothing", cb));
            Console.WriteLine(Ask(plugin.pausedApps));
            Ask(cb => plugin.setLevel(Me + ":pause", 0.5, 300, cb));
            Thread.Sleep(1000);
            Expect(0.3, "half");
            Ask(cb => plugin.setLevel(Me + ":pause", 1, 300, cb));
            Thread.Sleep(1000);
            Expect(0.6, "back to the user's volume");
        }

        // Pausing hides its errors from the user, so call Windows media controls directly here.
        var sessions = typeof(WindowsMediaControl).GetMethod("SessionsOf", BindingFlags.NonPublic | BindingFlags.Static);
        foreach (var _ in (System.Collections.IEnumerable)sessions.Invoke(null, new object[] { "spotify" })) { }
        Console.WriteLine("ok   Windows media controls answer");
        return 0;
    }

    static string Ask(Action<Action<object>> call)
    {
        string result = null;
        using (var done = new ManualResetEventSlim())
        {
            call(r => { result = (string)r; done.Set(); });
            if (!done.Wait(10000)) throw new Exception("The plugin did not answer");
        }
        if (!result.StartsWith("{\"success\":true")) throw new Exception(result);
        return result;
    }

    static void RenamesOnlyItsOwnClips()
    {
        var other = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
        var folder = Path.Combine(other, "Gaboto", "VALORANT");
        Directory.CreateDirectory(folder);
        foreach (var file in new[] { "a b.mp4", "c.mp4" }) File.WriteAllText(Path.Combine(folder, file), file);
        File.WriteAllText(Path.Combine(other, "x.mp4"), "");
        Ask(cb => plugin.renameVideo(Path.Combine(folder, "a b.mp4"), "nice", cb));
        var second = Ask(cb => plugin.renameVideo(Path.Combine(folder, "c.mp4"), "nice", cb));
        if (!second.Contains("nice-2.mp4") || File.ReadAllText(Path.Combine(folder, "nice.mp4")) != "a b.mp4") throw new Exception("Wrong names: " + second);
        Ask(cb => plugin.deleteVideo(Path.Combine(folder, "nice.mp4"), cb));
        if (Directory.GetFiles(folder).Length != 1) throw new Exception("Deleted the wrong file");
        var refused = false;
        try { Ask(cb => plugin.deleteVideo(Path.Combine(other, "x.mp4"), cb)); } catch (Exception) { refused = true; }
        if (!refused || !File.Exists(Path.Combine(other, "x.mp4"))) throw new Exception("Touched a file that is not a clip");
        Directory.Delete(other, true);
        Console.WriteLine("ok   renames and deletes only its own clips");
    }

    static void Refuses(Action<Action<object>> call)
    {
        try { Ask(call); }
        catch (Exception e) { if (e.Message.Contains("file tidak ditemukan")) { Console.WriteLine("ok   refused"); return; } throw; }
        throw new Exception("Opened something it must not open");
    }

    static void Expect(double volume, string what)
    {
        var apps = Ask(plugin.listApps);
        var match = Regex.Match(apps, "\"process\":\"" + Me + "\",\"volume\":([0-9.]+)");
        if (!match.Success) throw new Exception("This program is not in the mixer: " + apps);
        var actual = double.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture);
        if (Math.Abs(actual - volume) > 0.02) throw new Exception(what + ": expected " + volume + ", got " + actual);
        Console.WriteLine("ok   " + what + " (" + actual.ToString(CultureInfo.InvariantCulture) + ")");
    }

    static Stream Tone()
    {
        const int rate = 44100;
        var wav = new MemoryStream();
        var w = new BinaryWriter(wav);
        w.Write("RIFF".ToCharArray()); w.Write(36 + rate * 2); w.Write("WAVEfmt ".ToCharArray());
        w.Write(16); w.Write((short)1); w.Write((short)1); w.Write(rate); w.Write(rate * 2); w.Write((short)2); w.Write((short)16);
        w.Write("data".ToCharArray()); w.Write(rate * 2);
        for (var i = 0; i < rate; i++) w.Write((short)(8000 * Math.Sin(2 * Math.PI * 440 * i / rate)));
        wav.Position = 0;
        return wav;
    }
}
