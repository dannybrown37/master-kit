import { parseTrackList } from "../master/library.ts";

/** Songs from MUSIC_DIR, served by the Vite dev server under /tracks/. */

export function trackUrl(name: string): string {
  return `${import.meta.env.BASE_URL}tracks/${encodeURIComponent(name)}`;
}

export async function fetchTrack(name: string): Promise<ArrayBuffer> {
  const res = await fetch(trackUrl(name));
  if (!res.ok) throw new Error(`could not load track "${name}" (${res.status})`);
  return res.arrayBuffer();
}

export async function listTracks(): Promise<string[]> {
  // Only the dev server has this route; asking a static host logs a 404 in every visitor's console.
  if (!import.meta.env.DEV) return [];
  const res = await fetch(`${import.meta.env.BASE_URL}api/tracks`).catch(() => null);
  return res?.ok ? parseTrackList(res.headers.get("Content-Type"), await res.text()) : [];
}
