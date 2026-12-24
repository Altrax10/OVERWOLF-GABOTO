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
        const float UserChange = 0.02f;

        sealed class AppState
        {
            public readonly Dictionary<string, float> Bases = new Dictionary<string, float>();
            public float? KnownBase;
            public double Factor = 1, From = 1, Target = 1;
            public long FadeStart;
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
                if (!app.Settled)
                {
                    double t = app.FadeMs <= 0 ? 1 : (double)(now - app.FadeStart) / app.FadeMs;
                    app.Factor = t >= 1 ? app.Target : app.From + (app.Target - app.From) * Math.Max(0, t);
                }
                Write(entry.Key, app);

                if (app.Factor == 0 && app.PauseWhenSilent && !app.PauseTried)
                {
                    app.PauseTried = true;
                    app.PausedByUs = media.TryPause(entry.Key);
                }
                if (app.Factor == 1 && app.Target == 1) apps.Remove(entry.Key);
            }
            if (apps.Count == 0) { cached = new List<IVolumeSession>(); return Idle; }
            return apps.Values.All(a => a.Settled) ? WatchMs : FadeStepMs;
        }

        /// <summary>Puts volumes back that an earlier run left turned down (after a crash).</summary>
        public void Restore(IDictionary<string, float> volumes)
        {
            foreach (var session in audio.GetSessions())
                if (volumes.TryGetValue(session.Process, out var volume)) session.Volume = volume;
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
            app.FadeMs = fadeMs;
        }

        void LearnBases(string process, AppState app)
        {
            foreach (var session in SessionsOf(process)) app.Bases[session.Id] = session.Volume;
            if (app.Bases.Count > 0) app.KnownBase = app.Bases.Values.Max();
        }

        /// <summary>
        /// Re-reads the mixer: picks up new sessions (a song that starts mid-round) and keeps
        /// volume changes the user made by hand while the app was turned down.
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
                        app.Bases[session.Id] = app.KnownBase ?? session.Volume;
                    }
                    else if (app.Settled && app.Factor < 1
                             && Math.Abs(session.Volume - known * app.Factor) > UserChange)
                    {
                        app.Bases[session.Id] = app.Factor > 0
                            ? (float)Math.Min(1, session.Volume / app.Factor)
                            : session.Volume;
                    }
                }
                if (app.Bases.Count > 0) app.KnownBase = app.Bases.Values.Max();
            }
        }

        void Write(string process, AppState app)
        {
            foreach (var session in SessionsOf(process))
            {
                if (!app.Bases.TryGetValue(session.Id, out var original)) continue;
                var volume = (float)(original * app.Factor);
                if (Math.Abs(session.Volume - volume) > 0.0005f) session.Volume = volume;
            }
        }

        IEnumerable<IVolumeSession> SessionsOf(string process)
        {
            return cached.Where(s => string.Equals(s.Process, process, StringComparison.OrdinalIgnoreCase));
        }
    }
}
