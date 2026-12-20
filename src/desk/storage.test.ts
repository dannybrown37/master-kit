import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultSettings } from "../master/settings.ts";
import { lastReference, lastTrack, loadSettings, loadTaste, readJson, saveLastReference, saveLastTrack, saveSettings, saveTaste, writeJson } from "./storage.ts";

const PREFIX = "master-kit:v1:";

function stubStorage(initial: Record<string, string> = {}, fail?: Error): Map<string, string> {
  const data = new Map(Object.entries(initial).map(([k, v]) => [PREFIX + k, v]));
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => {
      if (fail) throw fail;
      return data.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (fail) throw fail;
      data.set(k, v);
    },
  });
  return data;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readJson / writeJson", () => {
  it("round-trips under the versioned prefix", () => {
    const data = stubStorage();
    writeJson("k", { a: 1 });
    expect(data.get(`${PREFIX}k`)).toBe('{"a":1}');
    expect(readJson("k")).toEqual({ a: 1 });
  });

  it.each([
    ["a missing key", {}],
    ["corrupt JSON", { k: "{nope" }],
  ])("reads null for %s", (_label, initial) => {
    stubStorage(initial);
    expect(readJson("k")).toBeNull();
  });

  it("treats blocked storage as empty and unwritable", () => {
    stubStorage({}, new DOMException("blocked", "SecurityError"));
    expect(readJson("k")).toBeNull();
    expect(() => writeJson("k", 1)).not.toThrow();
  });

  it("rethrows anything that isn't a storage error", () => {
    stubStorage({}, new RangeError("bug"));
    expect(() => readJson("k")).toThrow("bug");
    expect(() => writeJson("k", 1)).toThrow("bug");
  });
});

describe("per-track settings", () => {
  it("round-trips", () => {
    stubStorage();
    const s = { ...defaultSettings(), limDrive: 4 };
    saveSettings("song.mp3", s);
    expect(loadSettings("song.mp3")).toEqual(s);
  });

  it("is null for a track never saved", () => {
    stubStorage();
    expect(loadSettings("song.mp3")).toBeNull();
  });

  it("validates what it reads back", () => {
    stubStorage({ "settings:song.mp3": JSON.stringify({ limDrive: 999, junk: true }) });
    const s = loadSettings("song.mp3");
    expect(s?.limDrive).toBe(12);
    expect(s).not.toHaveProperty("junk");
  });
});

describe("taste", () => {
  it("round-trips counts", () => {
    stubStorage();
    saveTaste({ gentle: 2, balanced: 0, punchy: 5 });
    expect(loadTaste()).toEqual({ gentle: 2, balanced: 0, punchy: 5 });
  });

  it.each([
    ["nothing stored", null],
    ["invalid counts", { gentle: -1, balanced: 1.5, punchy: "3" }],
  ])("reads zeros for %s", (_label, stored) => {
    stubStorage();
    if (stored) writeJson("taste", stored);
    expect(loadTaste()).toEqual({ gentle: 0, balanced: 0, punchy: 0 });
  });
});

describe("last track and reference", () => {
  it("round-trip", () => {
    stubStorage();
    saveLastTrack("a.mp3");
    saveLastReference("ref.mp3");
    expect([lastTrack(), lastReference()]).toEqual(["a.mp3", "ref.mp3"]);
  });

  it.each([
    ["nothing stored", {}, null, null],
    ["non-strings", { track: "1", reference: "[]" }, null, null],
    ["an empty reference", { track: '""', reference: '""' }, "", null],
  ])("handle %s", (_label, initial, track, reference) => {
    stubStorage(initial);
    expect([lastTrack(), lastReference()]).toEqual([track, reference]);
  });
});
