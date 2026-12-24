using System;
using System.Collections.Generic;
using System.Linq;

namespace AutoMuteAudio
{
    /// <summary>One entry of the Windows volume mixer.</summary>
    public interface IVolumeSession
    {
        string Id { get; }
        string Process { get; }
        float Volume { get; set; }
        bool Muted { get; set; }
    }

    public interface IAudioBackend
    {
        IList<IVolumeSession> GetSessions();
    }

    /// <summary>Play/pause through Windows media controls, addressed by process name.</summary>
    public interface IMediaControl
    {
        bool TryPause(string process);
        bool TryPlay(string process);
    }

    /// <summary>
    /// Fades chosen apps to a fraction of the volume the user had set, and back again.
    /// Holds no thread or timer of its own: the caller calls <see cref="Tick"/> after the
    /// delay it returns, so the logic can be tested with a fake clock.
    /// </summary>
    public sealed class DuckEngine
    {
        public const int Idle = -1;
        const int FadeStepMs = 30;
        const int WatchMs = 2000;
        /// <summary>
        /// Back at full volume an app is watched a little longer. Spotify ties its own slider to the
        /// mixer and may still write back a volume from the middle of our fade.
        /// </summary>
        const int GuardMs = 1500;
        const int GuardStepMs = 300;
        /// <summary>Players round the volume. Correcting less than this would only start a tug of war.</summary>
        const float Rounding = 0.02f;
        /// <summary>A volume this low was left behind by an interrupted fade. Nobody plays music at 2%.</summary>
        const float LeftBehind = 0.05f;

        /// <summary>
        /// Spotify keeps its slider equal to its mixer volume, so a fade drags the slider along and can
        /// leave it at zero. It is switched in one step, and silenced without touching its volume.
        /// </summary>
        static readonly HashSet<string> NoFade = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "spotify" };

        sealed class AppState
        {
            public readonly Dictionary<string, float> Bases = new Dictionary<string, float>();
            public float? KnownBase;
            public double Factor = 1, From = 1, Target = 1;
            public long FadeStart;
            public long? FullSince;
            public int FadeMs;
            public bool PauseWhenSilent, PausedByUs, PauseTried;

            public bool Settled { get { return Factor == Target; } }
        }

        readonly IAudioBackend audio;
        readonly IMediaControl media;
        readonly Dictionary<string, AppState> apps =
            new Dictionary<string, AppState>(StringComparer.OrdinalIgnoreCase);
        IList<IVolumeSession> cached = new List<IVolumeSession>();

        public DuckEngine(IAudioBackend audio, IMediaControl media)
        {
            this.audio = audio;
            this.media = media;
        }

        /// <summary>The user's own volume for every app that is currently turned down.</summary>
        public IDictionary<string, float> OriginalVolumes
        {
            get
            {
                return apps.Where(a => a.Value.KnownBase.HasValue)
                           .ToDictionary(a => a.Key, a => a.Value.KnownBase.Value);
            }
        }

        /// <summary>Apps that were playing and are paused now because of us.</summary>
        public IEnumerable<string> PausedApps { get { return apps.Where(a => a.Value.PausedByUs).Select(a => a.Key); } }

        /// <param name="targets">Process name to "pause it when it reaches silence".</param>
        /// <param name="level">0 is silent, 1 is the user's own volume.</param>
        public void Apply(IDictionary<string, bool> targets, double level, int fadeMs, long now)
        {
            level = Math.Max(0, Math.Min(1, level));
            Refresh(now);

            foreach (var target in targets)
            {
                if (!apps.TryGetValue(target.Key, out var app))
                {
                    if (level >= 1) continue;
                    apps[target.Key] = app = new AppState();
                    LearnBases(target.Key, app);
                }
                app.PauseWhenSilent = target.Value;
                Retarget(target.Key, app, level, fadeMs, now);
            }
            // An app the user just removed from the list gets its volume back.
            foreach (var app in apps.Where(a => !targets.ContainsKey(a.Key)))
                Retarget(app.Key, app.Value, 1, fadeMs, now);
        }

        /// <summary>Advances fades. Returns ms until the next call, or <see cref="Idle"/>.</summary>
        public int Tick(long now)
        {
            if (apps.Count == 0) return Idle;
            if (apps.Values.All(a => a.Settled)) Refresh(now);

            foreach (var entry in apps.ToList())
            {
                var app = entry.Value;
                var fading = !app.Settled || app.Factor == 0;
                if (!app.Settled)
                {
                    double t = app.FadeMs <= 0 ? 1 : (double)(now - app.FadeStart) / app.FadeMs;
                    app.Factor = t >= 1 ? app.Target : app.From + (app.Target - app.From) * Math.Max(0, t);
                }
                Write(entry.Key, app, fading ? 0.0005f : Rounding);

                if (app.Factor == 0 && app.PauseWhenSilent && !app.PauseTried)
                {
                    app.PauseTried = true;
                    app.PausedByUs = media.TryPause(entry.Key);
                }
                if (app.Factor < 1 || app.Target < 1) app.FullSince = null;
                else if (app.FullSince == null) app.FullSince = now;
                else if (now - app.FullSince >= GuardMs) apps.Remove(entry.Key);
            }
            if (apps.Count == 0) { cached = new List<IVolumeSession>(); return Idle; }
            if (!apps.Values.All(a => a.Settled)) return FadeStepMs;
            return apps.Values.Any(a => a.FullSince.HasValue) ? GuardStepMs : WatchMs;
        }

        /// <summary>Sets volumes for good, and forgets what was known about those apps.</summary>
        public void Restore(IDictionary<string, float> volumes)
        {
            foreach (var session in audio.GetSessions())
            {
                if (!volumes.TryGetValue(session.Process, out var volume)) continue;
                session.Volume = volume;
                session.Muted = false;
            }
            foreach (var process in volumes.Keys) apps.Remove(process);
        }

        /// <summary>Makes apps audible that were left silent, without touching a volume that looks chosen.</summary>
        public void Heal(ICollection<string> processes)
        {
            foreach (var session in audio.GetSessions())
            {
                if (!processes.Contains(session.Process, StringComparer.OrdinalIgnoreCase)) continue;
                session.Volume = Healthy(session.Volume);
                session.Muted = false;
            }
        }

        public bool Holding { get { return apps.Count > 0; } }

        /// <summary>Gives every app its own volume back at once, for when nobody is left to do it later.</summary>
        public void Release()
        {
            cached = audio.GetSessions();
            foreach (var entry in apps)
            {
                if (entry.Value.PausedByUs) media.TryPlay(entry.Key);
                entry.Value.Factor = 1;
                Write(entry.Key, entry.Value, 0.0005f);
            }
            apps.Clear();
        }

        void Retarget(string process, AppState app, double level, int fadeMs, long now)
        {
            if (level > 0)
            {
                if (app.PausedByUs) media.TryPlay(process);
                app.PausedByUs = app.PauseTried = false;
            }
            // A zero fade still applies when the target is the same: it finishes a running fade now.
            if (app.Target == level && fadeMs > 0) return;
            app.From = app.Factor;
            app.Target = level;
            app.FadeStart = now;
            app.FadeMs = NoFade.Contains(process) ? 0 : fadeMs;
        }

        static float Healthy(float volume) { return volume < LeftBehind ? 1 : volume; }

        void LearnBases(string process, AppState app)
        {
            foreach (var session in SessionsOf(process)) app.Bases[session.Id] = Healthy(session.Volume);
            if (app.Bases.Count > 0) app.KnownBase = app.Bases.Values.Max();
        }

        /// <summary>
        /// Re-reads the mixer to pick up new sessions, such as a song that starts mid-round. The volume of
        /// a known session is never learnt again while we hold it down: a player that writes an old value
        /// back looks the same as a user moving the slider, and learning it would turn the music down for good.
        /// </summary>
        void Refresh(long now)
        {
            cached = audio.GetSessions();
            foreach (var entry in apps)
            {
                var app = entry.Value;
                foreach (var session in SessionsOf(entry.Key))
                {
                    if (!app.Bases.TryGetValue(session.Id, out var known))
                    {
                        // Windows reopens an app at its last volume, which may be our turned-down one.
                        app.Bases[session.Id] = app.KnownBase ?? Healthy(session.Volume);
                    }
                }
                if (app.Bases.Count > 0) app.KnownBase = app.Bases.Values.Max();
            }
        }

        void Write(string process, AppState app, float tolerance)
        {
            foreach (var session in SessionsOf(process))
            {
                if (!app.Bases.TryGetValue(session.Id, out var original)) continue;
                // Silence is the mute switch, with the user's own volume kept underneath. Whatever goes
                // wrong after that, the volume itself is never lost.
                var silent = app.Factor == 0;
                if (silent && !session.Muted) session.Muted = true;
                var volume = silent ? original : (float)(original * app.Factor);
                if (Math.Abs(session.Volume - volume) > tolerance) session.Volume = volume;
                if (!silent && session.Muted) session.Muted = false;
            }
        }

        IEnumerable<IVolumeSession> SessionsOf(string process)
        {
            return cached.Where(s => string.Equals(s.Process, process, StringComparison.OrdinalIgnoreCase));
        }
    }
}
