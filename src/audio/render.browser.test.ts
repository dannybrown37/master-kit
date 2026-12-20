import { describe, expect, it } from "vitest";
import { analyze } from "../analysis/report.ts";
import { truePeak } from "../analysis/peak.ts";
import { sine, stereo } from "../analysis/test-signals.ts";
import { MODULES, defaultSettings, noBypass } from "../master/settings.ts";
import type { Bypass, Settings } from "../master/settings.ts";
import { RATE, audioBuffer, rmsDb, songChannels, wav } from "../test-browser.ts";
import { measure } from "./measure.ts";
import { decodeNative, renderMaster } from "./render.ts";

const ALL_OFF = Object.fromEntries(MODULES.map((m) => [m, true])) as Bypass;
const settings = (over: Partial<Settings>): Settings => ({ ...defaultSettings(), ...over });
/** The largest difference between two signals, in dBFS. */
const differenceDb = (a: Float32Array, b: Float32Array): number => {
  expect(a.length).toBe(b.length);
  return 20 * Math.log10(a.reduce((worst, x, i) => Math.max(worst, Math.abs(x - b[i])), 0));
};
const middle = (x: Float32Array): Float32Array => x.subarray(RATE, 2 * RATE);

describe("renderMaster", () => {
  it("passes the song through, sample-aligned, with every module bypassed", async () => {
    const song = songChannels(2);
    const { master, original, sampleRate } = await renderMaster(audioBuffer(song), settings({ limDrive: 12 }), ALL_OFF);
    expect(sampleRate).toBe(RATE);
    for (const c of [0, 1]) {
      expect(differenceDb(original[c], song[c])).toBe(-Infinity);
      expect(differenceDb(master[c], song[c])).toBeLessThan(-110);
    }
  });

  it("never lets the limiter pass its ceiling, however hard it is driven", async () => {
    const { master } = await renderMaster(audioBuffer(songChannels(3)), settings({ limDrive: 12, limCeiling: -1 }), noBypass());
    expect(truePeak(master, RATE)).toBeLessThanOrEqual(-1 + 0.05);
    expect(rmsDb(master[0])).toBeGreaterThan(rmsDb(songChannels(3)[0]) + 6);
  });

  it("turns a tone at the EQ bell's centre up by the bell's gain", async () => {
    const tone = audioBuffer(stereo(sine(400, 3, -24, RATE)));
    const bypass = { ...ALL_OFF, eq: false };
    const flat = await renderMaster(tone, defaultSettings(), bypass);
    const boosted = await renderMaster(tone, settings({ eqMudFreq: 400, eqMudGain: 5 }), bypass);
    expect(rmsDb(middle(boosted.master[0])) - rmsDb(middle(flat.master[0]))).toBeCloseTo(5, 1);
  });

  it("collapses to mono at width 0 and leaves the middle alone", async () => {
    const { master } = await renderMaster(audioBuffer(songChannels(3)), settings({ eqWidth: 0 }), { ...ALL_OFF, eq: false });
    const difference = middle(master[0]).map((x, i) => x - middle(master[1])[i]);
    expect(rmsDb(middle(master[0]))).toBeGreaterThan(-40);
    expect(rmsDb(difference)).toBeLessThan(-100);
  });

  it("renders only the asked-for part of the song", async () => {
    const song = songChannels(3);
    const { master } = await renderMaster(audioBuffer(song), defaultSettings(), ALL_OFF, 1, 0.5);
    expect(differenceDb(master[0].slice(2000), song[0].slice(RATE + 2000, 1.5 * RATE))).toBeLessThan(-110);
  });

  it("refuses a range past the end of the song", async () => {
    await expect(renderMaster(audioBuffer(songChannels(1)), defaultSettings(), ALL_OFF, 5)).rejects.toThrow("nothing to render");
  });
});

describe("decodeNative", () => {
  it.each([22050, 44100, 48000])("keeps a %d Hz file at its own rate", async (rate) => {
    const buffer = await decodeNative(wav(stereo(sine(440, 0.5, -12, rate)), rate), 96000);
    expect([buffer.sampleRate, buffer.length]).toEqual([rate, rate / 2]);
  });
});

describe("measure", () => {
  it("gives the worker's report for each song, and leaves the caller's samples alone", async () => {
    const [quiet, loud] = [songChannels(3, -24), songChannels(3, -6)];
    const reports = await Promise.all([measure(quiet, RATE), measure(loud, RATE)]);
    expect(reports).toEqual([analyze(quiet, RATE), analyze(loud, RATE)]);
    expect(quiet[0].length).toBe(3 * RATE);
  });

  it("reports what went wrong in the worker", async () => {
    await expect(measure([], RATE)).rejects.toThrow();
  });
});
