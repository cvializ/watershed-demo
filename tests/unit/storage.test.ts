import { expect, test } from "@playwright/test";
import { arrayBufferToBase64, base64ToArrayBuffer } from "src/utils/base64";

/** A buffer whose bytes exercise every value, up to `length`. */
const createSource = (length: number): ArrayBuffer => {
  const buffer = new ArrayBuffer(length);
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < length; index++) {
    bytes[index] = index % 256;
  }
  return buffer;
};

test.describe("storage base64", () => {
  test("round-trips a snapshot across chunk boundaries", () => {
    const chunkSize = 0x8000;
    const lengths = [
      0,
      1,
      chunkSize - 1,
      chunkSize,
      chunkSize + 1,
      chunkSize * 2,
    ];

    for (const length of lengths) {
      const source = createSource(length);
      const decoded = new Uint8Array(
        base64ToArrayBuffer(arrayBufferToBase64(source)),
      );

      expect(decoded.length).toBe(length);
      expect(Array.from(decoded)).toEqual(Array.from(new Uint8Array(source)));
    }
  });

  test("rejects malformed base64", () => {
    expect(() => base64ToArrayBuffer("not base64!!!")).toThrow();
  });
});
