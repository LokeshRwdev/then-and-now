/**
 * Shared client-side image compression helpers.
 *
 * Quality 0.75 = compress by 25% while retaining 75% visual quality.
 * PNG inputs are encoded as WebP so alpha transparency is preserved AND
 * the quality parameter is honored (canvas PNG encoding ignores quality).
 */
export const UPLOAD_IMAGE_QUALITY = 0.75;

/**
 * Resolves the target MIME type for compressed uploads.
 */
export function resolveCompressedMime(inputMime?: string): string {
  if (inputMime === "image/webp" || inputMime === "image/png") {
    return "image/webp";
  }
  return "image/jpeg";
}

/**
 * Builds a clean filename matching the output MIME type and optional suffix.
 */
export function buildImageFileName(
  originalName: string,
  outputMime: string,
  suffix = "",
): string {
  const ext =
    outputMime === "image/png"
      ? ".png"
      : outputMime === "image/webp"
        ? ".webp"
        : ".jpg";
  const base = originalName.replace(/\.[^/.]+$/, "").trim() || "image";
  const cleanBase =
    suffix && !base.endsWith(suffix) ? `${base}${suffix}` : base;
  return `${cleanBase}${ext}`;
}

/**
 * Exports a canvas to a Blob at the specified quality, falling back to PNG
 * if a browser does not support WebP canvas encoding (preserving alpha).
 */
export async function exportCanvasToBlob(
  canvas: HTMLCanvasElement,
  preferredMime: string,
  quality: number = UPLOAD_IMAGE_QUALITY,
): Promise<{ blob: Blob; mimeType: string }> {
  const encode = (mime: string, q?: number) =>
    new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("Failed to encode image."))),
        mime,
        q,
      );
    });

  const blob = await encode(
    preferredMime,
    preferredMime === "image/png" ? undefined : quality,
  );

  // Some older browsers ignore image/webp and emit image/png silently
  if (preferredMime === "image/webp" && blob.type !== "image/webp") {
    return { blob, mimeType: blob.type || "image/png" };
  }

  return { blob, mimeType: blob.type || preferredMime };
}

/**
 * Compresses a raster image file client-side while keeping full dimensions.
 * - Skips SVG and GIF files (preserves vector / animation).
 * - Keeps the original file if re-encoding does not reduce byte size.
 */
export async function compressImageFile(
  file: File,
  quality: number = UPLOAD_IMAGE_QUALITY,
): Promise<File> {
  if (
    !file.type.startsWith("image/") ||
    file.type === "image/svg+xml" ||
    file.type === "image/gif"
  ) {
    return file;
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Failed to load image for compression."));
      el.src = objectUrl;
    });

    if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
      return file;
    }

    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const preferredMime = resolveCompressedMime(file.type);
    const { blob, mimeType } = await exportCanvasToBlob(
      canvas,
      preferredMime,
      quality,
    );

    if (blob.size >= file.size) {
      return file;
    }

    return new File([blob], buildImageFileName(file.name, mimeType), {
      type: mimeType,
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
