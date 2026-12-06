// Station artwork lookup. gpuix-svelte's `<img src>` takes a file path, a `data:` URL or an
// http(s) URL, but the reliable one inside a GPUI window is a `data:` URL: the bytes are
// fetched here in Bun and inlined, so no window-side network fetch has to succeed.
//
// Returned value is always either a `data:` URL or "".

const USER_AGENT = "highwire/0.1.0";
const API_BASES = [
  "https://de1.api.radio-browser.info",
  "https://all.api.radio-browser.info",
  "https://api.radio-browser.info",
];

const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const cache = new Map<string, string>();

async function get(url: string, headers: Record<string, string> = {}) {
  return fetch(url, {
    headers: { "User-Agent": USER_AGENT, ...headers },
    signal: AbortSignal.timeout(8000),
  });
}

/** Fetch a URL and inline it as a data URL when the response really is an image. */
export async function toDataUrl(url: string): Promise<string> {
  if (!/^https?:\/\//i.test(url)) return "";
  try {
    const res = await get(url);
    if (!res.ok) return "";
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim();
    if (!type.startsWith("image/")) return "";
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return "";
    return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
  } catch {
    return "";
  }
}

/** First entry of a playlist file (`.pls`, `.m3u`) that points at an http(s) stream. */
async function resolvePlaylist(url: string): Promise<string> {
  try {
    const res = await get(url);
    if (!res.ok) return "";
    const text = await res.text();
    const match = text.match(/^\s*(?:File\d+\s*=\s*)?(https?:\/\/[^\s\r\n]+)/im);
    return match?.[1]?.trim() ?? "";
  } catch {
    return "";
  }
}

/** Query Radio Browser's byurl endpoint, trying each mirror until one answers. */
async function radioBrowserByUrl(url: string): Promise<string> {
  for (const base of API_BASES) {
    try {
      const res = await get(
        `${base}/json/stations/byurl?url=${encodeURIComponent(url)}`,
      );
      if (!res.ok) continue;
      const list = (await res.json()) as { favicon?: string }[];
      const favicon = list?.find((s) => s?.favicon)?.favicon;
      if (favicon) return favicon;
    } catch {}
  }
  return "";
}

/**
 * Radio Browser's station names carry format noise — `SomaFM Live (128k MP3)`,
 * `Space Station Soma from SomaFM.com [SomaFM]` — that never matches a search.
 * Strip it down to the words a human would type.
 */
function cleanStationName(name: string): string {
  return name
    .replace(/^[\s\u0000-\u001f]+/, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\bfrom\b.*$/i, " ")
    .replace(/\b(\d+\s*k(?:bps)?|aac|mp3|ogg|opus|flac|hls|hd|live)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function radioBrowserByName(name: string): Promise<string> {
  const query = cleanStationName(name);
  if (!query) return "";
  for (const base of API_BASES) {
    try {
      const res = await get(
        `${base}/json/stations/search?name=${encodeURIComponent(query)}` +
          `&limit=10&order=votes&reverse=true&hidebroken=true`,
      );
      if (!res.ok) continue;
      const list = (await res.json()) as { name?: string; favicon?: string }[];
      if (!Array.isArray(list) || list.length === 0) continue;
      // Prefer the best-voted station that actually has artwork.
      const withLogo = list.find((s) => s?.favicon);
      if (withLogo?.favicon) return withLogo.favicon;
    } catch {}
  }
  return "";
}

/** Pull `og:image` (or an icon) out of a station homepage. */
async function logoFromHomepage(homepage: string): Promise<string> {
  if (!/^https?:\/\//i.test(homepage)) return "";
  try {
    const res = await get(homepage);
    if (!res.ok) return "";
    const html = await res.text();
    const candidates = [
      /<meta[^>]+property=["']og:image(?::url)?["'][^>]+content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image(?::url)?["']/i,
      /<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i,
      /<link[^>]+rel=["'][^"']*apple-touch-icon[^"']*["'][^>]+href=["']([^"']+)["']/i,
    ];
    for (const re of candidates) {
      const found = html.match(re)?.[1];
      if (!found) continue;
      try {
        return new URL(found, homepage).toString();
      } catch {}
    }
  } catch {}
  return "";
}

/** ICY headers of the stream itself: its homepage (`icy-url`) is the best artwork hint. */
async function streamHomepages(streamUrl: string): Promise<string[]> {
  const homes: string[] = [];
  try {
    const res = await fetch(streamUrl, {
      headers: { "User-Agent": USER_AGENT, "Icy-MetaData": "1" },
      signal: AbortSignal.timeout(8000),
    });
    const icyUrl = res.headers.get("icy-url");
    if (icyUrl && /^https?:\/\//i.test(icyUrl)) homes.push(icyUrl);
    // Do not drain a live audio stream; drop the connection.
    await res.body?.cancel().catch(() => {});
  } catch {}
  try {
    homes.push(new URL(streamUrl).origin + "/");
  } catch {}
  return homes;
}

/**
 * Find a logo for a station and return it as a `data:` URL (or "").
 * Tries, in order: Radio Browser by stream URL (direct, then via the resolved
 * playlist entry), Radio Browser by station name, then the station homepage's
 * `og:image`.
 */
export async function fetchStationLogo(
  streamUrl: string,
  stationName: string,
): Promise<string> {
  const key = `${streamUrl}|${stationName}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;

  const candidates: string[] = [];
  const add = (url: string | undefined | null) => {
    if (url && /^https?:\/\//i.test(url) && !candidates.includes(url)) {
      candidates.push(url);
    }
  };

  // 1. Radio Browser by URL: the stored URL may be the playlist or the resolved stream.
  const resolved = /\.(pls|m3u8?)(\?.*)?$/i.test(streamUrl)
    ? await resolvePlaylist(streamUrl)
    : "";
  add(await radioBrowserByUrl(streamUrl));
  if (resolved) add(await radioBrowserByUrl(resolved));

  // 2. Radio Browser by station name.
  add(await radioBrowserByName(stationName));

  // 3. The station's own pages (icy-url, then the stream's origin).
  for (const home of await streamHomepages(resolved || streamUrl)) {
    add(await logoFromHomepage(home));
  }

  let dataUrl = "";
  for (const candidate of candidates) {
    dataUrl = await toDataUrl(candidate);
    if (dataUrl) break;
  }

  cache.set(key, dataUrl);
  return dataUrl;
}
