import { describe, expect, it } from "vitest";
import { fitPhoto, PHOTO_LIMIT } from "./photo";

describe("fitPhoto", () => {
  /** An encoder whose output grows with pixels and quality. */
  const encoder = (perPixel: number) => {
    const tried: [number, number][] = [];
    return { tried, encode: (side: number, quality: number) => (tried.push([side, quality]), "x".repeat(Math.round(side * side * 0.75 * quality * perPixel))) };
  };

  it("keeps full size and quality when that fits", () => {
    const { tried, encode } = encoder(0.2);
    expect(fitPhoto(encode).length).toBeLessThanOrEqual(PHOTO_LIMIT);
    expect(tried).toEqual([[1024, 0.85]]);
  });

  it("gives up quality before pixels", () => {
    const { tried, encode } = encoder(0.4);
    expect(fitPhoto(encode).length).toBeLessThanOrEqual(PHOTO_LIMIT);
    expect(tried.at(-1)).toEqual([1024, 0.65]);
  });

  it("never returns one that readers would drop", () => {
    expect(() => fitPhoto(encoder(9).encode)).toThrow();
  });
});
