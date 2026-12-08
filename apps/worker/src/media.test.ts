import { describe, expect, it } from "vitest";
import { downloadImage, MAX_IMAGE_BYTES, productImageUrl } from "./media";

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const PRODUCT = "33333333-3333-4333-8333-333333333333";
const FILE = "44444444-4444-4444-8444-444444444444";
const media = (path: string, bucket = "product-images") => ({ bucket, path });

describe("product picture addresses", () => {
  it("is built only for the workspace's own JPEG or PNG in the product bucket", () => {
    expect(
      productImageUrl("https://x.supabase.co/", TENANT, media(`${TENANT}/${PRODUCT}/${FILE}.jpg`)),
    ).toBe(
      `https://x.supabase.co/storage/v1/object/public/product-images/${TENANT}/${PRODUCT}/${FILE}.jpg`,
    );
    const no = (m: unknown, base = "https://x.supabase.co") =>
      expect(productImageUrl(base, TENANT, m as never)).toBeNull();
    no(media(`${OTHER}/${PRODUCT}/${FILE}.jpg`)); // another workspace's folder
    no(media(`${TENANT}/${PRODUCT}/${FILE}.webp`)); // WhatsApp images are JPEG or PNG
    no(media(`${TENANT}/../${OTHER}/${PRODUCT}/${FILE}.png`));
    no(media(`https://evil.example/${FILE}.png`));
    no(media(`${TENANT}/${PRODUCT}/${FILE}.png`, "knowledge"));
    no({ path: 7 });
    no(null);
    no(media(`${TENANT}/${PRODUCT}/${FILE}.png`), "");
  });
});

describe("downloading a picture", () => {
  const serve = (body: Uint8Array, init: ResponseInit = {}) =>
    (async () => new Response(Buffer.from(body), init)) as unknown as typeof fetch;

  it("accepts JPEG and PNG by their bytes", async () => {
    const jpeg = await downloadImage(
      "https://x/y.jpg",
      serve(new Uint8Array([0xff, 0xd8, 0xff, 1])),
    );
    expect(jpeg.mimetype).toBe("image/jpeg");
    expect(jpeg.bytes).toHaveLength(4);
    const png = await downloadImage(
      "https://x/y.png",
      serve(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { "content-type": "text/html" } }),
    );
    expect(png.mimetype).toBe("image/png");
  });

  it("refuses anything else: errors, other formats, empty or oversized files", async () => {
    const text = new TextEncoder().encode("<html>");
    await expect(downloadImage("https://x/y.jpg", serve(text))).rejects.toThrow(
      "IMAGE_NOT_SUPPORTED",
    );
    await expect(
      downloadImage("https://x/y.jpg", serve(new Uint8Array(), { status: 404 })),
    ).rejects.toThrow("IMAGE_HTTP_404");
    await expect(downloadImage("https://x/y.jpg", serve(new Uint8Array()))).rejects.toThrow(
      "IMAGE_TOO_LARGE",
    );
    await expect(
      downloadImage(
        "https://x/y.jpg",
        serve(new Uint8Array([0xff, 0xd8, 0xff]), {
          headers: { "content-length": String(MAX_IMAGE_BYTES + 1) },
        }),
      ),
    ).rejects.toThrow("IMAGE_TOO_LARGE");
  });
});
