import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultSettings, noBypass } from "../master/settings.ts";
import { RATE, rms, scaled, songChannels, wav } from "../test-browser.ts";
import { DYNAMICS, Engine, SPECTRUM_BINS } from "./engine.ts";

const SONG = songChannels(8);

let engine: Engine;
let heard: AnalyserNode;

/** RMS of what reaches the left speaker right now. */
function level(): number {
  const x = new Float32Array(heard.fftSize);
  heard.getFloatTimeDomainData(x);
  return rms(x);
}

async function loadSong(): Promise<void> {
  await engine.load(wav(SONG));
}

beforeEach(async () => {
  engine = await Engine.create();
  heard = new AnalyserNode(engine.ctx, { fftSize: 8192 });
  // The speakers' feed is private on purpose; CLAUDE.md names tapping it as the way to probe the monitor path.
  const taps = engine as unknown as { stereoOut: GainNode; monoOut: GainNode };
  // The left speaker alone: an analyser on both would fold them to mono itself.
  const left = new GainNode(engine.ctx, { channelCount: 2, channelCountMode: "explicit" });
  taps.stereoOut.connect(left);
  taps.monoOut.connect(left);
  left.connect(new ChannelSplitterNode(engine.ctx, { numberOfOutputs: 2 })).connect(heard, 0);
});
afterEach(async () => {
  engine.pause();
  engine.onChange = (): void => {};
  await engine.ctx.close();
});

describe("transport", () => {
  it("does nothing before a song is loaded", async () => {
    await engine.toggle();
    expect(engine.state).toMatchObject({ playing: false, duration: 0 });
  });

  it("plays, meters, pauses where it was, and resumes from there", async () => {
    await loadSong();
    const onChange = vi.fn();
    engine.onChange = onChange;
    await engine.toggle();
    await vi.waitFor(() => expect(engine.state.master.shortTerm).toBeGreaterThan(-60), { timeout: 10_000 });
    expect(level()).toBeGreaterThan(0.001);
    expect(onChange).toHaveBeenCalled();

    await engine.toggle();
    const at = engine.state.position;
    expect(at).toBeGreaterThan(0.2);
    expect(engine.state.playing).toBe(false);

    await engine.play();
    expect(engine.state.position).toBeGreaterThanOrEqual(at);
  });

  it("stops by itself at the end and starts over from the top", async () => {
    await loadSong();
    await engine.seek(7.8);
    await engine.play();
    await vi.waitFor(() => expect(engine.state.playing).toBe(false), { timeout: 10_000 });
    expect(engine.state.position).toBe(engine.state.duration);
    await engine.play();
    expect(engine.state.position).toBeLessThan(1);
  });

  it("counts as finished when the browser says the song ended a moment early", async () => {
    await loadSong();
    await engine.seek(7);
    await engine.play();
    (engine as unknown as { source: AudioBufferSourceNode }).source.dispatchEvent(new Event("ended"));
    expect(engine.state).toMatchObject({ playing: false, position: engine.state.duration });
  });

  it.each([
    [3, 3],
    [-5, 0],
    [99, 8],
  ])("seeks to %d s at %d s", async (to, at) => {
    await loadSong();
    await engine.seek(to);
    expect(engine.state.position).toBeCloseTo(at, 5);
  });

  it("keeps playing through a seek", async () => {
    await loadSong();
    await engine.play();
    await engine.seek(4);
    expect(engine.state.playing).toBe(true);
    expect(engine.state.position).toBeGreaterThanOrEqual(4);
  });
});

describe("what you hear", () => {
  it("turns the original up to the master's loudness for A/B", async () => {
    await loadSong();
    engine.set("limDrive", 12);
    await engine.play();
    await vi.waitFor(() => expect(engine.state.matchDb).toBeGreaterThan(6), { timeout: 15_000 });
    const { master, original, matchDb } = engine.state;
    expect(Math.abs(original.shortTerm + matchDb - master.shortTerm)).toBeLessThan(2);
    const masterLevel = level();
    engine.toggleAB();
    expect(engine.state.listen).toBe("original");
    await vi.waitFor(() => expect(Math.abs(20 * Math.log10(level() / masterLevel))).toBeLessThan(4), { timeout: 5000 });
    engine.toggleAB();
    expect(engine.state.listen).toBe("master");
  });

  it("reports gain reduction only while the limiter works", async () => {
    await loadSong();
    engine.set("limDrive", 12);
    await engine.play();
    await vi.waitFor(() => expect(engine.state.reduction.limiter).toBeGreaterThan(1), { timeout: 10_000 });
    expect(engine.grHistory.limiter.values().length).toBeGreaterThan(0);
    engine.toggleBypass("limiter");
    await vi.waitFor(() => expect(engine.state.reduction.limiter).toBeLessThan(1e-6), { timeout: 10_000 });
  });

  it("drops the stereo difference in mono", async () => {
    const left = songChannels(8)[0];
    await engine.load(wav([left, left.map((x) => -x)]));
    await engine.play();
    await vi.waitFor(() => expect(level()).toBeGreaterThan(0.001), { timeout: 10_000 });
    engine.toggleMono();
    expect(engine.state.mono).toBe(true);
    await vi.waitFor(() => expect(level()).toBeLessThan(1e-5), { timeout: 10_000 });
  });

  it("still plays what both sides share in mono", async () => {
    await loadSong();
    engine.toggleMono();
    await engine.play();
    await vi.waitFor(() => expect(level()).toBeGreaterThan(0.01), { timeout: 10_000 });
  });

  it("solos one band", async () => {
    await loadSong();
    engine.setSolo({ frequency: 900, q: 2 });
    expect(engine.state.solo).toBe(900);
    engine.setSolo({ frequency: 1200, q: 2 });
    expect(engine.state.solo).toBe(1200);
    engine.setSolo(null);
    expect(engine.state.solo).toBeNull();
  });

  it("fills a spectrum that peaks at the song's bass note", async () => {
    await loadSong();
    await engine.play();
    const bins = new Float32Array(SPECTRUM_BINS);
    const peakHz = (): number => {
      engine.spectrum("original", bins);
      return (bins.indexOf(Math.max(...bins)) * engine.ctx.sampleRate) / 2 / SPECTRUM_BINS;
    };
    await vi.waitFor(() => expect(Math.abs(peakHz() - 80)).toBeLessThan(12), { timeout: 10_000 });
  });

  it("fades the end of the song with the Edges knob, and lets go when paused", async () => {
    // The fade follows the sound, not the file: silence after it keeps the song playing however late a busy machine looks.
    const padded = SONG.map((c) => {
      const out = new Float32Array(c.length + 60 * RATE);
      out.set(c);
      return out;
    });
    await engine.load(wav(padded));
    engine.set("edgeFadeOutMs", 4000);
    await engine.seek(5);
    await engine.play();
    const gain = (engine as unknown as { edgeGain: GainNode }).edgeGain.gain;
    await vi.waitFor(() => expect(gain.value).toBeLessThan(0.5), { timeout: 10_000 });
    expect(engine.state.playing).toBe(true);
    engine.pause();
    await vi.waitFor(() => expect(gain.value).toBe(1), { timeout: 5000 });
  });
});

describe("reference", () => {
  it("plays alongside the song with its own level, and clearing it goes back to the master", async () => {
    await loadSong();
    engine.toggleReference();
    expect(engine.state.listen).toBe("master");
    await engine.play();
    await engine.loadReference(wav(scaled(SONG, 6)));
    expect(engine.state).toMatchObject({ playing: true, hasReference: true });
    expect(engine.reference?.duration).toBeCloseTo(8, 3);
    engine.setReferenceMatch(-6);
    engine.toggleReference();
    expect(engine.state).toMatchObject({ listen: "reference", referenceDb: -6 });
    await vi.waitFor(() => expect(engine.state.reference.momentary - engine.state.original.momentary).toBeGreaterThan(5), { timeout: 10_000 });
    engine.clearReference();
    expect(engine.state).toMatchObject({ listen: "master", hasReference: false });
  });
});

describe("snapshot", () => {
  const loud = { ...defaultSettings(), limDrive: 9 };

  it("has nothing to flip to or swap until one is saved", async () => {
    await loadSong();
    engine.toggleSnapshot();
    engine.swapSnapshot();
    expect(engine.state).toMatchObject({ listen: "master", snapshotKnobs: null });
  });

  it("runs its own knobs on the second chain", async () => {
    await loadSong();
    engine.setSnapshot(loud, noBypass());
    await engine.play();
    await vi.waitFor(() => expect(engine.state.snapshot.momentary - engine.state.master.momentary).toBeGreaterThan(5), { timeout: 10_000 });
  });

  it("trades places with the knobs, and the sound you hear stays the same", async () => {
    await loadSong();
    engine.setSnapshot(loud, { ...noBypass(), eq: true });
    engine.toggleSnapshot();
    expect(engine.state.listen).toBe("snapshot");
    engine.swapSnapshot();
    expect(engine.state.listen).toBe("master");
    expect(engine.state.settings.limDrive).toBe(9);
    expect(engine.state.bypass.eq).toBe(true);
    expect(engine.state.snapshotKnobs?.settings).toEqual(defaultSettings());
  });

  it("is dropped with the next song", async () => {
    await loadSong();
    engine.setSnapshot(loud, noBypass());
    engine.toggleSnapshot();
    await loadSong();
    expect(engine.state).toMatchObject({ snapshotKnobs: null, listen: "master" });
  });
});

describe("settings", () => {
  it("clamps a knob to its range", () => {
    expect(engine.set("limDrive", 999)).toBe(12);
    expect(engine.state.settings.limDrive).toBe(12);
  });

  it("cannot add silence to a video's sound, by any route", () => {
    const silence = { ...defaultSettings(), edgeLeadMs: 500, edgeTailMs: 500 };
    engine.setAll(silence);
    expect(engine.state.settings.edgeLeadMs).toBe(500);
    engine.setVideo(true);
    expect(engine.state.settings).toMatchObject({ edgeLeadMs: 0, edgeTailMs: 0 });
    engine.setAll(silence);
    engine.set("edgeLeadMs", 500);
    expect(engine.state.settings).toMatchObject({ edgeLeadMs: 0, edgeTailMs: 0 });
  });

  it("hands out copies, so a caller can't change the engine behind its back", () => {
    const { settings, bypass } = engine.state;
    settings.limDrive = 11;
    bypass.eq = true;
    expect(engine.state.settings.limDrive).toBe(defaultSettings().limDrive);
    expect(engine.state.bypass.eq).toBe(false);
  });

  it("starts every gain-reduction meter at rest", () => {
    for (const module of DYNAMICS) expect(engine.state.reduction[module]).toBe(0);
  });
});
