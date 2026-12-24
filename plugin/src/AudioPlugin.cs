using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Threading;

namespace AutoMuteAudio
{
    /// <summary>
    /// The object Overwolf hands to the app. All audio work runs on one background thread that
    /// sleeps until it is needed, so nothing here blocks Overwolf or uses CPU between fades.
    /// Results are JSON strings.
    /// </summary>
    public class AudioPlugin
    {
        readonly object gate = new object();
        readonly Queue<Action> jobs = new Queue<Action>();
        readonly AutoResetEvent wake = new AutoResetEvent(false);
        readonly Stopwatch clock = Stopwatch.StartNew();
        readonly CoreAudioBackend audio = new CoreAudioBackend();
        readonly DuckEngine engine;
        /// <summary>The app calls at least every ten seconds while music is turned down.</summary>
        const int AbandonedMs = 150000;
        long lastCall;

        public AudioPlugin()
        {
            engine = new DuckEngine(audio, new WindowsMediaControl());
            var worker = new Thread(Run) { IsBackground = true, Name = "AutoMuteAudio" };
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();
            // Overwolf can quit in the middle of a round. Music must not stay silent after that.
            AppDomain.CurrentDomain.ProcessExit += (s, e) => LetGo();
            AppDomain.CurrentDomain.DomainUnload += (s, e) => LetGo();
        }

        void LetGo()
        {
            if (!Monitor.TryEnter(engine, 1000)) return;
            try { engine.Release(); }
            catch (Exception) { }
            finally { Monitor.Exit(engine); }
        }

        /// <summary>Tells the plugin that the app is still there.</summary>
        public void ping(Action<object> callback) { Post(callback, () => null); }

        /// <param name="processes">"spotify;chrome"</param>
        public void heal(string processes, Action<object> callback)
        {
            Post(callback, () => { engine.Heal((processes ?? "").Split(';')); return null; });
        }

        /// <summary>Lists apps in the volume mixer: {success, apps:[{process, volume, active}]}.</summary>
        public void listApps(Action<object> callback)
        {
            Post(callback, () =>
            {
                var apps = audio.GetSessions().Cast<CoreAudioBackend.Session>()
                    .GroupBy(s => s.Process)
                    .Select(g => "{\"process\":" + Quote(g.Key)
                        + ",\"volume\":" + Number(g.Max(s => s.Muted ? 0 : s.Volume))
                        + ",\"active\":" + (g.Any(s => s.Active) ? "true" : "false") + "}");
                return "\"apps\":[" + string.Join(",", apps) + "]";
            });
        }

        /// <param name="targets">"spotify:mute;chrome:pause"</param>
        /// <returns>{success, originals:{process: volume}} for the app to keep as a safety net.</returns>
        public void setLevel(string targets, double level, int fadeMs, Action<object> callback)
        {
            Post(callback, () =>
            {
                engine.Apply(ParsePairs(targets, ':').ToDictionary(
                    p => p.Key, p => p.Value == "pause", StringComparer.OrdinalIgnoreCase),
                    level, fadeMs, clock.ElapsedMilliseconds);
                return "\"originals\":{" + string.Join(",", engine.OriginalVolumes
                    .Select(o => Quote(o.Key) + ":" + Number(o.Value))) + "}";
            });
        }

        /// <summary>Apps the plugin has paused: {success, apps:["spotify"]}.</summary>
        public void pausedApps(Action<object> callback)
        {
            Post(callback, () => "\"apps\":[" + string.Join(",", engine.PausedApps.Select(Quote)) + "]");
        }

        /// <param name="volumes">"spotify=0.8;chrome=1"</param>
        public void restore(string volumes, Action<object> callback)
        {
            Post(callback, () =>
            {
                engine.Restore(ParsePairs(volumes, '=').ToDictionary(
                    p => p.Key, p => float.Parse(p.Value, CultureInfo.InvariantCulture),
                    StringComparer.OrdinalIgnoreCase));
                return null;
            });
        }

        void Run()
        {
            var wait = DuckEngine.Idle;
            while (true)
            {
                wake.WaitOne(wait);
                while (true)
                {
                    Action job;
                    lock (gate) { if (jobs.Count == 0) break; job = jobs.Dequeue(); }
                    lock (engine) job();
                }
                try
                {
                    lock (engine)
                    {
                        if (engine.Holding && clock.ElapsedMilliseconds - lastCall > AbandonedMs) engine.Release();
                        wait = engine.Tick(clock.ElapsedMilliseconds);
                    }
                }
                catch (Exception) { wait = 2000; } // Output device unplugged mid-fade: try again.
            }
        }

        void Post(Action<object> callback, Func<string> work)
        {
            lock (gate) jobs.Enqueue(() =>
            {
                string result;
                lastCall = clock.ElapsedMilliseconds;
                try
                {
                    var body = work();
                    result = "{\"success\":true" + (body == null ? "" : "," + body) + "}";
                }
                catch (Exception e)
                {
                    result = "{\"success\":false,\"error\":" + Quote(e.Message) + "}";
                }
                try { if (callback != null) callback(result); }
                catch (Exception) { } // The window that asked is gone.
            });
            wake.Set();
        }

        static IEnumerable<KeyValuePair<string, string>> ParsePairs(string text, char separator)
        {
            return (text ?? "").Split(new[] { ';' }, StringSplitOptions.RemoveEmptyEntries)
                .Select(p => p.Split(separator)).Where(p => p.Length == 2)
                .GroupBy(p => p[0].Trim().ToLowerInvariant())
                .Select(g => new KeyValuePair<string, string>(g.Key, g.First()[1].Trim()));
        }

        static string Number(float value) { return value.ToString("0.####", CultureInfo.InvariantCulture); }

        static string Quote(string text)
        {
            var json = new StringBuilder("\"");
            foreach (var c in text ?? "")
            {
                if (c == '"' || c == '\\') json.Append('\\').Append(c);
                else if (c < ' ') json.Append("\\u").Append(((int)c).ToString("x4"));
                else json.Append(c);
            }
            return json.Append('"').ToString();
        }
    }
}
