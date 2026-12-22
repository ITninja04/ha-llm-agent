// Files and photos on their way into a message: what they are, how big they may be, and
// how a photo is made small enough to send. The server checks everything again; this is
// here so the person hears about a problem when they pick the file, not after sending.
import { t } from "../i18n";
import type { AttachedFile, Photo } from "../types";

export const MAX_PHOTOS = 3;

// Same limits as the server's attachments.py.
export const MAX_FILES = 10;

export const MAX_FILE_BYTES = 2 * 1024 * 1024;

// Base64 characters for photos and files together. Home Assistant drops WebSocket
// messages over 4 MiB; this leaves room for the text (up to 100k characters) and JSON.
export const PAYLOAD_BUDGET = 3_500_000;

export const FILE_ICONS: Record<AttachedFile["kind"], string> = {
  text: "mdi:file-document-outline",
  pdf: "mdi:file-pdf-box",
  zip: "mdi:folder-zip-outline",
  gzip: "mdi:folder-zip-outline",
};

/** Pictures the photo path can re-encode. SVG is text and goes as a file. */
export function isPicture(f: File): boolean {
  return f.type.startsWith("image/") && f.type !== "image/svg+xml";
}

export function base64Length(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

export function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** The extension for text files (YAML, LOG, CSV), else the kind. */
export function fileLabel(f: AttachedFile): string {
  if (f.kind !== "text") return f.kind.toUpperCase();
  const dot = f.name.lastIndexOf(".");
  const ext = dot > 0 ? f.name.slice(dot + 1) : "";
  return ext && ext.length <= 5 ? ext.toUpperCase() : t("file_text");
}

/** What the file is, judged from its first bytes with the server's rules, or null
 * for a binary the server would refuse. Checked here so the person hears at once. */
export function sniff(b: Uint8Array): AttachedFile["kind"] | null {
  const starts = (...sig: number[]) => sig.every((v, i) => b[i] === v);
  if (starts(0x50, 0x4b, 0x03, 0x04) || starts(0x50, 0x4b, 0x05, 0x06)) return "zip";
  if (starts(0x1f, 0x8b)) return "gzip";
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return "pdf";
  if (starts(0xff, 0xfe) || starts(0xfe, 0xff)) return "text"; // UTF-16
  let control = 0;
  for (const x of b) {
    if (x === 0) return null;
    if (x < 32 && x !== 9 && x !== 10 && x !== 12 && x !== 13 && x !== 27) control++;
  }
  return b.length && control / b.length > 0.02 ? null : "text";
}

/** The file as base64, or null when it is not a type the server reads. */
export async function readFile(file: File): Promise<AttachedFile | null> {
  const kind = sniff(new Uint8Array(await file.slice(0, 8192).arrayBuffer()));
  if (!kind) return null;
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return { name: file.name || "file", size: file.size, kind, data: url.slice(url.indexOf(",") + 1) };
}

export const PHOTO_SIDE = 1568; // larger pictures cost more tokens without helping the model

// Base64 characters per photo: three of them plus the text stay well under Home
// Assistant's 4 MiB WebSocket message limit, even for noisy pictures.
export const PHOTO_BUDGET = 1_000_000;

/** Re-encode a picture as a JPEG of at most PHOTO_SIDE pixels a side. This keeps the
 * message well under Home Assistant's WebSocket limit and drops metadata such as the
 * location the photo was taken. */
export async function shrinkPhoto(file: File): Promise<Photo> {
  const bitmap = await createImageBitmap(file);
  try {
    let side = Math.min(PHOTO_SIDE, Math.max(bitmap.width, bitmap.height));
    for (;;) {
      for (const quality of [0.85, 0.7, 0.55]) {
        const url = encodeJpeg(bitmap, side, quality);
        const data = url.slice(url.indexOf(",") + 1);
        if (data.length <= PHOTO_BUDGET) return { media_type: "image/jpeg", data, url };
      }
      if (side <= 256) throw new Error("photo too detailed to send");
      side = Math.round(side * 0.75);
    }
  } finally {
    bitmap.close();
  }
}

export function encodeJpeg(bitmap: ImageBitmap, side: number, quality: number): string {
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff"; // transparent areas would turn black in a JPEG
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality);
}
