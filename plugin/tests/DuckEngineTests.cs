using System;
using System.Collections.Generic;
using System.Linq;
using AutoMuteAudio;

/// <summary>Plain console checks, so the engine can be tested on any OS without packages.</summary>
static class DuckEngineTests
{
    sealed class FakeSession : IVolumeSession
    {
        public string Id { get; set; }
        public string Process { get; set; }
        public float Volume { get; set; }
    }

    sealed class Fake : IAudioBackend, IMediaControl
    {
        public readonly List<IVolumeSession> Sessions = new List<IVolumeSession>();
        public readonly List<string> Calls = new List<string>();
        public bool Playing = true;
        public IList<IVolumeSession> GetSessions() { return Sessions.ToList(); }
        public bool TryPause(string p) { Calls.Add("pause " + p); return Playing; }
        public bool TryPlay(string p) { Calls.Add("play " + p); return true; }
        public FakeSession Add(string process, float volume)
        {
            var s = new FakeSession { Id = process + Sessions.Count, Process = process, Volume = volume };
            Sessions.Add(s);
            return s;
        }
    }

    static readonly Dictionary<string, bool> Mute = new Dictionary<string, bool> { { "spotify", false } };
    static readonly Dictionary<string, bool> Pause = new Dictionary<string, bool> { { "spotify", true } };
    static int failures;

    static void Near(double expected, double actual, string what)
    {
        if (Math.Abs(expected - actual) < 0.01) return;
        failures++;
        Console.WriteLine("FAIL {0}: expected {1}, got {2}", what, expected, actual);
    }

    static void Settle(DuckEngine e, ref long now)
    {
        for (var i = 0; i < 100; i++) { now += 30; if (e.Tick(now) != 30) return; }
        failures++;
        Console.WriteLine("FAIL fade never settled");
    }

    static int Main()
    {
        FadesFromTheUsersVolumeAndBack();
        KeepsTheUsersVolumeWhenAFadeIsInterrupted();
        SilencesASongThatStartsMidRound();
        KeepsAVolumeTheUserChangedWhileDucked();
        ResumesOnlyWhatItPaused();
        GivesBackTheVolumeOfARemovedApp();
        RestoresAfterACrash();
        ZeroFadeFinishesARunningFade();
        Console.WriteLine(failures == 0 ? "All engine checks passed" : failures + " failed");
        return failures == 0 ? 0 : 1;
    }

    static void FadesFromTheUsersVolumeAndBack()
    {
        var f = new Fake(); var s = f.Add("spotify", 0.6f); var game = f.Add("valorant", 1f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(Mute, 0.5, 300, now);
        e.Tick(150); Near(0.45, s.Volume, "halfway through the fade");
        now = 150; Settle(e, ref now); Near(0.3, s.Volume, "half of the user's 0.6");
        Near(0.6, e.OriginalVolumes["spotify"], "remembers the original");
        e.Apply(Mute, 1, 300, now); Settle(e, ref now);
        Near(0.6, s.Volume, "back to the user's volume");
        Near(1, game.Volume, "other apps untouched");
        Near(DuckEngine.Idle, e.Tick(now), "sleeps when done");
    }

    static void KeepsTheUsersVolumeWhenAFadeIsInterrupted()
    {
        var f = new Fake(); var s = f.Add("spotify", 0.8f);
        var e = new DuckEngine(f, f); long now = 0;
        for (var i = 0; i < 6; i++) { e.Apply(Mute, i % 2, 300, now); now += 100; e.Tick(now); }
        e.Apply(Mute, 1, 300, now); Settle(e, ref now);
        Near(0.8, s.Volume, "no drift after interrupted fades");
    }

    static void SilencesASongThatStartsMidRound()
    {
        var f = new Fake(); f.Add("spotify", 0.7f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(Mute, 0, 0, now); Settle(e, ref now);
        var late = f.Add("spotify", 0f); var loud = f.Add("spotify", 1f);
        e.Tick(now += 2000);
        Near(0, loud.Volume, "a new session is silenced");
        e.Apply(Mute, 1, 0, now); Settle(e, ref now);
        Near(0.7, late.Volume, "a session reopened at our 0 gets the real volume");

        var empty = new Fake(); e = new DuckEngine(empty, empty); now = 0;
        e.Apply(Mute, 0, 0, now); Settle(e, ref now);
        var first = empty.Add("spotify", 0.9f);
        e.Tick(now += 2000); Near(0, first.Volume, "a player opened mid-round is silenced");
        e.Apply(Mute, 1, 0, now); Settle(e, ref now); Near(0.9, first.Volume, "and comes back");
    }

    static void KeepsAVolumeTheUserChangedWhileDucked()
    {
        var f = new Fake(); var s = f.Add("spotify", 1f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(Mute, 0.5, 0, now); Settle(e, ref now);
        s.Volume = 0.25f; e.Tick(now += 2000);
        e.Apply(Mute, 1, 0, now); Settle(e, ref now);
        Near(0.5, s.Volume, "the user's new volume scales up");
    }

    static void ResumesOnlyWhatItPaused()
    {
        var f = new Fake(); f.Add("spotify", 1f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(Pause, 0, 300, now); e.Tick(100); Near(0, f.Calls.Count, "no pause before silence");
        now = 100; Settle(e, ref now); e.Tick(now += 2000);
        Near(1, e.PausedApps.Count(), "reports the paused app");
        e.Apply(Pause, 1, 0, now); Settle(e, ref now);
        Near(1, f.Calls.SequenceEqual(new[] { "pause spotify", "play spotify" }) ? 1 : 0, "one pause, one play");

        f = new Fake { Playing = false }; f.Add("spotify", 1f); e = new DuckEngine(f, f); now = 0;
        e.Apply(Pause, 0, 0, now); Settle(e, ref now);
        e.Apply(Pause, 1, 0, now); Settle(e, ref now);
        Near(0, f.Calls.Count(c => c.StartsWith("play")), "music the user stopped stays stopped");
    }

    static void GivesBackTheVolumeOfARemovedApp()
    {
        var f = new Fake(); var s = f.Add("spotify", 0.4f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(Mute, 0, 0, now); Settle(e, ref now);
        e.Apply(new Dictionary<string, bool>(), 0, 0, now); Settle(e, ref now);
        Near(0.4, s.Volume, "removed app gets its volume back");
    }

    static void ZeroFadeFinishesARunningFade()
    {
        var f = new Fake(); var s = f.Add("spotify", 0.8f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(Mute, 0, 0, now); Settle(e, ref now);
        e.Apply(Mute, 1, 1000, now); e.Tick(now += 100);
        e.Apply(Mute, 1, 0, now); e.Tick(now);
        Near(0.8, s.Volume, "full volume at once when the app closes");
    }

    static void RestoresAfterACrash()
    {
        var f = new Fake(); var s = f.Add("spotify", 0f);
        new DuckEngine(f, f).Restore(new Dictionary<string, float> { { "spotify", 0.65f } });
        Near(0.65, s.Volume, "restored after a crash");
    }
}
