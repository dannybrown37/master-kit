import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fileSampleRate } from "../audio/sample-rate.ts";
import { REMUX_HEADER } from "../master/video.ts";
import type * as handoff from "../master/handoff.ts";
import type { HandoffMessage } from "../master/handoff.ts";
import { $, buttonNamed, catchDownloads, choose, drawn, dropFile, message, mountDesk, press } from "../test-browser.ts";
import type { Download, Mounted } from "../test-browser.ts";
import { unrepeating, webm } from "../test-video.ts";

// The test page isn't on the dev server's port, so say where the (stand-in) shader is.
vi.mock("../master/handoff.ts", async (original) => ({ ...(await original<typeof handoff>()), shaderOrigin: (): string => location.origin }));

const SLOW = { timeout: 40_000, interval: 50 };
let video: ArrayBuffer;
let twoTracks: ArrayBuffer;
let page: Mounted;
let downloads: Download[];

const say = (text: string | RegExp): Promise<void> => vi.waitFor(() => expect(message()).toMatch(text), SLOW);

async function openVideo(name: string, bytes = video): Promise<void> {
  dropFile(new File([bytes], name, { type: "video/webm" }));
  await vi.waitFor(() => expect($(".scorecard").textContent).toContain("press m to render"), SLOW);
}

beforeAll(async () => {
  const sound = unrepeating(3, 48000);
  [video, twoTracks] = [await webm(sound, 48000), await webm(sound, 48000, 2)];
});
beforeEach(async () => {
  localStorage.clear();
  page = await mountDesk([]);
  downloads = catchDownloads();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  await page.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps Lead-in and Tail at 0, so the sound can't slide off the picture", async () => {
  await openVideo("clip.webm");
  press("7");
  press("ArrowRight");
  await drawn();
  expect(message()).toContain("Lead-in stays at 0 for a video");
  expect(page.engine.state.settings.edgeLeadMs).toBe(0);
});

describe("export", () => {
  it("makes the video in the browser", async () => {
    await openVideo("clip.webm");
    press("e");
    await say(/^exported "clip \(master\)\.webm" · in sync/);
    expect(downloads.map((d) => [d.name, d.blob.type.split(";")[0]])).toEqual([["clip (master).webm", "video/webm"]]);
  });

  /** The browser's own mux refuses a second soundtrack, so the dev server is next. */
  describe("when the browser can't", () => {
    const server = (answer: () => Response): { uploads: Blob[] } => {
      const uploads: Blob[] = [];
      vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
        if (init?.body instanceof Blob) uploads.push(init.body);
        return init ? answer() : new Response("", { status: 405, headers: { [REMUX_HEADER]: "1" } });
      });
      return { uploads };
    };

    it("falls back to the dev server, sending the video then the WAV", async () => {
      const { uploads } = server(() => new Response("muxed", { headers: { [REMUX_HEADER]: "1" } }));
      await openVideo("clip.webm", twoTracks);
      press("e");
      await say(/^exported "clip \(master\)\.webm" · in sync \(dev server/);
      expect(await downloads[0].blob.text()).toBe("muxed");
      expect(new Uint8Array(await uploads[0].slice(0, twoTracks.byteLength).arrayBuffer())).toEqual(new Uint8Array(twoTracks));
      expect(fileSampleRate(await uploads[0].slice(twoTracks.byteLength).arrayBuffer())).toBe(48000);
    });

    it("passes on why the dev server refused, and exports nothing", async () => {
      server(() => new Response("sync is off", { status: 422, headers: { [REMUX_HEADER]: "1" } }));
      await openVideo("clip.webm", twoTracks);
      press("e");
      await say(/^video not exported: .*2 audio tracks.*the dev server also refused: sync is off/);
      expect(downloads).toEqual([]);
    });

    it("gives you the WAV and the command when there is no dev server", async () => {
      vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("offline")));
      await openVideo("clip.webm", twoTracks);
      press("e");
      await say(/exported "clip \(master 24-bit\)\.wav" instead.*just remux "clip\.webm"/);
      expect(downloads.map((d) => d.name)).toEqual(["clip (master 24-bit).wav"]);
    });
  });
});

describe("Open in Music Shader", () => {
  const openShader = (): void => buttonNamed("Open in Music Shader").click();

  /** A same-origin frame stands in for the shader's window: real messages, real origins. */
  async function standIn(script: string): Promise<HTMLIFrameElement> {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    vi.spyOn(window, "open").mockImplementation(() => {
      frame.srcdoc = `<script>${script}</script>`;
      return frame.contentWindow;
    });
    return frame;
  }

  it("sends the original video and the mastered WAV once the shader is ready", async () => {
    const frame = await standIn(`addEventListener("message", (e) => (window.got = e.data)); parent.postMessage({ type: "music-shader:ready", v: 1 }, "*");`);
    await openVideo("clip.webm");
    openShader();
    await say(/^sent "clip\.webm" and its master to Music Shader/);
    await vi.waitFor(() => expect(frame.contentWindow).toHaveProperty("got"));
    const got = (frame.contentWindow as unknown as { got: HandoffMessage }).got;
    expect(got).toMatchObject({ type: "music-shader:handoff", v: 1, name: "clip.webm" });
    expect(got.video.type).toBe("video/webm");
    expect(new Uint8Array(await got.video.arrayBuffer())).toEqual(new Uint8Array(video));

    await choose("/", "export wav 24");
    await say(/^exported "clip \(master 24-bit\)\.wav"/);
    expect(new Uint8Array(await got.audio.arrayBuffer())).toEqual(new Uint8Array(await downloads[0].blob.arrayBuffer()));
    frame.remove();
  });

  it("gives up when its window is closed", async () => {
    const frame = await standIn("");
    await openVideo("clip.webm");
    openShader();
    frame.remove();
    await say("not sent to Music Shader: the Music Shader window was closed");
  });

  it("explains a blocked pop-up", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    await openVideo("clip.webm");
    openShader();
    await say("allow pop-ups");
  });
});
