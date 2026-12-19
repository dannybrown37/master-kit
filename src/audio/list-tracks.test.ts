import { afterEach, describe, expect, it, vi } from "vitest";
import { listTracks } from "./tracks.ts";

describe("listTracks", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const stubFetch = (reply: () => Promise<Response>): ReturnType<typeof vi.fn> => {
    const fetchMock = vi.fn(reply);
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  it.each<[string, () => Promise<Response>, string[]]>([
    ["dev server list", () => Promise.resolve(Response.json({ tracks: ["a.mp3"] })), ["a.mp3"]],
    ["error status", () => Promise.resolve(Response.json({ tracks: ["a.mp3"] }, { status: 500 })), []],
    ["server gone", () => Promise.reject(new TypeError("Failed to fetch")), []],
  ])("%s", async (_name, reply, want) => {
    stubFetch(reply);
    expect(await listTracks()).toEqual(want);
  });

  it("never asks for the list in a production build, where nothing serves it", async () => {
    vi.stubEnv("DEV", false);
    const fetchMock = stubFetch(() => Promise.resolve(new Response("Not found", { status: 404 })));
    expect(await listTracks()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
