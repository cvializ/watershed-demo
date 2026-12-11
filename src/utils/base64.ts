import { logger } from "@/utils/logger";

// Base64 conversion runs on multi-MB snapshots. Building the binary string one
// character at a time is O(n) string concatenation; one String.fromCharCode per
// chunk (the largest argument list engines handle comfortably) keeps it linear.
const BASE64_CHUNK_SIZE = 0x8000;

/**
 * Convert an ArrayBuffer to base64.
 */
export const arrayBufferToBase64 = (buffer: ArrayBuffer): string => {
  logger.debug(
    { byteLength: buffer.byteLength },
    "[base64:convert] Converting ArrayBuffer to base64",
  );
  const bytes = new Uint8Array(buffer);
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    chunks.push(
      String.fromCharCode(
        ...bytes.subarray(offset, offset + BASE64_CHUNK_SIZE),
      ),
    );
  }
  const result = btoa(chunks.join(""));
  logger.debug(
    { base64Length: result.length },
    "[base64:convert] Conversion complete",
  );
  return result;
};

/**
 * Convert a base64 string to an ArrayBuffer.
 */
export const base64ToArrayBuffer = (base64: string): ArrayBuffer => {
  logger.debug(
    { base64Length: base64.length },
    "[base64:parse] Parsing base64 string",
  );
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    const end = Math.min(offset + BASE64_CHUNK_SIZE, bytes.length);
    for (let index = offset; index < end; index++) {
      bytes[index] = binaryString.charCodeAt(index);
    }
  }
  const result = bytes.buffer;
  logger.debug(
    { byteLength: result.byteLength },
    "[base64:parse] Parsing complete",
  );
  return result;
};
