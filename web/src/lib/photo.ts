/**
 * Robot photos travel inside pit reports as JPEG data URLs. Both limits are
 * shared with the Android app (RobotPhotos.kt): readers drop anything longer,
 * and app versions up to 1.7.0 don't show anything wider.
 */
export const PHOTO_SIDE = 1024;
export const PHOTO_LIMIT = 220_000;

/** The first encoding that fits: less JPEG quality first, then fewer pixels. */
export function fitPhoto(encode: (side: number, quality: number) => string): string {
  for (const side of [PHOTO_SIDE, 800, 640]) {
    for (const quality of [0.85, 0.75, 0.65, 0.55]) {
      const data = encode(side, quality);
      if (data.length <= PHOTO_LIMIT) return data;
    }
  }
  throw Error("Photo too large");
}

/** A picked image as sharp as fits in a pit report. */
export async function readPhoto(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  let drawn = 0;
  try {
    return fitPhoto((side, quality) => {
      if (drawn !== side) {
        const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.round(bitmap.width * scale);
        canvas.height = Math.round(bitmap.height * scale);
        const draw = canvas.getContext("2d")!;
        draw.imageSmoothingQuality = "high";
        draw.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        drawn = side;
      }
      return canvas.toDataURL("image/jpeg", quality);
    });
  } finally {
    bitmap.close();
  }
}
