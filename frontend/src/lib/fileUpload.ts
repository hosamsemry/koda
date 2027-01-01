import type { FileAttachment } from "../types/execution";
import { formatBytes } from "./format";

/** Must stay under backend KODA_MAX_REQUEST_FILE_SIZE_BYTES (10 MB default). */
export const MAX_UPLOAD_FILE_BYTES = 10 * 1024 * 1024;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) return "";
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Reads a browser File into an in-memory base64 attachment.
 * Enforces MAX_UPLOAD_FILE_BYTES before reading to keep JSON payloads bounded.
 */
export async function readFileAsAttachment(file: File): Promise<FileAttachment> {
  if (file.size > MAX_UPLOAD_FILE_BYTES) {
    throw new Error(
      `File "${file.name}" (${formatBytes(file.size)}) exceeds the ${formatBytes(MAX_UPLOAD_FILE_BYTES)} upload limit.`
    );
  }

  let base64 = "";
  if (file.size > 0) {
    if (typeof file.arrayBuffer === "function") {
      const buf = await file.arrayBuffer();
      base64 = arrayBufferToBase64(buf);
    } else {
      base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = typeof reader.result === "string" ? reader.result : "";
          const commaIdx = result.indexOf(",");
          resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : "");
        };
        reader.onerror = () => reject(new Error(`Failed to read file "${file.name}".`));
        reader.readAsDataURL(file);
      });
    }
  }

  return {
    name: file.name,
    type: file.type || "application/octet-stream",
    size: file.size,
    base64,
  };
}
