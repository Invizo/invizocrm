import sharp from "sharp";

/** Widths a photo is stored in. The largest is what a full-screen gallery needs. */
export const PHOTO_SIZES = { small: 400, medium: 960, large: 2000 } as const;
export type PhotoSize = keyof typeof PHOTO_SIZES;
export type StoredSize = { key: string; width: number; height: number };
export type PhotoVersion = { name: PhotoSize; bytes: Uint8Array; width: number; height: number };

// A small file can unpack to a huge picture; stop before it fills the memory.
const MAX_PIXELS = 80_000_000;

/**
 * Turns the photo upright and writes it in three sizes. sharp leaves out all metadata unless asked to keep it, so
 * the place and camera a phone stores in a photo never leave this function.
 */
export async function makePhotoVersions(bytes: Uint8Array): Promise<PhotoVersion[]> {
  const versions: PhotoVersion[] = [];
  for (const [name, width] of Object.entries(PHOTO_SIZES) as [PhotoSize, number][]) {
    const { data, info } = await sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: "error" })
      .autoOrient()
      .resize({ width, height: width, fit: "inside", withoutEnlargement: true })
      .webp({ quality: name === "small" ? 72 : 80 })
      .toBuffer({ resolveWithObject: true });
    versions.push({ name, bytes: data, width: info.width, height: info.height });
  }
  return versions;
}

/** The same picture without metadata, for photos kept as private documents. */
export async function stripMetadata(bytes: Uint8Array): Promise<Uint8Array> {
  return sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: "error" }).autoOrient().toBuffer();
}
