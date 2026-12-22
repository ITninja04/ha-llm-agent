// Photos and files as the runtime's composer holds them, and back. A photo is an image
// part, so any assistant-ui part can show it. A file is a data part carrying our own
// record (name, size, kind, base64): the runtime's file part has no place for the kind,
// which the server decides from the bytes.
import type { Attachment, CreateAttachment } from "@assistant-ui/react";
import type { AttachedFile, Photo } from "../types";

export function fromPhoto(p: Photo): CreateAttachment {
  return {
    type: "image",
    name: "photo",
    contentType: p.media_type,
    content: [{ type: "image", image: p.url }],
  };
}

export function fromFile(f: AttachedFile): CreateAttachment {
  return {
    type: "file",
    name: f.name,
    contentType: "application/octet-stream",
    content: [{ type: "data", name: "file", data: f }],
  };
}

export function photoOf(a: Attachment): Photo | undefined {
  const part = a.content?.find((c) => c.type === "image");
  if (part?.type !== "image") return undefined;
  const url = part.image;
  return { url, media_type: a.contentType ?? "image/jpeg", data: url.slice(url.indexOf(",") + 1) };
}

export function fileOf(a: Attachment): AttachedFile | undefined {
  const part = a.content?.find((c) => c.type === "data");
  return part?.type === "data" ? (part.data as AttachedFile) : undefined;
}

export function photosIn(list: readonly Attachment[]): Photo[] {
  return list.map(photoOf).filter((p) => p !== undefined);
}

export function filesIn(list: readonly Attachment[]): AttachedFile[] {
  return list.map(fileOf).filter((f) => f !== undefined);
}
