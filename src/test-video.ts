/** Real (tiny) videos made in the browser, for the Export video tests. */
import { AudioSample, AudioSampleSource, BufferTarget, CanvasSource, Output, QUALITY_LOW, QUALITY_VERY_HIGH, WebMOutputFormat } from "mediabunny";
import { lowpassed, noise, rng, stereo } from "./analysis/test-signals.ts";

const FPS = 10;

/** Swelling noise: unlike a song of steady tones, it lines up with itself at one offset only, so sync can be measured. */
export function unrepeating(seconds: number, sampleRate: number): Float32Array[] {
  const swell = rng(3);
  const levels = Array.from({ length: Math.ceil(seconds * 8) + 2 }, () => 0.2 + 0.8 * swell());
  const hiss = lowpassed(noise(seconds, -8, 11, sampleRate), 6000, sampleRate);
  return stereo(
    hiss.map((x, i) => {
      const at = (i / sampleRate) * 8;
      const k = Math.floor(at);
      return x * (levels[k] + (levels[k + 1] - levels[k]) * (at - k));
    }),
  );
}

export async function webm(sound: Float32Array[], sampleRate: number, soundtracks = 1): Promise<ArrayBuffer> {
  const seconds = sound[0].length / sampleRate;
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  const canvas = new OffscreenCanvas(64, 64);
  const picture = new CanvasSource(canvas, { codec: "vp8", quality: QUALITY_LOW });
  output.addVideoTrack(picture, { frameRate: FPS });
  const audio = Array.from({ length: soundtracks }, () => new AudioSampleSource({ codec: "opus", quality: QUALITY_VERY_HIGH }));
  for (const track of audio) output.addAudioTrack(track);
  await output.start();
  const g = canvas.getContext("2d")!;
  const drawPicture = async (): Promise<void> => {
    for (let i = 0; i < seconds * FPS; i++) {
      g.fillStyle = `hsl(${i * 30} 80% 50%)`;
      g.fillRect(0, 0, 64, 64);
      await picture.add(i / FPS, 1 / FPS);
    }
    picture.close();
  };
  const addSound = async (track: AudioSampleSource): Promise<void> => {
    const data = new Float32Array(sound[0].length * sound.length);
    sound.forEach((c, i) => data.set(c, i * c.length));
    const sample = new AudioSample({ data, format: "f32-planar", numberOfChannels: sound.length, sampleRate, timestamp: 0 });
    await track.add(sample);
    sample.close();
    track.close();
  };
  await Promise.all([drawPicture(), ...audio.map(addSound)]);
  await output.finalize();
  return output.target.buffer!;
}
