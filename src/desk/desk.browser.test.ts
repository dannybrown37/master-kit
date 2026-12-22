import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TARGETS } from "../analysis/targets.ts";
import { PARAMS, defaultSettings } from "../master/settings.ts";
import type { Settings } from "../master/settings.ts";
import { fileSampleRate } from "../audio/sample-rate.ts";
import { $, buttonNamed, catchDownloads, choose, drawn, dropFile, giveFile, message, mountDesk, press, scaled, serveLibrary, songChannels, wav } from "../test-browser.ts";
import type { Mounted } from "../test-browser.ts";
import "./desk.css";
import { views } from "./desk.ts";
import { loadSettings, loadTaste, saveSettings } from "./storage.ts";

const SONG = "Night Bus [2024, edm].wav";
const REF = "Reference [2020, rock].wav";
const SLOW = { timeout: 40_000, interval: 50 };

const song = wav(songChannels(5));
const reference = wav(scaled(songChannels(5), 5));

let page: Mounted;

const knobs = (): Settings => page.engine.state.settings;
const row = (label: string): HTMLElement => {
  const match = [...document.querySelectorAll<HTMLElement>("#app .knob")].find((k) => k.querySelector(".label")?.textContent === label);
  if (!match) throw new Error(`no knob "${label}"`);
  return match;
};
const selectedKnob = (): string => $(".panel.module.active .knob.selected .label").textContent ?? "";

async function tap(...keys: string[]): Promise<void> {
  for (const key of keys) {
    press(key);
    await drawn();
  }
}

async function say(text: string | RegExp): Promise<void> {
  await vi.waitFor(() => expect(message()).toMatch(text), SLOW);
}

async function originalMeasured(): Promise<void> {
  await vi.waitFor(() => expect($(".scorecard").textContent).toContain("press m to render"), SLOW);
}

beforeEach(async () => {
  localStorage.clear();
  serveLibrary({ [SONG]: song, [REF]: reference });
  page = await mountDesk([SONG, REF]);
});
afterEach(async () => {
  await page.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shows the knobs a frame before it draws the spectrum, which is slow to set up", async () => {
  await page.close();
  page = await mountDesk([]);
  const { width: undrawn } = document.createElement("canvas");
  await new Promise((r) => requestAnimationFrame(r));
  expect($(".panel.module.active .knob .value").textContent).toBe("100 Hz");
  expect($<HTMLCanvasElement>(".spectrum canvas").width).toBe(undrawn);
  const legend = $(".spectrum .legend").textContent;
  expect(legend).toContain("bars: master");
  await vi.waitFor(() => expect($<HTMLCanvasElement>(".spectrum canvas").width).not.toBe(undrawn));
  expect($(".spectrum .legend").textContent).toBe(legend);
});

describe("opening a song", () => {
  it("opens the first song, then the last one used", async () => {
    await page.desk.start(null, null);
    expect($(".crumb-value").textContent).toContain("Night Bus");
    await page.desk.start(REF, null);
    await page.desk.start(null, null);
    expect(page.engine.state.duration).toBeCloseTo(5, 2);
    expect(message()).toBe(REF);
  });

  it("brings back each song's own knobs, unless the URL sets them", async () => {
    saveSettings(SONG, { ...defaultSettings(), limDrive: 3 });
    await page.desk.start(SONG, null);
    expect(knobs().limDrive).toBe(3);
    await page.desk.start(REF, null);
    expect(knobs().limDrive).toBe(0);
    await page.desk.start(SONG, { ...defaultSettings(), limDrive: 7 });
    expect(knobs().limDrive).toBe(7);
  });

  it("says how to open a file when there is no library", async () => {
    await page.close();
    page = await mountDesk([]);
    await page.desk.start(null, null);
    await say("drop an audio file anywhere");
    expect(buttonNamed(/^Measure/).disabled).toBe(true);
  });

  it.each([
    ["the file picker", (f: File): void => giveFile($<HTMLInputElement>('input[accept="audio/*,video/*"]'), f)],
    ["a drop", dropFile],
  ])("opens a file from %s", async (_label, give) => {
    give(new File([song], "mine.wav", { type: "audio/wav" }));
    await say(/^mine\.wav$/);
    expect(page.engine.state.duration).toBeCloseTo(5, 2);
    await originalMeasured();
  });

  it("reports a file that isn't audio", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    dropFile(new File(["not audio"], "broken.wav", { type: "audio/wav" }));
    await say(/decode/i);
    expect($(".message").className).toContain("error");
  });

  it("reports a song that is gone from the library", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serveLibrary({});
    await choose("t", "night bus");
    await say(`could not load "${SONG}" (404)`);
  });
});

describe("keys", () => {
  beforeEach(() => page.desk.start(SONG, null));

  it("walks modules and knobs", async () => {
    expect(selectedKnob()).toBe("Low shelf freq");
    await tap("ArrowDown");
    expect(selectedKnob()).toBe("Low shelf gain");
    await tap("ArrowUp", "6");
    expect(selectedKnob()).toBe("Drive");
    await tap("Tab");
    expect(selectedKnob()).toBe("Lead-in");
    press("Tab", { shiftKey: true });
    await drawn();
    expect(selectedKnob()).toBe("Drive");
  });

  it("turns, resets, undoes and redoes a knob, saving it each time", async () => {
    await tap("6", "ArrowRight");
    const turned = knobs().limDrive;
    expect(turned).toBeGreaterThan(0);
    expect(row("Drive").className).toContain("changed");
    expect(loadSettings(SONG)?.limDrive).toBe(turned);
    press("ArrowRight", { shiftKey: true });
    expect(knobs().limDrive - turned).toBeGreaterThan(0);
    expect(knobs().limDrive - turned).toBeLessThan(turned);
    await tap("0");
    expect(knobs().limDrive).toBe(0);
    await tap("u");
    expect(knobs().limDrive).toBeGreaterThan(turned);
    expect(message()).toContain("undo: Drive");
    await tap("U");
    expect(knobs().limDrive).toBe(0);
    await tap("U");
    expect(message()).toBe("nothing to redo");
  });

  it("bypasses the open module", async () => {
    await tap("6", "b");
    expect(page.engine.state.bypass.limiter).toBe(true);
    expect($(".rail-item.active").className).toContain("off");
    expect($(".panel.module.active").className).toContain("bypassed");
    await tap("b");
    expect(page.engine.state.bypass.limiter).toBe(false);
  });

  it("plays, jumps and pauses", async () => {
    await tap(" ");
    await vi.waitFor(() => expect(page.engine.state.playing).toBe(true));
    await tap(" ");
    expect(page.engine.state.playing).toBe(false);
    await tap(".");
    await vi.waitFor(() => expect($(".time").textContent).toBe("0:05 / 0:05"));
    await tap("Home");
    await vi.waitFor(() => expect($(".time").textContent).toBe("0:00 / 0:05"));
  });

  it("shows what you are listening to", async () => {
    await tap("a", "o");
    expect($(".listen").textContent).toMatch(/^ORIGINAL .*MONO$/);
    await tap("o", "a");
    expect($(".listen").textContent).toBe("MASTER");
  });

  it("solos only an EQ band, and lets go when another knob is picked", async () => {
    await tap("6", "s");
    expect(message()).toContain("select an EQ band");
    expect(page.engine.state.solo).toBeNull();
    await tap("1", "ArrowDown", "ArrowDown", "s");
    expect(page.engine.state.solo).toBe(knobs().eqMudFreq);
    expect($(".listen").textContent).toContain("SOLO 300 Hz");
    await tap("6");
    expect(page.engine.state.solo).toBeNull();
  });

  it("steps through the streaming platforms and back off", async () => {
    await originalMeasured();
    await tap("p");
    expect($(".listen").textContent).toContain("ON SPOTIFY");
    expect(page.engine.state.stream).not.toBeNull();
    for (let i = 0; i < 10 && page.engine.state.stream; i++) await tap("p");
    expect(page.engine.state.stream).toBeNull();
    expect(message()).toContain("streaming preview off");
  });

  it("hides and shows the explanations", async () => {
    expect($(".explain").textContent).toContain("Low shelf freq");
    await tap("i");
    expect($(".explain").textContent).toBe("press i for explanations");
  });

  it("opens and closes the shortcut list, and ignores desk keys meanwhile", async () => {
    await tap("?");
    const dialog = $<HTMLDialogElement>(".keys-dialog");
    expect(dialog.open).toBe(true);
    await tap("b");
    expect(page.engine.state.bypass.eq).toBe(false);
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true }));
    expect(dialog.open).toBe(false);
  });

  it.each([
    ["a modifier", (): void => press("b", { altKey: true })],
    ["a text field", (): void => void $("input").dispatchEvent(new KeyboardEvent("keydown", { key: "b", bubbles: true }))],
  ])("leaves keys alone with %s", (_label, type) => {
    type();
    expect(page.engine.state.bypass.eq).toBe(false);
  });
});

describe("mouse", () => {
  beforeEach(() => page.desk.start(SONG, null));

  const at = (el: HTMLElement, x: number, y = 0.5): { clientX: number; clientY: number; bubbles: boolean; pointerId: number } => {
    const r = el.getBoundingClientRect();
    return { clientX: r.left + r.width * x, clientY: r.top + r.height * y, bubbles: true, pointerId: 1 };
  };

  it("drags a knob's bar and resets it with a double-click", async () => {
    $(".rail-list li:nth-child(6) button").click();
    await drawn();
    const bar = row("Drive").querySelector<HTMLElement>(".bar")!;
    // A made-up pointer can't be captured; the browser only lets real ones.
    let captured = false;
    bar.setPointerCapture = (): void => void (captured = true);
    bar.hasPointerCapture = (): boolean => captured;
    bar.dispatchEvent(new PointerEvent("pointermove", at(bar, 0.1)));
    expect(knobs().limDrive).toBe(0);
    bar.dispatchEvent(new PointerEvent("pointerdown", at(bar, 0.75)));
    expect(knobs().limDrive).toBeCloseTo(6, 0);
    bar.dispatchEvent(new PointerEvent("pointermove", at(bar, 1)));
    expect(knobs().limDrive).toBeCloseTo(12, 0);
    row("Drive").dispatchEvent(new MouseEvent("dblclick"));
    expect(knobs().limDrive).toBe(0);
  });

  it("drags an EQ dot as one undo step, with Q on the wheel and 0 dB on a double-click", async () => {
    const canvas = $<HTMLCanvasElement>(".spectrum canvas");
    canvas.scrollIntoView();
    canvas.setPointerCapture = (): void => {};
    const bandX = Math.log2(knobs().eqMudFreq / 20) / Math.log2(1000);
    canvas.dispatchEvent(new PointerEvent("pointermove", at(canvas, bandX)));
    expect(canvas.style.cursor).toBe("grab");
    canvas.dispatchEvent(new PointerEvent("pointerdown", at(canvas, bandX)));
    canvas.dispatchEvent(new PointerEvent("pointermove", at(canvas, bandX, 0.4)));
    canvas.dispatchEvent(new PointerEvent("pointermove", at(canvas, bandX, 0.3)));
    canvas.dispatchEvent(new PointerEvent("pointerup", at(canvas, bandX, 0.3)));
    await drawn();
    expect(knobs().eqMudGain).toBeCloseTo(6, 0);
    expect(selectedKnob()).toBe("Mud gain");

    const q = knobs().eqMudQ;
    canvas.dispatchEvent(new WheelEvent("wheel", { ...at(canvas, bandX, 0.3), deltaY: -1, cancelable: true }));
    expect(knobs().eqMudQ).toBeGreaterThan(q);
    await tap("u", "u");
    expect(knobs()).toEqual(defaultSettings());

    await tap("U");
    expect(knobs().eqMudGain).toBeCloseTo(6, 0);
    canvas.dispatchEvent(new MouseEvent("dblclick", at(canvas, bandX, 0.3)));
    expect(knobs().eqMudGain).toBe(0);
  });

  it("seeks from the progress bar and from the loudness plot", async () => {
    await originalMeasured();
    const progress = $(".transport .progress");
    progress.dispatchEvent(new MouseEvent("click", at(progress, 0.5)));
    await vi.waitFor(() => expect(page.engine.state.position).toBeCloseTo(2.5, 1));
    const plot = $(".scorecard .plot");
    plot.dispatchEvent(new MouseEvent("click", at(plot, 0.2)));
    await vi.waitFor(() => expect(page.engine.state.position).toBeCloseTo(1, 1));
  });
});

describe("palette", () => {
  beforeEach(() => page.desk.start(SONG, null));

  it.each([
    ["/", {}],
    ["k", { ctrlKey: true }],
  ])("opens on %s", (key, init) => {
    press(key, init);
    expect($<HTMLDialogElement>(".palette").open).toBe(true);
  });

  it("moves through the matches, wraps around, and runs the one you click", async () => {
    press("P");
    const input = $<HTMLInputElement>(".palette input");
    const active = (): string => $('.palette [aria-selected="true"]').id;
    const move = (key: string): void => void input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    const options = [...document.querySelectorAll<HTMLElement>(".palette [role=option]")];
    move("ArrowDown");
    expect(active()).toBe(options[1].id);
    move("ArrowUp");
    move("ArrowUp");
    expect(active()).toBe(options.at(-1)?.id);
    options[0].dispatchEvent(new PointerEvent("pointermove"));
    expect(active()).toBe(options[0].id);
    expect(page.engine.state.position).toBe(0);
    const before = knobs();
    options.at(-1)?.click();
    expect($<HTMLDialogElement>(".palette").open).toBe(false);
    expect(knobs()).not.toEqual(before);
  });

  it("says when nothing matches, and does nothing on Enter", () => {
    press("/");
    const input = $<HTMLInputElement>(".palette input");
    input.value = "zzzzqqq";
    input.dispatchEvent(new Event("input"));
    expect($(".palette-empty").hidden).toBe(false);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect($<HTMLDialogElement>(".palette").open).toBe(true);
  });

  it("picks a genre, and goes back to the one in the file name", async () => {
    const genre = (): string => document.querySelectorAll(".crumb-value")[2].textContent ?? "";
    const auto = genre();
    expect(auto).toContain("auto");
    await choose("G", "cinematic");
    expect(genre()).toMatch(/cinematic/i);
    expect(genre()).not.toContain("auto");
    await choose("G", "auto");
    expect(genre()).toBe(auto);
  });

  it("starts from a preset that u undoes", async () => {
    await choose("P", "limiter only");
    expect(knobs()).toEqual({ ...defaultSettings(), limDrive: 2 });
    expect(message()).toMatch(/^Limiter only: /);
    await tap("u");
    expect(knobs()).toEqual(defaultSettings());
  });
});

describe("reference", () => {
  it("loads, plays at the master's loudness, shows in the score, and clears", async () => {
    await page.desk.start(SONG, null, REF);
    await originalMeasured();
    await vi.waitFor(() => expect($(".hints").textContent).toContain(`comparing tone with ${REF}`), SLOW);
    expect($(".scorecard th.ref").textContent).toBe("ref");
    expect(page.engine.state.referenceDb).toBeCloseTo(-5, 0);
    await tap("r");
    expect($(".listen").textContent).toMatch(/^REFERENCE -5\.\d dB/);
    await choose("R", "no reference");
    expect(page.engine.state).toMatchObject({ hasReference: false, listen: "master" });
    expect($(".hints").textContent).toContain("press R to pick a reference");
  });

  it("is remembered for next time", async () => {
    await page.desk.start(SONG, null, REF);
    await page.close();
    page = await mountDesk([SONG, REF]);
    await page.desk.start(SONG, null);
    expect(page.engine.state.hasReference).toBe(true);
  });

  it("comes from a file too", async () => {
    await page.desk.start(SONG, null);
    giveFile(document.querySelectorAll<HTMLInputElement>('input[accept="audio/*,video/*"]')[1], new File([reference], "ref.wav"));
    await say("reference: ref.wav");
    expect(page.engine.state.hasReference).toBe(true);
  });
});

describe("snapshot", () => {
  beforeEach(() => page.desk.start(SONG, null));

  it("says there is none yet", async () => {
    await tap("x");
    expect(message()).toContain("no snapshot yet");
    await tap("X");
    expect(message()).toContain("no snapshot yet");
  });

  it("compares and swaps with the knobs", async () => {
    await tap("c", "6", "ArrowRight", "x");
    expect($(".listen").textContent).toMatch(/^SNAPSHOT/);
    expect(message()).toContain("Drive");
    const turned = knobs().limDrive;
    await tap("X");
    expect(knobs().limDrive).toBe(0);
    expect(page.engine.state.snapshotKnobs?.settings.limDrive).toBe(turned);
    await tap("u");
    expect(knobs().limDrive).toBe(turned);
  });
});

describe("measuring and mastering", () => {
  beforeEach(async () => {
    await page.desk.start(SONG, null);
    await originalMeasured();
  });

  it("scores the rendered song, and marks the score stale once a knob moves", async () => {
    await tap("m");
    await vi.waitFor(() => expect($(".scorecard .total").textContent).toMatch(/^\d+\/100$/), SLOW);
    expect(document.querySelector(".scorecard .stale")).toBeNull();
    await tap("6", "ArrowRight");
    expect($(".scorecard .stale").textContent).toContain("press m");
    await tap("u");
    expect(document.querySelector(".scorecard .stale")).toBeNull();
  });

  it("finds the Drive for the loudness target", async () => {
    await tap("l");
    await say(/^Drive \+/);
    const lufs = Number(/→ (-[\d.]+) LUFS/.exec(message())?.[1]);
    expect(Math.abs(lufs - TARGETS.integrated)).toBeLessThanOrEqual(TARGETS.integratedTolerance);
    expect($(".scorecard .parts").textContent).toContain("✓ loudness");
  });

  it("won't chase loudness with the limiter off", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await tap("6", "b", "l");
    expect(message()).toContain("the limiter is bypassed");
  });

  it("auto-masters with a reason per knob, and u takes it all back", async () => {
    await tap("A");
    await say(/^auto-master: -\d+\.\d LUFS/);
    expect(knobs()).not.toEqual(defaultSettings());
    expect(document.querySelectorAll(".hints details.auto li").length).toBeGreaterThan(1);
    expect(loadSettings(SONG)).toEqual(knobs());
    await tap("u");
    expect(knobs()).toEqual(defaultSettings());
  });

  it("applies the top hint", async () => {
    const before = knobs();
    expect(buttonNamed(/^apply/).textContent).toMatch(/^apply [+-]/);
    await tap("h");
    const changed = PARAMS.filter((p) => knobs()[p.key] !== before[p.key]);
    expect(changed.map((p) => p.label)).toEqual([selectedKnob()]);
  });
});

describe("blind shootout", () => {
  beforeEach(async () => {
    await page.desk.start(SONG, null);
    await originalMeasured();
    await tap("v");
    await say("blind shootout: 1 / 2 / 3");
  });

  it("switches versions without showing the knobs, and learns from the pick", async () => {
    expect($(".desk").className).toContain("blind");
    const first = knobs();
    await tap("2");
    expect(knobs()).not.toEqual(first);
    await tap("6", "b");
    expect(page.engine.state.bypass.limiter).toBe(false);
    const heard = knobs();
    await tap("Enter");
    expect(message()).toMatch(/^you picked 2 = (gentle|balanced|punchy)/);
    expect(Object.values(loadTaste()).reduce((a, b) => a + b)).toBe(1);
    expect(document.querySelectorAll(".shootout .reveal li").length).toBe(3);
    await tap("Enter");
    expect($(".shootout").hidden).toBe(true);
    expect(knobs()).toEqual(heard);
  });

  it.each([
    ["Esc", (): void => press("Escape")],
    ["leaving the Desk", (): void => press("d")],
  ])("gives your knobs back on %s", async (_label, leave) => {
    leave();
    await drawn();
    expect(knobs()).toEqual(defaultSettings());
    expect(Object.values(loadTaste())).toEqual([0, 0, 0]);
  });
});

describe("files", () => {
  beforeEach(async () => {
    await page.desk.start(SONG, null);
    await originalMeasured();
  });

  it.each([
    ["e", 24, 3],
    ["E", 16, 2],
  ])("%s exports the whole song as a %d-bit WAV at its own rate", async (key, bits, bytesPerSample) => {
    const downloads = catchDownloads();
    await tap(key);
    await say(/^exported/);
    expect(downloads.map((d) => d.name)).toEqual([expect.stringContaining(`(master ${bits}-bit).wav`)]);
    const bytes = await downloads[0].blob.arrayBuffer();
    expect(fileSampleRate(bytes)).toBe(44100);
    expect((bytes.byteLength - 44) / 2 / bytesPerSample).toBe(5 * 44100);
  });

  it("saves a session and loads it back", async () => {
    const downloads = catchDownloads();
    await tap("6", "ArrowRight", "b");
    const saved = knobs();
    await choose("/", "save session");
    expect(message()).toBe(`saved "${downloads[0].name}"`);
    await tap("0", "b");
    giveFile($<HTMLInputElement>('input[accept=".json,application/json"]'), new File([downloads[0].blob], downloads[0].name));
    await say(/^loaded session: u undoes it/);
    expect(knobs()).toEqual(saved);
    expect(page.engine.state.bypass.limiter).toBe(true);
  });

  it.each([
    ["is not JSON", "{nope"],
    ["is not a Master Kit session file", "[1]"],
    ["is too big to be a session file", " ".repeat(70_000)],
  ])("refuses a file that %s", async (why, text) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    giveFile($<HTMLInputElement>('input[accept=".json,application/json"]'), new File([text], "x.json"));
    await say(`"x.json" ${why}`);
    expect(knobs()).toEqual(defaultSettings());
  });
});

describe("modes", () => {
  beforeEach(() => page.desk.start(SONG, null));

  it.each(["Drills", "Album"])("%s hides the Desk and stops the song", async (name) => {
    await page.engine.play();
    buttonNamed(name).click();
    await drawn();
    expect($(".desk").hidden).toBe(true);
    expect(page.engine.state.playing).toBe(false);
    expect(buttonNamed(name).className).toBe("on");
    buttonNamed("Desk").click();
    await drawn();
    expect($(".desk").hidden).toBe(false);
  });

  it.each([
    ["Drills", ".panel.drill"],
    ["Album", ".panel.album"],
  ])("loads %s on first use, and reuses it", async (name, view) => {
    expect(document.querySelector(view)).toBeNull();
    buttonNamed(name).click();
    await vi.waitFor(() => expect($(view).hidden).toBe(false), SLOW);
    const first = $(view);
    buttonNamed("Desk").click();
    await vi.waitFor(() => expect(first.hidden).toBe(true));
    buttonNamed(name).click();
    await vi.waitFor(() => expect(first.hidden).toBe(false));
    expect(document.querySelectorAll(view)).toHaveLength(1);
  });

  it.each([
    ["Drills", "drills"],
    ["Album", "album"],
  ] as const)("goes back to the Desk when %s can't be fetched", async (name, view) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(views, view).mockRejectedValue(new TypeError("Failed to fetch dynamically imported module"));
    buttonNamed(name).click();
    await say(`${name} didn't load: check your connection, then reload the page`);
    await drawn();
    expect($(".desk").hidden).toBe(false);
    expect(buttonNamed("Desk").className).toBe("on");
  });

  it("stays on the Desk when you leave before Drills has loaded", async () => {
    buttonNamed("Drills").click();
    buttonNamed("Desk").click();
    await vi.waitFor(() => expect($(".panel.drill").hidden).toBe(true), SLOW);
    expect($(".desk").hidden).toBe(false);
  });
});
