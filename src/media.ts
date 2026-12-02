import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import sharp from "sharp";

export const IMAGE_EXT = /\.(jpe?g|png|gif|webp|heic|heif|bmp|avif)$/i;
export const VIDEO_EXT = /\.(mp4|mov|m4v|webm|avi|mkv)$/i;

/** An image prepared for the email: inline attachment referenced by `cid:`. */
export interface InlineImage {
  contentId: string;
  filename: string;
  content: Buffer; // resized JPEG
}

// Photos are resized before sending so a day with many photos stays well under
// mail size limits (Resend: 40 MB after base64; Gmail: 25 MB).
const MAX_WIDTH = 1200;
const JPEG_QUALITY = 75;
// Once the email's images reach this many bytes, further photos fall back to
// the "open to view" placeholder instead of being embedded.
export const MAX_TOTAL_IMAGE_BYTES = 12 * 1024 * 1024; // ~16 MB once base64-encoded

/**
 * Finds the files a note embeds. Obsidian resolves an embed relative to the
 * note first, then by path from the vault root, then by bare filename anywhere
 * in the vault — this follows the same order.
 */
export class MediaResolver {
  private byName: Map<string, string> | null = null;

  constructor(private vaultDir: string) {}

  async resolve(noteAbsPath: string, target: string): Promise<string | null> {
    let clean = target.trim().replace(/^<|>$/g, "").split(/[?#]/)[0];
    try {
      clean = decodeURIComponent(clean);
    } catch {
      // leave as-is if it isn't valid percent-encoding
    }
    if (!clean || /^[a-z]+:/i.test(clean)) return null; // remote URLs aren't embedded

    for (const candidate of [resolve(dirname(noteAbsPath), clean), resolve(this.vaultDir, clean)]) {
      if (!candidate.startsWith(resolve(this.vaultDir))) continue; // stay inside the vault
      if (await isFile(candidate)) return candidate;
    }

    const index = await this.index();
    return index.get(basename(clean).toLowerCase()) ?? null;
  }

  private async index(): Promise<Map<string, string>> {
    if (this.byName) return this.byName;
    const map = new Map<string, string>();
    const walk = async (dir: string) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        const p = join(dir, entry.name);
        if (entry.isDirectory()) await walk(p);
        else if (!entry.name.endsWith(".md")) {
          const key = entry.name.toLowerCase();
          if (!map.has(key)) map.set(key, p);
        }
      }
    };
    await walk(this.vaultDir);
    this.byName = map;
    return map;
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** Shrink a photo to email size, honouring its EXIF rotation. */
export async function prepareImage(absPath: string): Promise<Buffer> {
  return sharp(absPath)
    .rotate()
    .resize({ width: MAX_WIDTH, withoutEnlargement: true })
    .flatten({ background: "#ffffff" }) // transparent PNGs → white, since JPEG has no alpha
    .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
    .toBuffer();
}
