import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchTrack, trackUrl } from "./tracks.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("trackUrl", () => {
  it.each([
    ["song.mp3", "/tracks/song.mp3"],
    ["Haus of You [2019, edm].mp3", "/tracks/Haus%20of%20You%20%5B2019%2C%20edm%5D.mp3"],
    ["../etc/passwd", "/tracks/..%2Fetc%2Fpasswd"],
  ])("%s → %s", (name, url) => {
    expect(trackUrl(name)).toBe(url);
  });
});

describe("fetchTrack", () => {
  it("returns the file's bytes", async () => {
    const bytes = new ArrayBuffer(4);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => bytes })));
    expect(await fetchTrack("song.mp3")).toBe(bytes);
  });

  it("names the track and status on failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404 })));
    await expect(fetchTrack("gone.mp3")).rejects.toThrow('could not load track "gone.mp3" (404)');
  });
});
