/**
 * Product pictures attached to outbound WhatsApp messages.
 *
 * A message never stores a URL: it stores which picture of the public
 * "product-images" bucket it is ({bucket, path}). The address is built here,
 * only for a path that has the expected shape AND sits under the sending
 * workspace's own folder, so a message can never point WhatsApp (or this
 * process) at another workspace's file or at any other host.
 */
export type MessageMedia = { bucket?: unknown; path?: unknown } | null;

const PATH = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|jpeg|png)$/;

/** The picture's public address, or null when the message's media cannot be sent. */
export function productImageUrl(
  storageUrl: string | undefined,
  tenantId: string,
  media: MessageMedia,
): string | null {
  if (!storageUrl || !media || media.bucket !== "product-images") return null;
  const path = typeof media.path === "string" ? media.path : "";
  if (!PATH.test(path) || !path.startsWith(`${tenantId}/`)) return null;
  return `${storageUrl.replace(/\/+$/, "")}/storage/v1/object/public/product-images/${path}`;
}

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export type DownloadedImage = { bytes: Buffer; mimetype: "image/jpeg" | "image/png" };

/** Fetch a picture built by productImageUrl. Throws on anything that is not a JPEG/PNG of sane size. */
export async function downloadImage(
  url: string,
  doFetch: typeof fetch = fetch,
): Promise<DownloadedImage> {
  const res = await doFetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`IMAGE_HTTP_${res.status}`);
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_IMAGE_BYTES) throw new Error("IMAGE_TOO_LARGE");
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) throw new Error("IMAGE_TOO_LARGE");
  // Trust the bytes, not the header.
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return { bytes, mimetype: "image/jpeg" };
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
    return { bytes, mimetype: "image/png" };
  throw new Error("IMAGE_NOT_SUPPORTED");
}
