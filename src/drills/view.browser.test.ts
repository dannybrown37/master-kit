import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loudness } from "../analysis/loudness.ts";
import { dbToAmp } from "../analysis/test-signals.ts";
import { renderDrill } from "../audio/drill-render.ts";
import { channelsOf } from "../desk/desk.ts";
import { audioBuffer, rmsDb, songChannels } from "../test-browser.ts";
import { LEVELS, STREAK_TO_LEVEL_UP } from "./drills.ts";
import type { DrillProcess, Question } from "./drills.ts";
import { DrillView } from "./view.ts";

const RATE = 44100;
const song = audioBuffer(songChannels(10));
const question: Question = { kind: "eq", level: 0, answer: 0, clipStart: 1, clipSeconds: 4 };

describe("renderDrill", () => {
  const side = (b: AudioBuffer): Float32Array => b.getChannelData(0).map((x, i) => x - b.getChannelData(1)[i]);

  it.each<[string, DrillProcess]>([
    ["EQ", { kind: "eq", freq: 100, gainDb: 12, q: 1.4 }],
    ["compression", { kind: "comp", depthDb: 24, ratio: 6, attackMs: 10, releaseMs: 120 }],
    ["limiting", { kind: "limit", depthDb: 12, releaseMs: 50 }],
    ["width", { kind: "width", width: 180 }],
  ])("changes the sound with %s, but not its loudness", async (_label, process) => {
    const { a, b, gains } = await renderDrill(song, question, process);
    const [left, processed] = [a.getChannelData(0), b.getChannelData(0)];
    expect([a.length, b.length]).toEqual([4 * RATE, 4 * RATE]);
    expect(rmsDb(processed.map((x, i) => x - left[i]))).toBeGreaterThan(rmsDb(left) - 40);
    const heard = (buffer: AudioBuffer, gain: number): number => loudness(channelsOf(buffer).map((c) => c.map((x) => x * gain)), RATE).integrated;
    expect(heard(b, gains.b)).toBeCloseTo(heard(a, gains.a), 1);
  });

  it("leaves B identical for the 'none' answer", async () => {
    const { a, b, gains } = await renderDrill(song, question, { kind: "none" });
    expect(b.getChannelData(1)).toEqual(a.getChannelData(1));
    expect(gains.a).toBe(gains.b);
  });

  it("lines the limiter's output up with the clip", async () => {
    const { a, b } = await renderDrill(song, question, { kind: "limit", depthDb: -20, releaseMs: 50 });
    const gain = dbToAmp(rmsDb(b.getChannelData(0)) - rmsDb(a.getChannelData(0)));
    const left = a.getChannelData(0);
    expect(rmsDb(b.getChannelData(0).map((x, i) => x / gain - left[i]))).toBeLessThan(rmsDb(left) - 60);
  });

  it("takes the sides out for mono", async () => {
    const { a, b } = await renderDrill(song, question, { kind: "width", width: 0 });
    expect(rmsDb(side(a))).toBeGreaterThan(-40);
    expect(rmsDb(side(b))).toBeLessThan(-100);
  });

  it("refuses a clip past the end", async () => {
    await expect(renderDrill(song, { ...question, clipStart: 11 }, { kind: "none" })).rejects.toThrow("clip is outside the song");
  });
});

describe("DrillView", () => {
  let ctx: AudioContext;
  let view: DrillView;

  const text = (): string => view.el.textContent ?? "";
  const key = async (k: string): Promise<void> => {
    await view.keyAction(new KeyboardEvent("keydown", { key: k }))?.();
  };
  /** Math.random = 0 makes the first choice the right one, and the clip start at the top. */
  const firstChoiceIsRight = (): void => void vi.spyOn(Math, "random").mockReturnValue(0);

  beforeEach(() => {
    localStorage.clear();
    firstChoiceIsRight();
    ctx = new AudioContext();
    view = new DrillView(ctx, () => song);
  });
  afterEach(async () => {
    view.leave();
    vi.restoreAllMocks();
    await ctx.close();
  });

  it("asks for a song first", async () => {
    view = new DrillView(ctx, () => null);
    await view.enter();
    expect(text()).toContain("load a song first");
  });

  it("asks, then says you're right, and counts it", async () => {
    await view.enter();
    expect(text()).toContain(LEVELS.eq[0].prompt);
    await key("1");
    expect(text()).toContain(`✓ right: ${LEVELS.eq[0].choices[0].label}`);
    expect(text()).toContain("streak 1 · best 1 · 1/1 right");
  });

  it("tells you what it was when you're wrong, and takes only one answer", async () => {
    await view.enter();
    await key("2");
    await key("1");
    expect(text()).toContain(`✗ it was ${LEVELS.eq[0].choices[0].label} (you said ${LEVELS.eq[0].choices[1].label})`);
    expect(text()).toContain("0/1 right");
    expect([...view.el.querySelectorAll(".choices button")].map((b) => b.className)).toEqual(["right", "wrong", ""]);
  });

  it("ignores an answer that isn't on the list", async () => {
    await view.enter();
    await key("9");
    expect(text()).toContain("0/0 right");
  });

  it("levels up after a streak, and remembers it", async () => {
    await view.enter();
    for (let i = 0; i < STREAK_TO_LEVEL_UP; i++) {
      await key("1");
      await key("n");
    }
    expect(text()).toContain("Level 2/5");
    const again = new DrillView(ctx, () => song);
    again.render();
    expect(again.el.textContent).toContain("Level 2/5");
  });

  it("loops A and B, flips between them, and keeps playing into the next question", async () => {
    await view.enter();
    await key(" ");
    expect(text()).toContain("■ stop");
    const on = (): string => [...view.el.querySelectorAll("button.on")].at(-1)?.textContent ?? "";
    expect(on()).toBe("A original");
    await key("a");
    expect(on()).toBe("B processed");
    await key("Enter");
    expect(text()).toContain("■ stop");
    expect(on()).toBe("A original");
    await key(" ");
    expect(text()).toContain("▶ play loop");
  });

  it("switches drills by key and by button", async () => {
    await view.enter();
    await key("t");
    expect(text()).toContain(LEVELS.comp[0].prompt);
    [...view.el.querySelectorAll("button")].find((b) => b.textContent === "Stereo width")?.click();
    await vi.waitFor(() => expect(text()).toContain(LEVELS.width[0].prompt), { timeout: 10_000 });
  });

  it("drops the question with the song", async () => {
    await view.enter();
    await key("1");
    view.songChanged();
    await view.enter();
    expect(text()).toContain(LEVELS.eq[0].prompt);
  });

  it("has no action for other keys", () => {
    expect(view.keyAction(new KeyboardEvent("keydown", { key: "q" }))).toBeNull();
  });
});
