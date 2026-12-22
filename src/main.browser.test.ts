import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyze } from "./analysis/report.ts";
import { TARGETS } from "./analysis/targets.ts";
import { serveLibrary, songChannels, wav } from "./test-browser.ts";

const SONG = "song.wav";
const channels = songChannels(3);
const home = location.href;
let run = 0;

/** Loads the page's entry as a fresh visit to `query` (a module runs once per URL). */
async function visit(query: string): Promise<string> {
  document.body.innerHTML = `<div id="app">loading…</div>`;
  delete document.documentElement.dataset.status;
  history.replaceState(null, "", `/?${query}`);
  await import(/* @vite-ignore */ `/src/main.ts?visit=${++run}`);
  await vi.waitFor(() => expect(document.documentElement.dataset.status).toBeDefined(), { timeout: 40_000 });
  return document.documentElement.dataset.status ?? "";
}

function pulled(which: "master" | "original", length: number): Float32Array[] {
  return [0, 1].map((c) => {
    const bytes = Uint8Array.from(atob(window.__renderChunk!(which, c, 0, length)), (ch) => ch.charCodeAt(0));
    return new Float32Array(bytes.buffer);
  });
}

beforeEach(() => {
  localStorage.clear();
  serveLibrary({ [SONG]: wav(channels) });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  window.__engine?.pause();
  if (window.__engine) window.__engine.onChange = (): void => {};
  await window.__engine?.ctx.close();
  delete window.__engine;
  history.replaceState(null, "", home);
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the Desk", () => {
  it("is ready with ?drills only once Drills can take keys", async () => {
    expect(await visit(`track=${SONG}&drills=1`)).toBe("ready");
    expect(document.querySelector(".panel.drill")).not.toBeNull();
  });

  it("opens the asked-for song with the URL's knobs", async () => {
    expect(await visit(`track=${SONG}&set=${encodeURIComponent('{"limDrive":4}')}`)).toBe("ready");
    expect(window.__engine?.state.settings.limDrive).toBe(4);
    expect(window.__engine?.state.playing).toBe(false);
  });

  it("starts playing with ?autoplay", async () => {
    await visit(`track=${SONG}&autoplay`);
    expect(window.__engine?.state.playing).toBe(true);
  });

  it("opens on the drills with ?drills", async () => {
    await visit(`track=${SONG}&drills=1`);
    await vi.waitFor(() => expect(document.querySelector<HTMLElement>(".drill")?.hidden).toBe(false));
  });
});

describe("?render", () => {
  it("hands over the rendered part of the song", async () => {
    const off = "eq,tame,multi,comp,color,limiter";
    expect(await visit(`render=1&track=${SONG}&bypass=${off}&from=1&seconds=0.5`)).toBe("ready");
    expect(window.__render).toEqual({ sampleRate: 44100, length: 22050 });
    const [left] = pulled("original", 22050);
    left.forEach((x, i) => {
      if (Math.abs(x - channels[0][44100 + i]) > 1e-6) throw new Error(`sample ${i} differs`);
    });
  });

  it.each([
    ["render=1", "render mode needs ?track="],
    ["auto=1", "auto mode needs ?track="],
    ["render=1&track=gone.wav", 'could not load track "gone.wav" (404)'],
    [`render=1&track=${SONG}&set={nope`, "?set= is not valid JSON"],
  ])("shows what is wrong with ?%s", async (query, why) => {
    expect(await visit(query)).toBe("error");
    expect(document.querySelector("#app")?.textContent).toContain(`error: ${why}`);
  });
});

it("?auto masters the song to the target and reports on the audio it hands over", async () => {
  expect(await visit(`auto=1&track=${SONG}&ref=${SONG}&genre=edm`)).toBe("ready");
  const { master, steps, original } = window.__auto!;
  expect(Math.abs(master.integrated - TARGETS.integrated)).toBeLessThanOrEqual(TARGETS.integratedTolerance);
  expect(steps.length).toBeGreaterThan(1);
  const { length, sampleRate } = window.__render!;
  expect(analyze(pulled("master", length), sampleRate).integrated).toBeCloseTo(master.integrated, 5);
  expect(analyze(pulled("original", length), sampleRate).integrated).toBeCloseTo(original.integrated, 5);
});
