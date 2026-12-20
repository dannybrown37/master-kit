import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { truePeak } from "../analysis/peak.ts";
import { TARGETS } from "../analysis/targets.ts";
import { decodeNative } from "../audio/render.ts";
import { channelsOf } from "../desk/desk.ts";
import { loadSettings, saveSettings, writeJson } from "../desk/storage.ts";
import { defaultSettings } from "../master/settings.ts";
import { catchDownloads, scaled, serveLibrary, songChannels, wav } from "../test-browser.ts";
import { AlbumView } from "./view.ts";

const TRACKS = ["One [2024, edm].wav", "Two [2024, rock].wav", "Three.wav"];
const SLOW = { timeout: 50_000, interval: 50 };
const song = wav(songChannels(4));
const files = { [TRACKS[0]]: song, [TRACKS[1]]: wav(scaled(songChannels(4), -6)), [TRACKS[2]]: song };
const result = (integrated: number): object => ({ integrated, truePeak: -1, plr: 10, score: 90 });

let ctx: AudioContext;
let album: AlbumView;
const hooks = { pauseDesk: vi.fn<() => void>(), openInDesk: vi.fn<(track: string) => void>() };

const text = (): string => album.el.textContent ?? "";
const status = (): string => album.el.querySelector(".message")?.textContent ?? "";
const names = (): string[] => [...album.el.querySelectorAll("td.name")].map((td) => td.firstChild?.textContent ?? "");
const button = (label: string | RegExp, row = -1): HTMLButtonElement => {
  const scope = row < 0 ? album.el : album.el.querySelectorAll("tr")[row + 1];
  const match = [...scope.querySelectorAll("button")].find((b) => (typeof label === "string" ? b.textContent === label : label.test(b.textContent ?? "")));
  if (!match) throw new Error(`no button "${label}"`);
  return match;
};
const open = (): void => {
  album = new AlbumView(ctx, TRACKS, hooks);
};

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  serveLibrary(files);
  ctx = new AudioContext();
  open();
});
afterEach(async () => {
  album.leave();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await ctx.close();
});

describe("the list", () => {
  it("adds, orders and removes songs, and remembers them", () => {
    const add = album.el.querySelector("select")!;
    add.value = TRACKS[2];
    add.dispatchEvent(new Event("change"));
    expect(names()).toEqual([TRACKS[2]]);
    button("add all").click();
    expect(names()).toEqual([TRACKS[2], TRACKS[0], TRACKS[1]]);
    button("↓", 0).click();
    button("↑", 2).click();
    button("✕", 0).click();
    expect(names()).toEqual([TRACKS[1], TRACKS[2]]);
    open();
    expect(names()).toEqual([TRACKS[1], TRACKS[2]]);
  });

  it("keeps a genre picked by hand", () => {
    button("add all").click();
    const genre = (): HTMLSelectElement => album.el.querySelectorAll("tr")[1].querySelector("select")!;
    expect(genre().value).toBe("");
    genre().value = "lofi";
    genre().dispatchEvent(new Event("change"));
    open();
    expect(genre().value).toBe("lofi");
  });

  it("drops stored songs that are gone and results that make no sense", () => {
    writeJson("album", { order: ["gone.wav", TRACKS[0], TRACKS[0], 7], results: { [TRACKS[0]]: { integrated: "loud" } } });
    open();
    expect(names()).toEqual([TRACKS[0]]);
    expect(button(/^export/).textContent).toBe("export 0 in order…");
  });

  it("opens a song on the Desk", () => {
    button("add all").click();
    button("desk", 1).click();
    expect(hooks.openInDesk).toHaveBeenCalledWith(TRACKS[1]);
  });

  it.each([
    [[-14, -14.2, -13.9], /plays at an even level/, []],
    [[-14, -14.1, -10], /#3 stands out by more than 1 LU/, ["3"]],
  ])("checks the songs' loudness against each other: %j", (lufs, summary, outliers) => {
    writeJson("album", { order: TRACKS, results: Object.fromEntries(TRACKS.map((t, i) => [t, result(lufs[i])])) });
    open();
    expect(text()).toMatch(summary);
    expect([...album.el.querySelectorAll("tr.outlier td:first-child")].map((td) => td.textContent)).toEqual(outliers);
  });
});

describe("auto-master", () => {
  it("brings songs of different loudness to the target and saves each one's knobs", async () => {
    writeJson("album", { order: TRACKS.slice(0, 2) });
    open();
    button("auto-master 2 songs").click();
    await vi.waitFor(() => expect(button(/^export/).textContent).toBe("export 2 in order…"), SLOW);
    await vi.waitFor(() => expect(status()).toBe(""), SLOW);
    for (const row of [1, 2]) {
      const lufs = Number(album.el.querySelectorAll("tr")[row].querySelectorAll("td")[3].textContent);
      expect(Math.abs(lufs - TARGETS.integrated)).toBeLessThanOrEqual(TARGETS.integratedTolerance);
    }
    expect(loadSettings(TRACKS[0])).not.toEqual(loadSettings(TRACKS[1]));
  });

  it("marks a song that fails and goes on with the next", async () => {
    serveLibrary({ [TRACKS[2]]: song });
    writeJson("album", { order: [TRACKS[0], TRACKS[2]] });
    open();
    button("auto-master 2 songs").click();
    await vi.waitFor(() => expect(button(/^export/).textContent).toBe("export 1 in order…"), SLOW);
    expect(album.el.querySelector("tr.error")?.textContent).toContain(`could not load track "${TRACKS[0]}" (404)`);
  });

  it("stops on Esc", async () => {
    writeJson("album", { order: TRACKS });
    open();
    button("auto-master 3 songs").click();
    await vi.waitFor(() => expect(status()).toContain("1/3"), SLOW);
    expect(button("↑", 0).disabled).toBe(true);
    album.keyAction(new KeyboardEvent("keydown", { key: "Escape" }))?.();
    await vi.waitFor(() => expect(status()).toBe(""), SLOW);
    expect(text()).toContain("stopped");
    expect(button(/^export/).textContent).toBe("export 0 in order…");
  });
});

describe("with mastered songs", () => {
  beforeEach(() => {
    for (const t of TRACKS.slice(0, 2)) saveSettings(t, { ...defaultSettings(), limDrive: 9, edgeTailMs: 500 });
    writeJson("album", { order: TRACKS, results: { [TRACKS[0]]: result(-14), [TRACKS[1]]: result(-14) } });
    open();
  });

  it("downloads only the mastered songs, numbered, with their knobs and edges", async () => {
    vi.stubGlobal("showDirectoryPicker", undefined);
    const downloads = catchDownloads();
    button("export 2 in order…").click();
    await vi.waitFor(() => expect(status()).toBe("exported 2 songs"), SLOW);
    expect(downloads.map((d) => d.name)).toEqual([expect.stringMatching(/^0?1.*One/), expect.stringMatching(/^0?2.*Two/)]);
    const out = await decodeNative(await downloads[0].blob.arrayBuffer(), 1);
    expect(out.duration).toBeCloseTo(4.5, 1);
    expect(truePeak(channelsOf(out), out.sampleRate)).toBeLessThanOrEqual(-0.9);
  });

  it("writes 16-bit files into the folder you pick", async () => {
    const written = new Map<string, number>();
    const getFileHandle = async (name: string): Promise<object> => ({
      createWritable: async () => ({ write: async (d: ArrayBuffer) => written.set(name, d.byteLength), close: async () => {} }),
    });
    vi.stubGlobal("showDirectoryPicker", async () => ({ getFileHandle }));
    const bits = [...album.el.querySelectorAll("select")].find((s) => s.value === "24")!;
    bits.value = "16";
    bits.dispatchEvent(new Event("change"));
    button("export 2 in order…").click();
    await vi.waitFor(() => expect(status()).toBe("exported 2 songs to the folder you picked"), SLOW);
    expect([...written.values()]).toEqual([4.5, 4.5].map((s) => 44 + s * 44100 * 4));
  });

  it("says why the folder couldn't be used", async () => {
    vi.stubGlobal("showDirectoryPicker", async () => Promise.reject(new Error("no folder")));
    button("export 2 in order…").click();
    await vi.waitFor(() => expect(status()).toBe("no folder"));
    expect(button("export 2 in order…").disabled).toBe(false);
  });

  it("plays the join between two songs until space", async () => {
    button("▶ join 1→2").click();
    await vi.waitFor(() => expect(status()).toBe("playing the join 1 → 2 (space stops)"), SLOW);
    expect(hooks.pauseDesk).toHaveBeenCalled();
    album.keyAction(new KeyboardEvent("keydown", { key: " " }))?.();
    await vi.waitFor(() => expect(status()).toBe(""), SLOW);
  });

  it("won't play a join with a song that isn't mastered", async () => {
    button("▶ join 2→3").click();
    await vi.waitFor(() => expect(status()).toBe("master both songs first"));
    expect(hooks.pauseDesk).not.toHaveBeenCalled();
  });
});
