using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Windows.Media.Control;

namespace AutoMuteAudio
{
    /// <summary>
    /// Pauses one app through Windows media controls (Windows 10 1809 and later). On older
    /// Windows every call returns false, and the engine's silence is what the user gets.
    /// </summary>
    public sealed class WindowsMediaControl : IMediaControl
    {
        const int TimeoutMs = 1500;

        // Firefox registers an installation hash instead of its name.
        static readonly string[] FirefoxIds = { "308046b0af4a39cb", "firefox" };

        public bool TryPause(string process)
        {
            return Guard(() =>
            {
                var paused = false;
                foreach (var session in SessionsOf(process))
                {
                    var status = session.GetPlaybackInfo().PlaybackStatus;
                    if (status != GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing) continue;
                    paused |= Wait(session.TryPauseAsync().AsTask());
                }
                return paused;
            });
        }

        public bool TryPlay(string process)
        {
            return Guard(() =>
            {
                var session = SessionsOf(process).FirstOrDefault(s =>
                    s.GetPlaybackInfo().PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused);
                return session != null && Wait(session.TryPlayAsync().AsTask());
            });
        }

        static IEnumerable<GlobalSystemMediaTransportControlsSession> SessionsOf(string process)
        {
            var manager = Wait(GlobalSystemMediaTransportControlsSessionManager.RequestAsync().AsTask());
            if (manager == null) return Enumerable.Empty<GlobalSystemMediaTransportControlsSession>();
            return manager.GetSessions().Where(s => Matches(s.SourceAppUserModelId, process));
        }

        public static bool Matches(string appId, string process)
        {
            appId = (appId ?? "").ToLowerInvariant();
            process = process.ToLowerInvariant();
            return process == "firefox" ? FirefoxIds.Any(appId.Contains) : appId.Contains(process);
        }

        static T Wait<T>(Task<T> task) { return task.Wait(TimeoutMs) ? task.Result : default(T); }

        static bool Guard(Func<bool> action)
        {
            // Missing API, a player that closed mid-call, or a player that refuses.
            try { return action(); }
            catch (Exception) { return false; }
        }
    }
}
