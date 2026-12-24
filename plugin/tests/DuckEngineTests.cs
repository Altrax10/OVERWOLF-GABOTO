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
        public bool Muted { get; set; }
        public float Heard { get { return Muted ? 0 : Volume; } }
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

    static readonly Dictionary<string, bool> Mute = new Dictionary<string, bool> { { "chrome", false } };
    static readonly Dictionary<string, bool> Pause = new Dictionary<string, bool> { { "chrome", true } };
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
        StaysSilentWhenTheVolumeIsMovedWhileDucked();
        ResumesOnlyWhatItPaused();
        GivesBackTheVolumeOfARemovedApp();
        RestoresAfterACrash();
        ZeroFadeFinishesARunningFade();
        APlayerThatWritesOldVolumesBackCannotTurnItselfDown();
        RestoreForgetsAWrongVolume();
        ANewSongIsHeardAfterAnAppWasLeftAtZero();
        SilenceNeverTouchesSpotifysVolume();
        ReleasesEverythingWhenItHasToStop();
        HealsOnlyWhatWasLeftSilent();
        Console.WriteLine(failures == 0 ? "All engine checks passed" : failures + " failed");
        return failures == 0 ? 0 : 1;
    }

    static void FadesFromTheUsersVolumeAndBack()
    {
        var f = new Fake(); var s = f.Add("chrome", 0.6f); var game = f.Add("valorant", 1f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(Mute, 0.5, 300, now);
        e.Tick(150); Near(0.45, s.Heard, "halfway through the fade");
        now = 150; Settle(e, ref now); Near(0.3, s.Heard, "half of the user's 0.6");
        Near(0.6, e.OriginalVolumes["chrome"], "remembers the original");
        e.Apply(Mute, 1, 300, now); Settle(e, ref now);
        Near(0.6, s.Heard, "back to the user's volume");
        Near(1, game.Heard, "other apps untouched");
        for (var i = 0; i < 5; i++) e.Tick(now += 500);
        Near(DuckEngine.Idle, e.Tick(now), "sleeps when done");
    }

    static void KeepsTheUsersVolumeWhenAFadeIsInterrupted()
    {
        var f = new Fake(); var s = f.Add("chrome", 0.8f);
        var e = new DuckEngine(f, f); long now = 0;
        for (var i = 0; i < 6; i++) { e.Apply(Mute, i % 2, 300, now); now += 100; e.Tick(now); }
        e.Apply(Mute, 1, 300, now); Settle(e, ref now);
        Near(0.8, s.Heard, "no drift after interrupted fades");
    }

    static void SilencesASongThatStartsMidRound()
    {
        var f = new Fake(); f.Add("chrome", 0.7f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(Mute, 0, 0, now); Settle(e, ref now);
        var late = f.Add("chrome", 0f); var loud = f.Add("chrome", 1f);
        e.Tick(now += 2000);
        Near(0, loud.Heard, "a new session is silenced");
        e.Apply(Mute, 1, 0, now); Settle(e, ref now);
        Near(0.7, late.Heard, "a session reopened at our 0 gets the real volume");

        var empty = new Fake(); e = new DuckEngine(empty, empty); now = 0;
        e.Apply(Mute, 0, 0, now); Settle(e, ref now);
        var first = empty.Add("chrome", 0.9f);
        e.Tick(now += 2000); Near(0, first.Heard, "a player opened mid-round is silenced");
        e.Apply(Mute, 1, 0, now); Settle(e, ref now); Near(0.9, first.Heard, "and comes back");
    }

    static void StaysSilentWhenTheVolumeIsMovedWhileDucked()
    {
        var f = new Fake(); var s = f.Add("chrome", 1f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(Mute, 0, 0, now); Settle(e, ref now);
        s.Volume = 0.25f; e.Tick(now += 2000);
        Near(0, s.Heard, "turned down again");
        e.Apply(Mute, 1, 0, now); Settle(e, ref now);
        Near(1, s.Heard, "the volume from before the round");
    }

    static void ResumesOnlyWhatItPaused()
    {
        var f = new Fake(); f.Add("chrome", 1f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(Pause, 0, 300, now); e.Tick(100); Near(0, f.Calls.Count, "no pause before silence");
        now = 100; Settle(e, ref now); e.Tick(now += 2000);
        Near(1, e.PausedApps.Count(), "reports the paused app");
        e.Apply(Pause, 1, 0, now); Settle(e, ref now);
        Near(1, f.Calls.SequenceEqual(new[] { "pause chrome", "play chrome" }) ? 1 : 0, "one pause, one play");

        f = new Fake { Playing = false }; f.Add("chrome", 1f); e = new DuckEngine(f, f); now = 0;
        e.Apply(Pause, 0, 0, now); Settle(e, ref now);
        e.Apply(Pause, 1, 0, now); Settle(e, ref now);
        Near(0, f.Calls.Count(c => c.StartsWith("play")), "music the user stopped stays stopped");
    }

    static void GivesBackTheVolumeOfARemovedApp()
    {
        var f = new Fake(); var s = f.Add("chrome", 0.4f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(Mute, 0, 0, now); Settle(e, ref now);
        e.Apply(new Dictionary<string, bool>(), 0, 0, now); Settle(e, ref now);
        Near(0.4, s.Heard, "removed app gets its volume back");
    }

    static void ZeroFadeFinishesARunningFade()
    {
        var f = new Fake(); var s = f.Add("chrome", 0.8f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(Mute, 0, 0, now); Settle(e, ref now);
        e.Apply(Mute, 1, 1000, now); e.Tick(now += 100);
        e.Apply(Mute, 1, 0, now); e.Tick(now);
        Near(0.8, s.Heard, "full volume at once when the app closes");
    }

    /// <summary>Spotify moves its own slider with the mixer, and writes a slightly older value back.</summary>
    static void APlayerThatWritesOldVolumesBackCannotTurnItselfDown()
    {
        var f = new Fake(); var s = f.Add("chrome", 0.8f);
        var e = new DuckEngine(f, f); long now = 0;
        var levels = new[] { 0, 1, 0.4, 0, 0.7, 1 };
        for (var round = 0; round < 60; round++)
        {
            e.Apply(Mute, levels[round % levels.Length], 300, now);
            for (var i = 0; i < 14; i++)
            {
                var before = s.Volume;
                e.Tick(now += 30);
                if (i == 10) s.Volume = before + (s.Volume - before) * 0.5f;
                if (i == 11) s.Volume = Math.Max(0.05f, s.Volume - 0.1f);
            }
            if (round % 4 == 0) e.Tick(now += 2000);
        }
        e.Apply(Mute, 1, 300, now); Settle(e, ref now); e.Tick(now += 500);
        Near(0.8, s.Heard, "still the user's volume after 60 changes");
    }

    static void RestoreForgetsAWrongVolume()
    {
        var f = new Fake(); var s = f.Add("chrome", 0.01f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(Mute, 0, 0, now); Settle(e, ref now);
        e.Restore(new Dictionary<string, float> { { "chrome", 1f } });
        e.Apply(Mute, 0.5, 0, now); Settle(e, ref now); Near(0.5, s.Heard, "half of the repaired volume");
        e.Apply(Mute, 1, 0, now); Settle(e, ref now); Near(1, s.Heard, "and all of it");
    }

    static void ANewSongIsHeardAfterAnAppWasLeftAtZero()
    {
        var f = new Fake(); f.Add("chrome", 0f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(Mute, 0.5, 0, now); Settle(e, ref now);
        var next = f.Add("chrome", 0.9f);
        e.Tick(now += 2000); e.Tick(now += 2000);
        Near(0.5, next.Heard, "the next song keeps playing");
    }

    static void SilenceNeverTouchesSpotifysVolume()
    {
        var f = new Fake(); var s = f.Add("spotify", 0.7f);
        var spotify = new Dictionary<string, bool> { { "spotify", false } };
        var e = new DuckEngine(f, f); long now = 0;
        for (var i = 0; i < 6; i++)
        {
            e.Apply(spotify, i % 2, 400, now); e.Tick(now += 30);
            Near(i % 2 == 0 ? 0 : 0.7, s.Heard, "switched at once");
            Near(0.7, s.Volume, "Spotify's own volume stays put");
        }
    }

    static void ReleasesEverythingWhenItHasToStop()
    {
        var f = new Fake(); var s = f.Add("chrome", 0.6f); var other = f.Add("vlc", 0.9f);
        var e = new DuckEngine(f, f); long now = 0;
        e.Apply(new Dictionary<string, bool> { { "chrome", false }, { "vlc", true } }, 0, 300, now); Settle(e, ref now);
        e.Release();
        Near(0.6, s.Heard, "released"); Near(0.9, other.Heard, "released"); Near(1, f.Calls.Contains("play vlc") ? 1 : 0, "plays again");
        Near(DuckEngine.Idle, e.Tick(now), "and holds nothing");
    }

    static void HealsOnlyWhatWasLeftSilent()
    {
        var f = new Fake(); var zero = f.Add("chrome", 0.01f); var low = f.Add("chrome", 0.3f); var other = f.Add("discord", 0f);
        low.Muted = true;
        new DuckEngine(f, f).Heal(new[] { "chrome" });
        Near(1, zero.Heard, "zero becomes audible"); Near(0.3, low.Heard, "a chosen volume is kept"); Near(0, other.Heard, "others untouched");
    }

    static void RestoresAfterACrash()
    {
        var f = new Fake(); var s = f.Add("chrome", 0f);
        new DuckEngine(f, f).Restore(new Dictionary<string, float> { { "chrome", 0.65f } });
        Near(0.65, s.Heard, "restored after a crash");
    }
}
