import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from "mediabunny";
import { beforeAll, describe, expect, it } from "vitest";
import { rmsDb, scaled, wav } from "../test-browser.ts";
import { unrepeating, webm } from "../test-video.ts";
import { muxVideo } from "./mux.ts";

const RATE = 48000;
const sound = unrepeating(4, RATE);
let video: ArrayBuffer;

async function picture(source: Blob): Promise<Uint8Array[]> {
  const track = await new Input({ source: new BlobSource(source), formats: ALL_FORMATS }).getPrimaryVideoTrack();
  const packets: Uint8Array[] = [];
  for await (const p of new EncodedPacketSink(track!).packets()) packets.push(p.data);
  return packets;
}

beforeAll(async () => {
  video = await webm(sound, RATE);
});

describe("muxVideo", () => {
  it.each([
    ["clip.webm", ["opus"], "video/webm"],
    // FLAC where the browser can encode it, else PCM.
    ["clip.mkv", ["flac", "pcm-s24"], "video/x-matroska"],
  ])("puts the master under the untouched picture of %s, in sync", async (name, codecs, type) => {
    const out = await muxVideo(video, name, scaled(sound, 5), RATE);
    expect(codecs).toContain(out.codec);
    expect(out.blob.type).toContain(type);
    expect(Math.abs(out.lagSamples)).toBeLessThanOrEqual(0.00025 * RATE);
    expect(await picture(out.blob)).toEqual(await picture(new Blob([video])));

    const decoded = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(await out.blob.arrayBuffer());
    expect(rmsDb(decoded.getChannelData(0)) - rmsDb(sound[0])).toBeCloseTo(5, 0);
  });

  it("refuses a video with two soundtracks rather than dropping one", async () => {
    await expect(muxVideo(await webm(sound, RATE, 2), "clip.webm", sound, RATE)).rejects.toThrow("the video has 2 audio tracks");
  });

  it("refuses a file without a picture", async () => {
    await expect(muxVideo(wav(sound, RATE), "clip.mkv", sound, RATE)).rejects.toThrow("no picture track found");
  });
});
