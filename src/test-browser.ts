/** Helpers for the `*.browser.test.ts` suites: synthetic songs served as a library, the live Desk, keys and downloads. */
import { vi } from "vitest";
import { dbToAmp, faded, noise, sine, stereo } from "./analysis/test-signals.ts";
import { Engine } from "./audio/engine.ts";
import { Desk } from "./desk/desk.ts";
import { encodeWav } from "./export/wav.ts";

export const RATE = 44100;

/** A quiet song with a bass, a tone and a noise hit every half second, so every meter and module has something to do. */
export function songChannels(seconds = 6, peakDb = -12, rate = RATE): Float32Array[] {
  const bass = sine(80, seconds, peakDb - 6, rate);
  const tone = sine(900, seconds, peakDb - 12, rate);
  const hits = noise(seconds, peakDb - 6, 7, rate);
  const mix = bass.map((b, i) => b + tone[i] + hits[i] * Math.exp(-((i / rate) % 0.5) * 18));
  const [left, right] = stereo(faded(mix, 0.02, rate));
  const side = sine(3000, seconds, peakDb - 24, rate);
  return [left.map((x, i) => x + side[i]), right.map((x, i) => x - side[i])];
}

export function wav(channels: Float32Array[], rate = RATE): ArrayBuffer {
  return encodeWav(channels, rate, 24);
}

export function audioBuffer(channels: Float32Array[], rate = RATE): AudioBuffer {
  const b = new AudioBuffer({ length: channels[0].length, numberOfChannels: channels.length, sampleRate: rate });
  channels.forEach((c, i) => b.copyToChannel(new Float32Array(c), i));
  return b;
}

/** Answers the dev server's library routes from memory; everything else goes to the real `fetch`. */
export function serveLibrary(files: Record<string, ArrayBuffer>): void {
  const real = globalThis.fetch.bind(globalThis);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
    if (path === "/api/tracks") return Response.json({ tracks: Object.keys(files) });
    if (!path.startsWith("/tracks/")) return real(input, init);
    const file = files[decodeURIComponent(path.slice("/tracks/".length))];
    return file ? new Response(file.slice(0)) : new Response("", { status: 404 });
  });
}

export function rms(x: Float32Array): number {
  return Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);
}

export function rmsDb(x: Float32Array): number {
  return 20 * Math.log10(rms(x));
}

export function scaled(channels: Float32Array[], db: number): Float32Array[] {
  return channels.map((c) => c.map((x) => x * dbToAmp(db)));
}

export interface Download {
  name: string;
  blob: Blob;
}

/** Catches what the page would download, at the link it clicks. */
export function catchDownloads(): Download[] {
  const caught: Download[] = [];
  const blobs = new Map<string, Blob>();
  const create = URL.createObjectURL.bind(URL);
  vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
    const url = create(obj);
    if (obj instanceof Blob) blobs.set(url, obj);
    return url;
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    const blob = blobs.get(this.href);
    if (blob) caught.push({ name: this.download, blob });
  });
  return caught;
}

export function press(key: string, init: KeyboardEventInit = {}): void {
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
}

export function $<T extends HTMLElement = HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`nothing matches ${selector}`);
  return el;
}

export function buttonNamed(text: string | RegExp, within = "#app"): HTMLButtonElement {
  const match = [...$(within).querySelectorAll("button")].find((b) => (typeof text === "string" ? (b.textContent ?? "").trim() === text : text.test(b.textContent ?? "")));
  if (!match) throw new Error(`no button "${text}"`);
  return match;
}

/** The Desk draws on the next animation frame; two frames guarantee one whole draw. */
export async function drawn(): Promise<void> {
  for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
}

/** Opens the palette with `key`, types `query` and runs the first match. */
export async function choose(key: string, query: string): Promise<void> {
  press(key);
  const input = $<HTMLInputElement>(".palette input");
  input.value = query;
  input.dispatchEvent(new Event("input"));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await drawn();
}

export function giveFile(input: HTMLInputElement, file: File): void {
  const data = new DataTransfer();
  data.items.add(file);
  input.files = data.files;
  input.dispatchEvent(new Event("change"));
}

export function dropFile(file: File): void {
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(file);
  document.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
}

export function message(): string {
  return $("#app .message").textContent ?? "";
}

export interface Mounted {
  desk: Desk;
  engine: Engine;
  close(): Promise<void>;
}

/** A live Desk in the page. `close` also takes back the listeners it put on `document`, so tests can't hear each other. */
export async function mountDesk(tracks: string[]): Promise<Mounted> {
  const root = document.createElement("div");
  root.id = "app";
  document.body.append(root);
  const added: [string, EventListenerOrEventListenerObject][] = [];
  const listen = document.addEventListener.bind(document);
  const spy = vi.spyOn(document, "addEventListener").mockImplementation((type: string, fn: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    added.push([type, fn]);
    listen(type, fn, options);
  });
  const engine = await Engine.create();
  const desk = new Desk(root, engine, tracks);
  spy.mockRestore();
  return {
    desk,
    engine,
    async close(): Promise<void> {
      for (const [type, fn] of added) document.removeEventListener(type, fn);
      engine.pause();
      engine.onChange = (): void => {};
      root.remove();
      await engine.ctx.close();
    },
  };
}
