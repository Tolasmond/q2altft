// Turns any image into a cover the Q2 can show: square, at most 500 x 500,
// baseline JPEG, under 100 KB (the same as covers already on the player).

import { api, ApiError, type CoverCandidate } from "./api";

export const COVER_SIZE = 500;
export const COVER_MAX_BYTES = 100 * 1024;

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't encode the image."))), "image/jpeg", quality));
}

/** Crops to a centred square, scales down to 500 px and encodes as JPEG under 100 KB. */
export async function makeCoverJpeg(src: Blob): Promise<Blob> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(src);
  } catch {
    throw new Error("That file isn't an image this browser can read.");
  }
  const side = Math.min(bmp.width, bmp.height);
  const out = Math.min(COVER_SIZE, side);

  // Start from the centred square, then halve in steps for a smoother result
  // than one big jump from (say) 3000 px to 500 px.
  let cur: CanvasImageSource = bmp;
  let curSide = side;
  let sx = (bmp.width - side) / 2;
  let sy = (bmp.height - side) / 2;
  while (curSide / 2 >= out * 1.5) {
    const half = Math.round(curSide / 2);
    const c = document.createElement("canvas");
    c.width = c.height = half;
    const ctx = c.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(cur, sx, sy, curSide, curSide, 0, 0, half, half);
    cur = c;
    curSide = half;
    sx = sy = 0;
  }

  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = out;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff"; // transparent PNGs get a white background, not black
  ctx.fillRect(0, 0, out, out);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(cur, sx, sy, curSide, curSide, 0, 0, out, out);
  bmp.close();

  for (let q = 0.9; ; q -= 0.08) {
    const blob = await toBlob(canvas, q);
    if (blob.size <= COVER_MAX_BYTES || q < 0.5) return blob;
  }
}

/** Downloads a found cover (through the local server) and saves it to the folder. */
export async function saveCandidate(folder: string, c: CoverCandidate, replace: boolean): Promise<void> {
  let res: Response;
  try {
    res = await fetch(api.coverImageUrl(c.imageUrl));
  } catch {
    throw new ApiError(0, "app-offline", "Lost contact with Q2 Transfer. Is it still running?");
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))).error ?? {};
    throw new ApiError(res.status, err.code ?? "error", err.message ?? "The cover couldn't be downloaded.");
  }
  await api.saveCover(folder, await makeCoverJpeg(await res.blob()), replace);
}

export const sourceName = (s: CoverCandidate["source"]) => (s === "musicbrainz" ? "MusicBrainz" : "iTunes");
