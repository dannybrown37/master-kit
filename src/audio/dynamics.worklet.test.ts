/** The worklet runs on the audio thread, out of reach of a page test, so its scope is stood up here. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sine, stereo } from "../analysis/test-signals.ts";
import { defaultSettings, limiterParams, multibandParams, noBypass } from "../master/settings.ts";
import type { Settings } from "../master/settings.ts";
import { REPORT_SECONDS } from "./messages.ts";
import type { FromDynamics, FromMeter } from "./messages.ts";

const RATE = 48000;
const QUANTUM = 128;

interface FakePort {
  onmessage: ((ev: { data: unknown }) => void) | null;
  posted: unknown[];
  postMessage(m: unknown): void;
}
interface Node {
  port: FakePort;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

const registered = new Map<string, new (options?: unknown) => Node>();

beforeAll(async () => {
  vi.stubGlobal("sampleRate", RATE);
  vi.stubGlobal("registerProcessor", (name: string, ctor: new () => Node) => registered.set(name, ctor));
  vi.stubGlobal(
    "AudioWorkletProcessor",
    class {
      readonly port: FakePort = {
        onmessage: null,
        posted: [],
        postMessage(m: unknown): void {
          this.posted.push(m);
        },
      };
    },
  );
  await import("./dynamics.worklet.ts");
});
afterAll(() => {
  vi.unstubAllGlobals();
});

function create(name: string, params?: unknown): Node {
  const Ctor = registered.get(name);
  if (!Ctor) throw new Error(`${name} is not registered`);
  return new Ctor({ processorOptions: { params } });
}

/** Feeds `signal` through in audio-thread blocks and returns the output's first channel. */
function run(node: Node, signal: Float32Array[]): Float32Array {
  const out = new Float32Array(signal[0].length);
  for (let at = 0; at + QUANTUM <= signal[0].length; at += QUANTUM) {
    const output = [new Float32Array(QUANTUM), new Float32Array(QUANTUM)];
    expect(node.process([signal.map((c) => c.subarray(at, at + QUANTUM))], [output])).toBe(true);
    out.set(output[0], at);
  }
  return out;
}

const knobs = (over: Partial<Settings>): Settings => ({ ...defaultSettings(), ...over });
const loud = stereo(sine(1000, 1, -3, RATE));

describe("dynamics processors", () => {
  it("registers every module the chain builds", () => {
    expect([...registered.keys()].sort()).toEqual(["color", "compressor", "limiter", "meter", "multiband", "tamer"]);
  });

  it("reports the worst gain reduction about ten times a second, then starts over", () => {
    const node = create("limiter", limiterParams(knobs({ limDrive: 9, limCeiling: -1 }), noBypass()));
    run(node, loud);
    const reports = node.port.posted as FromDynamics[];
    expect(reports.length).toBeCloseTo(1 / REPORT_SECONDS, -1);
    expect(reports[4].db).toBeCloseTo(9 - 3 + 1, 0);
    node.port.posted.length = 0;
    run(node, stereo(new Float32Array(RATE)));
    expect((node.port.posted as FromDynamics[]).at(-1)?.db).toBeCloseTo(0, 1);
  });

  it("takes new knobs while running", () => {
    const node = create("limiter", limiterParams(knobs({ limDrive: 0 }), noBypass()));
    const before = Math.max(...run(node, stereo(sine(1000, 1, -30, RATE))).slice(RATE / 2));
    node.port.onmessage?.({ data: { type: "params", params: limiterParams(knobs({ limDrive: 12 }), noBypass()) } });
    const after = Math.max(...run(node, stereo(sine(1000, 1, -30, RATE))).slice(RATE / 2));
    expect(20 * Math.log10(after / before)).toBeCloseTo(12, 0);
  });

  it("reports each band of the multiband", () => {
    const node = create("multiband", multibandParams(knobs({ mbMidThreshold: -30 }), noBypass()));
    run(node, loud);
    const [low, mid, high] = (node.port.posted as FromDynamics[]).at(-1)?.bands ?? [];
    expect(mid).toBeGreaterThan(3);
    expect(Math.max(low, high)).toBe(0);
  });

  it.each([
    ["nothing is connected", []],
    ["one channel arrives", [loud[0]]],
  ])("keeps both outputs filled when %s", (_label, input) => {
    const node = create("compressor", { thresholdDb: 0, ratio: 1, kneeDb: 0, attackMs: 10, releaseMs: 100, makeupDb: 0, sidechainHz: 0, rmsMs: 0 });
    const output = [new Float32Array(QUANTUM), new Float32Array(QUANTUM)];
    node.process([input.map((c) => c.subarray(0, QUANTUM))], [output]);
    expect(output[1]).toEqual(output[0]);
    expect(output[0].some((x) => x !== 0)).toBe(input.length > 0);
  });
});

describe("meter", () => {
  const last = (node: Node): FromMeter["reading"] => (node.port.posted as FromMeter[]).at(-1)!.reading;

  it("reads loudness, peaks and stereo image, and forgets them on reset", () => {
    const node = create("meter");
    run(node, loud);
    expect(last(node).momentary).toBeCloseTo(-3, 0);
    expect(last(node).truePeak).toBeCloseTo(-3, 1);
    expect(last(node).peak).toBeCloseTo(-3, 1);
    expect(last(node).correlation).toBeCloseTo(1, 5);

    node.port.onmessage?.({ data: { type: "reset" } });
    run(node, stereo(new Float32Array(RATE)));
    expect(last(node)).toMatchObject({ momentary: -Infinity, integrated: -Infinity, peak: -Infinity });
    expect(last(node).truePeak).toBeLessThan(-100);
  });

  it("keeps reporting silence when nothing is connected", () => {
    const node = create("meter");
    for (let i = 0; i < 100; i++) node.process([[]], []);
    expect(last(node).momentary).toBe(-Infinity);
  });
});
