"use client";

import React, { useState, useRef, useEffect, useId } from "react";
import type { PutBlobResult } from "@vercel/blob";
import {
  Upload,
  Download,
  Copy,
  Check,
  AlertCircle,
  Loader2,
  X,
  Crop,
} from "lucide-react";
import AppImage from "@/components/ui/AppImage";
import ImageCropper from "./ImageCropper";
import {
  compressImageFile,
  UPLOAD_IMAGE_QUALITY,
} from "@/lib/imageCompression";

interface VercelImageUploaderProps {
  currentUrl?: string;
  onImageUploaded: (url: string) => void;
  label?: string;
  /** Optional recommended aspect ratio matching the target section (e.g. 16 / 9) */
  recommendedAspect?: number;
  /** Optional label for the recommended aspect preset (e.g. "16:9 Hero") */
  recommendedAspectLabel?: string;
  /** Notifies parent modals when the crop/preview workspace opens or closes */
  onCroppingChange?: (isCropping: boolean) => void;
}

interface PendingCropState {
  src: string;
  fileName: string;
  mimeType: string;
  originalFile?: File;
  isObjectUrl: boolean;
}

function inferMimeFromUrl(url: string, fallback = "image/jpeg"): string {
  const clean = url.split("?")[0].toLowerCase();
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".svg")) return "image/svg+xml";
  if (clean.endsWith(".gif")) return "image/gif";
  if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) return "image/jpeg";
  return fallback;
}

function inferFileNameFromUrl(url: string): string {
  try {
    const clean = url.split("?")[0];
    const last = clean.split("/").pop();
    if (last && last.includes(".")) {
      return decodeURIComponent(last);
    }
  } catch {}
  return "image.jpg";
}

export default function VercelImageUploader({
  currentUrl = "",
  onImageUploaded,
  label = "Section Image",
  recommendedAspect,
  recommendedAspectLabel,
  onCroppingChange,
}: VercelImageUploaderProps) {
  const inputId = useId();
  const [prevCurrentUrl, setPrevCurrentUrl] = useState<string>(currentUrl);
  const [previewUrl, setPreviewUrl] = useState<string>(currentUrl);
  const [downloadUrl, setDownloadUrl] = useState<string>("");
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [isPreparingCrop, setIsPreparingCrop] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"upload" | "url">("upload");
  const [manualUrl, setManualUrl] = useState<string>(currentUrl);
  const [copied, setCopied] = useState<boolean>(false);
  const [pendingCrop, setPendingCrop] = useState<PendingCropState | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeObjectUrlRef = useRef<string | null>(null);

  // Adjust preview state when parent swaps currentUrl without an extra effect pass
  if (currentUrl !== prevCurrentUrl) {
    setPrevCurrentUrl(currentUrl);
    setPreviewUrl(currentUrl);
    setManualUrl(currentUrl);
  }

  // Keep parent modal aware of cropping state so it can widen comfortably
  useEffect(() => {
    onCroppingChange?.(Boolean(pendingCrop));
  }, [pendingCrop, onCroppingChange]);

  // Clean up any active object URL on unmount
  useEffect(() => {
    return () => {
      if (activeObjectUrlRef.current) {
        try {
          URL.revokeObjectURL(activeObjectUrlRef.current);
        } catch {}
        activeObjectUrlRef.current = null;
      }
    };
  }, []);

  const clearPendingCrop = () => {
    if (activeObjectUrlRef.current) {
      try {
        URL.revokeObjectURL(activeObjectUrlRef.current);
      } catch {}
      activeObjectUrlRef.current = null;
    }
    setPendingCrop(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const uploadFile = async (file: File, options?: { alreadyCompressed?: boolean }) => {
    setIsUploading(true);
    setErrorMessage(null);
    setSuccessNotice(null);

    try {
      const fileToUpload = options?.alreadyCompressed
        ? file
        : await compressImageFile(file, UPLOAD_IMAGE_QUALITY);

      const response = await fetch(
        `/api/upload?filename=${encodeURIComponent(fileToUpload.name)}`,
        {
          method: "POST",
          body: fileToUpload,
        },
      );

      const newBlob = (await response.json()) as PutBlobResult & {
        warning?: string;
        isFallback?: boolean;
        provider?: string;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(newBlob.error || "Failed to upload image");
      }

      if (newBlob.url) {
        clearPendingCrop();
        setPreviewUrl(newBlob.url);
        setManualUrl(newBlob.url);
        setDownloadUrl(newBlob.downloadUrl || `${newBlob.url}?download=1`);
        onImageUploaded(newBlob.url);

        if (newBlob.provider === "supabase") {
          setSuccessNotice("Image uploaded to Cloud Storage successfully!");
        } else if (newBlob.isFallback) {
          setSuccessNotice(
            newBlob.warning ||
              "Image saved locally. Configure cloud storage for CDN delivery.",
          );
        } else {
          setSuccessNotice("Uploaded to Cloud CDN successfully!");
        }
      }
    } catch (err: unknown) {
      console.error("Upload failed:", err);
      setErrorMessage(
        err instanceof Error ? err.message : "Image upload failed",
      );
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const processSelectedFile = (file: File) => {
    setErrorMessage(null);
    setSuccessNotice(null);

    if (!file.type.startsWith("image/")) {
      setErrorMessage("Please select a valid image file (PNG, JPG, WEBP, GIF, or SVG).");
      return;
    }

    // Vector SVGs cannot be raster-cropped on canvas without rasterizing; upload directly
    if (file.type === "image/svg+xml") {
      void uploadFile(file);
      return;
    }

    if (activeObjectUrlRef.current) {
      try {
        URL.revokeObjectURL(activeObjectUrlRef.current);
      } catch {}
    }

    const objectUrl = URL.createObjectURL(file);
    activeObjectUrlRef.current = objectUrl;
    setPendingCrop({
      src: objectUrl,
      fileName: file.name,
      mimeType: file.type,
      originalFile: file,
      isObjectUrl: true,
    });
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    processSelectedFile(file);
    // Reset input so re-selecting the same file triggers onChange again
    e.target.value = "";
  };

  const handleDragOver = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isUploading) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (isUploading) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      processSelectedFile(file);
    }
  };

  // Opens cropper for the already-uploaded / currently displayed image
  const handleCropExisting = async () => {
    if (!previewUrl || isPreparingCrop || isUploading) return;
    const detectedMime = inferMimeFromUrl(previewUrl);
    if (detectedMime === "image/svg+xml") {
      setErrorMessage("SVG vector images cannot be cropped.");
      return;
    }

    setIsPreparingCrop(true);
    setErrorMessage(null);
    setSuccessNotice(null);

    try {
      const response = await fetch(previewUrl);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const blob = await response.blob();
      if (!blob.type.startsWith("image/")) {
        throw new Error("The URL did not return a valid image.");
      }

      if (blob.type === "image/svg+xml") {
        setErrorMessage("SVG vector images cannot be cropped.");
        return;
      }

      if (activeObjectUrlRef.current) {
        try {
          URL.revokeObjectURL(activeObjectUrlRef.current);
        } catch {}
      }

      const objectUrl = URL.createObjectURL(blob);
      activeObjectUrlRef.current = objectUrl;
      setPendingCrop({
        src: objectUrl,
        fileName: inferFileNameFromUrl(previewUrl),
        mimeType: blob.type || detectedMime,
        isObjectUrl: true,
      });
    } catch (err) {
      console.warn("Could not load existing image for cropping:", err);
      setErrorMessage(
        "Could not open this image for cropping (it may be blocked by the remote server's CORS policy). Upload the image file directly to preview and crop it.",
      );
    } finally {
      setIsPreparingCrop(false);
    }
  };

  const handleManualApply = () => {
    if (!manualUrl.trim()) return;
    setPreviewUrl(manualUrl.trim());
    setDownloadUrl(`${manualUrl.trim()}?download=1`);
    onImageUploaded(manualUrl.trim());
    setSuccessNotice("Image URL updated");
    setErrorMessage(null);
  };

  const handleRemove = async () => {
    const urlToRemove = previewUrl;
    setPreviewUrl("");
    setDownloadUrl("");
    setManualUrl("");
    onImageUploaded("");
    setSuccessNotice("Image removed");
    setErrorMessage(null);

    if (urlToRemove && urlToRemove.includes("blob.vercel-storage.com")) {
      try {
        await fetch(`/api/upload?url=${encodeURIComponent(urlToRemove)}`, {
          method: "DELETE",
        });
      } catch {}
    }
  };

  const handleCopyUrl = () => {
    if (!previewUrl) return;
    navigator.clipboard.writeText(previewUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const effectiveDownloadUrl =
    downloadUrl ||
    (previewUrl
      ? `${previewUrl}${previewUrl.includes("?") ? "&" : "?"}download=1`
      : "");

  // When a file is selected (or re-cropping an existing image), show Preview & Cropper workspace
  if (pendingCrop) {
    return (
      <div className="space-y-3 font-sans">
        <div className="flex items-center justify-between">
          <label className="text-xs font-semibold uppercase tracking-wider text-neutral-700 flex items-center gap-1.5">
            <Crop size={13} /> Preview &amp; Crop — {label}
          </label>
          <span className="text-[11px] font-mono text-neutral-500 truncate max-w-[220px]">
            {pendingCrop.fileName}
          </span>
        </div>

        <ImageCropper
          key={pendingCrop.src}
          imageSrc={pendingCrop.src}
          fileName={pendingCrop.fileName}
          mimeType={pendingCrop.mimeType}
          recommendedAspect={recommendedAspect}
          recommendedAspectLabel={recommendedAspectLabel}
          sectionLabel={label}
          isProcessing={isUploading}
          onCropComplete={(croppedFile) =>
            uploadFile(croppedFile, { alreadyCompressed: true })
          }
          onUseOriginal={
            pendingCrop.originalFile
              ? () => uploadFile(pendingCrop.originalFile!)
              : undefined
          }
          onCancel={clearPendingCrop}
          confirmLabel="Crop & Upload"
        />

        {errorMessage && (
          <div className="flex items-center gap-2 text-xs text-red-700 bg-red-50 border border-red-200 px-3 py-2 rounded-md">
            <AlertCircle size={14} className="shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3 font-sans">
      <div className="flex items-center justify-between">
        <label className="text-xs font-semibold uppercase tracking-wider text-neutral-700">
          {label}
        </label>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setActiveTab("upload")}
            className={`text-xs px-2.5 py-1 rounded transition-colors cursor-pointer ${
              activeTab === "upload"
                ? "bg-neutral-900 text-white"
                : "bg-neutral-100 text-neutral-600 hover:bg-neutral-200"
            }`}
          >
            Upload
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("url")}
            className={`text-xs px-2.5 py-1 rounded transition-colors cursor-pointer ${
              activeTab === "url"
                ? "bg-neutral-900 text-white"
                : "bg-neutral-100 text-neutral-600 hover:bg-neutral-200"
            }`}
          >
            Paste URL
          </button>
        </div>
      </div>

      {/* Preview & Actions Box */}
      {previewUrl && (
        <div className="space-y-2">
          <div className="relative w-full h-48 bg-neutral-100 rounded-lg overflow-hidden border border-neutral-200 group">
            <AppImage
              src={previewUrl}
              alt="Current image preview"
              fill
              className="object-cover"
            />

            {/* Hover Action Bar: Crop, Download, Copy URL, Remove */}
            <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex flex-wrap items-center justify-center gap-2 p-4">
              <button
                type="button"
                onClick={handleCropExisting}
                disabled={isPreparingCrop}
                className="bg-white/95 hover:bg-white text-neutral-900 text-xs px-3 py-1.5 rounded-md flex items-center gap-1.5 shadow font-medium transition-transform hover:scale-105 cursor-pointer disabled:opacity-60"
                title="Preview and crop current image"
              >
                {isPreparingCrop ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Crop size={13} />
                )}
                <span>Crop</span>
              </button>

              <a
                href={effectiveDownloadUrl}
                download
                target="_blank"
                rel="noopener noreferrer"
                className="bg-white/90 hover:bg-white text-neutral-900 text-xs px-3 py-1.5 rounded-md flex items-center gap-1.5 shadow font-medium transition-transform hover:scale-105"
                title="Download original file"
              >
                <Download size={13} /> Download
              </a>

              <button
                type="button"
                onClick={handleCopyUrl}
                className="bg-white/90 hover:bg-white text-neutral-900 text-xs px-3 py-1.5 rounded-md flex items-center gap-1.5 shadow font-medium transition-transform hover:scale-105 cursor-pointer"
                title="Copy image URL"
              >
                {copied ? (
                  <Check size={13} className="text-emerald-600" />
                ) : (
                  <Copy size={13} />
                )}
                <span>{copied ? "Copied!" : "Copy URL"}</span>
              </button>

              <button
                type="button"
                onClick={handleRemove}
                className="bg-red-600 hover:bg-red-700 text-white text-xs px-3 py-1.5 rounded-md flex items-center gap-1.5 shadow font-medium transition-transform hover:scale-105 cursor-pointer"
                title="Remove image"
              >
                <X size={13} /> Remove
              </button>
            </div>

            <span className="absolute bottom-2 left-2 bg-black/75 text-white text-[10px] px-2 py-0.5 rounded font-mono truncate max-w-[80%]">
              {previewUrl.startsWith("data:") ? "Local preview data" : previewUrl}
            </span>
          </div>

          {/* Always-visible quick crop bar for touch devices & discoverability */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-neutral-500">
              {recommendedAspectLabel
                ? `Recommended ratio: ${recommendedAspectLabel}`
                : "Crop preview available before & after upload"}
            </span>
            <button
              type="button"
              onClick={handleCropExisting}
              disabled={isPreparingCrop}
              className="text-[11px] font-semibold text-neutral-800 hover:text-neutral-950 bg-neutral-100 hover:bg-neutral-200 px-2.5 py-1 rounded-md flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
            >
              {isPreparingCrop ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Crop size={12} />
              )}
              <span>Crop Current Image</span>
            </button>
          </div>
        </div>
      )}

      {/* Upload View */}
      {activeTab === "upload" && (
        <div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleFileChange}
            className="hidden"
            id={inputId}
          />
          <label
            htmlFor={inputId}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`w-full border-2 border-dashed rounded-lg p-5 flex flex-col items-center justify-center cursor-pointer transition-all ${
              isDragging
                ? "border-neutral-900 bg-neutral-100"
                : isUploading
                  ? "border-neutral-400 bg-neutral-50"
                  : "border-neutral-300 hover:border-neutral-900 hover:bg-neutral-50/70"
            }`}
          >
            {isUploading ? (
              <div className="flex flex-col items-center gap-2 py-2">
                <Loader2 size={24} className="animate-spin text-neutral-900" />
                <span className="text-xs font-medium text-neutral-700">
                  Uploading image to cloud storage...
                </span>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2 text-center py-1">
                <div className="w-10 h-10 rounded-full bg-neutral-100 flex items-center justify-center text-neutral-700">
                  <Upload size={18} />
                </div>
                <div>
                  <span className="text-xs font-semibold text-neutral-900 block">
                    {isDragging
                      ? "Drop image to preview & crop"
                      : "Click to select or drop an image"}
                  </span>
                  <span className="text-[11px] text-neutral-500">
                    Preview &amp; crop before uploading (PNG, JPG, WEBP, SVG)
                  </span>
                </div>
              </div>
            )}
          </label>
        </div>
      )}

      {/* Manual URL View */}
      {activeTab === "url" && (
        <div className="flex gap-2">
          <input
            type="text"
            value={manualUrl}
            onChange={(e) => setManualUrl(e.target.value)}
            placeholder="https://... or /images/..."
            className="flex-1 text-xs border border-neutral-300 rounded px-3 py-2 text-neutral-900 focus:outline-none focus:border-neutral-900"
          />
          <button
            type="button"
            onClick={handleManualApply}
            className="bg-neutral-900 text-white text-xs px-4 py-2 rounded hover:bg-neutral-800 transition-colors cursor-pointer"
          >
            Apply
          </button>
        </div>
      )}

      {/* Status Notices */}
      {successNotice && (
        <div className="flex items-center gap-2 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-2 rounded-md">
          <Check size={14} className="shrink-0" />
          <span>{successNotice}</span>
        </div>
      )}

      {errorMessage && (
        <div className="flex items-center gap-2 text-xs text-red-700 bg-red-50 border border-red-200 px-3 py-2 rounded-md">
          <AlertCircle size={14} className="shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}
    </div>
  );
}
