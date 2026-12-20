import { afterEach, expect, it, vi } from "vitest";
import { analyze } from "../analysis/report.ts";
import { sine, stereo } from "../analysis/test-signals.ts";
import type { MeasureReply } from "./measure.ts";

const channels = stereo(sine(1000, 1, -20));

afterEach(() => {
  vi.unstubAllGlobals();
});

it("answers each request under its own id, with the report or the reason there is none", async () => {
  const replies: MeasureReply[] = [];
  const scope = { onmessage: null as ((ev: unknown) => void) | null, postMessage: (r: MeasureReply): number => replies.push(r) };
  vi.stubGlobal("self", scope);
  await import("./analysis.worker.ts");
  scope.onmessage?.({ data: { id: 7, channels, sampleRate: 48000 } });
  scope.onmessage?.({ data: { id: 8, channels: null, sampleRate: 48000 } });
  expect(replies[0]).toEqual({ id: 7, report: analyze(channels, 48000) });
  expect(replies[1]).toEqual({ id: 8, error: expect.stringMatching(/null/) });
});
