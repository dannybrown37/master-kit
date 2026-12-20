import { describe, expect, it, vi } from "vitest";
import { TARGETS } from "../analysis/targets.ts";
import { ANALYSER_TILT_DB_PER_OCT, tiltedShares } from "../analysis/spectrum.ts";
import { STYLES } from "../master/shootout.ts";
import { defaultSettings, noBypass } from "../master/settings.ts";
import { report } from "../master/test-report.ts";
import { autoMaster, driveForTarget, shootout } from "./auto.ts";

/** The chain stands in as plain gain: a stereo 1 kHz sine at -20 dBFS (-20 LUFS) raised by Drive. */
vi.mock("./render.ts", async () => {
  const { sine, faded, stereo, dbToAmp } = await import("../analysis/test-signals.ts");
  const base = faded(sine(1000, 3, -20));
  return {
    renderMaster: vi.fn(async (_buffer: AudioBuffer, settings: { limDrive: number }) => ({
      sampleRate: 48000,
      master: stereo(base.map((x) => x * dbToAmp(settings.limDrive))),
      original: stereo(base),
    })),
  };
});

vi.mock("./measure.ts", async () => {
  const { analyze } = await import("../analysis/report.ts");
  return { measure: vi.fn(async (channels: Float32Array[], sampleRate: number) => analyze(channels, sampleRate)) };
});

const buffer = {} as AudioBuffer;
const original = report({}, tiltedShares(ANALYSER_TILT_DB_PER_OCT));

describe("driveForTarget", () => {
  it("finds the Drive for the loudness target and keeps that render", async () => {
    const drives: number[] = [];
    const { result, audio } = await driveForTarget(buffer, defaultSettings(), noBypass(), (d) => drives.push(d));
    expect(result.reached).toBe(true);
    expect(result.drive).toBeCloseTo(6, 0);
    expect(result.lufs).toBeCloseTo(TARGETS.integrated, 0);
    expect(drives).toEqual(result.steps.map((s) => s.drive));
    expect(drives[0]).toBe(0);
    expect(audio?.master[0][48000]).toBeDefined();
  });

  it("stops rendering and keeps nothing once cancelled", async () => {
    const onRender = vi.fn();
    const { result, audio } = await driveForTarget(buffer, defaultSettings(), noBypass(), onRender, () => true);
    expect(onRender).not.toHaveBeenCalled();
    expect(result.lufs).toBeNaN();
    expect(audio).toBeNull();
  });
});

describe("shootout", () => {
  it("renders each style to the loudness target", async () => {
    const progress: string[] = [];
    const out = await shootout(buffer, original, {}, (t) => progress.push(t));
    expect(Object.keys(out?.versions ?? {})).toEqual([...STYLES]);
    for (const style of STYLES) expect(out?.versions[style].limDrive).toBeCloseTo(6, 0);
    expect(progress.some((t) => t.startsWith(`shootout: version ${STYLES.length} of ${STYLES.length}`))).toBe(true);
  });

  it("is null when cancelled", async () => {
    expect(await shootout(buffer, original, {}, () => {}, () => true)).toBeNull();
  });
});

describe("autoMaster", () => {
  it("plans, sets Drive by rendering and reports the result", async () => {
    const progress: string[] = [];
    const out = await autoMaster(buffer, original, {}, (t) => progress.push(t));
    expect(out?.settings.limDrive).toBeCloseTo(6, 0);
    expect(out?.report.integrated).toBeCloseTo(TARGETS.integrated, 0);
    expect(out?.steps.some((s) => s.startsWith("Limiter: Drive"))).toBe(true);
    expect(out?.steps.at(-1)).toMatch(/^Result: \d+\/100/);
    expect(progress).toContain("auto-master: measuring…");
  });

  it("is null when cancelled", async () => {
    expect(await autoMaster(buffer, original, {}, () => {}, () => true)).toBeNull();
  });
});
