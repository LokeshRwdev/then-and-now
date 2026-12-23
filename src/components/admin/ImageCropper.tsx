"use client";

import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
import {
  Crop,
  RotateCw,
  RotateCcw,
  Check,
  X,
  Loader2,
  Eye,
  Upload,
  Maximize2,
  AlertCircle,
} from "lucide-react";

export interface CropRect {
  /** Normalized 0..1 coordinates relative to the image dimensions */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AspectPreset {
  id: string;
  label: string;
  ratio: number | null; // null = freeform
}

export interface ImageCropperProps {
  /** Source URL (object URL, data URL, or CORS-enabled URL) */
  imageSrc: string;
  /** Original filename used when generating the cropped File */
  fileName: string;
  /** Preferred output MIME type (image/png, image/webp, image/jpeg) */
  mimeType?: string;
  /** Optional recommended aspect ratio matching the target section */
  recommendedAspect?: number;
  /** Optional label for the recommended aspect preset (e.g. "16:7 Section") */
  recommendedAspectLabel?: string;
  /** Optional section title displayed in the preview card */
  sectionLabel?: string;
  /** Called when the user confirms cropping with the generated File */
  onCropComplete: (croppedFile: File) => void | Promise<void>;
  /** Optional callback to upload the original uncropped image instead */
  onUseOriginal?: () => void | Promise<void>;
  /** Called when user cancels cropping */
  onCancel: () => void;
  /** Shows spinner & disables actions while uploading */
  isProcessing?: boolean;
  /** Label for the primary confirm button */
  confirmLabel?: string;
}

type DragHandle = "move" | "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

interface DragState {
  handle: DragHandle;
  startClientX: number;
  startClientY: number;
  startCrop: CropRect;
  containerWidth: number;
  containerHeight: number;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(Math.max(val, min), max);
}

/**
 * Computes a centered crop rectangle inside [0..1] x [0..1] matching targetAspect.
 */
function computeCenteredCrop(
  naturalWidth: number,
  naturalHeight: number,
  targetAspect: number | null,
): CropRect {
  if (!targetAspect || naturalWidth <= 0 || naturalHeight <= 0) {
    return { x: 0, y: 0, width: 1, height: 1 };
  }

  const imgAspect = naturalWidth / naturalHeight;
  if (imgAspect > targetAspect) {
    // Image is wider than target -> crop left & right
    const width = clamp(targetAspect / imgAspect, 0.05, 1);
    return { x: (1 - width) / 2, y: 0, width, height: 1 };
  } else {
    // Image is taller than target -> crop top & bottom
    const height = clamp(imgAspect / targetAspect, 0.05, 1);
    return { x: 0, y: (1 - height) / 2, width: 1, height };
  }
}

function getSafeOutputMime(inputMime?: string): string {
  if (inputMime === "image/png") return "image/png";
  if (inputMime === "image/webp") return "image/webp";
  return "image/jpeg";
}

function buildCroppedFileName(originalName: string, outputMime: string): string {
  const ext =
    outputMime === "image/png"
      ? ".png"
      : outputMime === "image/webp"
        ? ".webp"
        : ".jpg";
  const base = originalName.replace(/\.[^/.]+$/, "").trim() || "image";
  const cleanBase = base.endsWith("-cropped") ? base : `${base}-cropped`;
  return `${cleanBase}${ext}`;
}

export default function ImageCropper({
  imageSrc,
  fileName,
  mimeType,
  recommendedAspect,
  recommendedAspectLabel,
  sectionLabel,
  onCropComplete,
  onUseOriginal,
  onCancel,
  isProcessing = false,
  confirmLabel = "Crop & Upload",
}: ImageCropperProps) {
  const imageRef = useRef<HTMLImageElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const generatedUrlsRef = useRef<string[]>([]);

  const [workingSrc, setWorkingSrc] = useState<string>(imageSrc);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({
    w: 0,
    h: 0,
  });
  const [rotationCount, setRotationCount] = useState<number>(0);
  const [isRotating, setIsRotating] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Selected aspect ratio preset id ("section" | "free" | "original" | ...)
  const initialPresetId = recommendedAspect ? "section" : "free";
  const [selectedPresetId, setSelectedPresetId] =
    useState<string>(initialPresetId);

  const [crop, setCrop] = useState<CropRect>({
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  });

  // Note: Parent passes key={imageSrc} so switching images resets all crop state cleanly.

  // Revoke any rotated object URLs on unmount
  useEffect(() => {
    const urls = generatedUrlsRef.current;
    return () => {
      urls.forEach((u) => {
        try {
          URL.revokeObjectURL(u);
        } catch {}
      });
    };
  }, []);

  const presets = useMemo<AspectPreset[]>(() => {
    const list: AspectPreset[] = [];
    if (recommendedAspect && recommendedAspect > 0) {
      list.push({
        id: "section",
        label: recommendedAspectLabel || "Section Fit",
        ratio: recommendedAspect,
      });
    }
    list.push({ id: "free", label: "Free", ratio: null });
    if (naturalSize.w > 0 && naturalSize.h > 0) {
      list.push({
        id: "original",
        label: "Original",
        ratio: naturalSize.w / naturalSize.h,
      });
    }
    list.push(
      { id: "16:9", label: "16:9", ratio: 16 / 9 },
      { id: "4:3", label: "4:3", ratio: 4 / 3 },
      { id: "1:1", label: "1:1", ratio: 1 },
      { id: "4:5", label: "4:5", ratio: 4 / 5 },
      { id: "3:4", label: "3:4", ratio: 3 / 4 },
    );
    return list;
  }, [recommendedAspect, recommendedAspectLabel, naturalSize.w, naturalSize.h]);

  const activePreset = useMemo(
    () => presets.find((p) => p.id === selectedPresetId) || presets[0],
    [presets, selectedPresetId],
  );
  const activeAspect = activePreset?.ratio ?? null;

  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    setNaturalSize({ w, h });
    setLocalError(null);
    const ratio =
      selectedPresetId === "original" && w > 0 && h > 0 ? w / h : activeAspect;
    setCrop(computeCenteredCrop(w, h, ratio));
  };

  const handleSelectPreset = (preset: AspectPreset) => {
    setSelectedPresetId(preset.id);
    if (naturalSize.w > 0 && naturalSize.h > 0) {
      setCrop(computeCenteredCrop(naturalSize.w, naturalSize.h, preset.ratio));
    }
  };

  const handleResetCrop = () => {
    if (naturalSize.w > 0 && naturalSize.h > 0) {
      setCrop(computeCenteredCrop(naturalSize.w, naturalSize.h, activeAspect));
    } else {
      setCrop({ x: 0, y: 0, width: 1, height: 1 });
    }
  };

  const handleFullImage = () => {
    setSelectedPresetId("free");
    setCrop({ x: 0, y: 0, width: 1, height: 1 });
  };

  // Rotates the working image 90 degrees clockwise via canvas so cropper math stays pure 2D
  const handleRotate = async () => {
    const img = imageRef.current;
    if (!img || naturalSize.w <= 0 || naturalSize.h <= 0 || isRotating) return;

    setIsRotating(true);
    setLocalError(null);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalHeight;
      canvas.height = img.naturalWidth;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas context unavailable");

      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);

      const outputMime = getSafeOutputMime(mimeType);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("Failed to rotate image"))),
          outputMime,
          0.95,
        );
      });

      const nextUrl = URL.createObjectURL(blob);
      generatedUrlsRef.current.push(nextUrl);
      setRotationCount((c) => (c + 90) % 360);
      setWorkingSrc(nextUrl);
    } catch (err: unknown) {
      setLocalError(
        err instanceof Error ? err.message : "Could not rotate this image.",
      );
    } finally {
      setIsRotating(false);
    }
  };

  // Pointer drag start (mouse & touch unified)
  const startDrag = useCallback(
    (handle: DragHandle, e: React.PointerEvent<HTMLElement>) => {
      if (isProcessing || isExporting || isRotating) return;
      if (e.button !== 0 && e.pointerType === "mouse") return;
      const stage = stageRef.current;
      if (!stage) return;

      e.preventDefault();
      e.stopPropagation();

      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      e.currentTarget.setPointerCapture(e.pointerId);
      dragStateRef.current = {
        handle,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startCrop: { ...crop },
        containerWidth: rect.width,
        containerHeight: rect.height,
      };
    },
    [crop, isProcessing, isExporting, isRotating],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const ds = dragStateRef.current;
      if (!ds || naturalSize.w <= 0 || naturalSize.h <= 0) return;

      e.preventDefault();
      const dx = (e.clientX - ds.startClientX) / ds.containerWidth;
      const dy = (e.clientY - ds.startClientY) / ds.containerHeight;
      const s = ds.startCrop;

      if (ds.handle === "move") {
        setCrop({
          x: clamp(s.x + dx, 0, 1 - s.width),
          y: clamp(s.y + dy, 0, 1 - s.height),
          width: s.width,
          height: s.height,
        });
        return;
      }

      const minW = Math.min(0.85, 32 / ds.containerWidth);
      const minH = Math.min(0.85, 32 / ds.containerHeight);

      if (!activeAspect) {
        // Freeform resize
        let left = s.x;
        let right = s.x + s.width;
        let top = s.y;
        let bottom = s.y + s.height;

        if (ds.handle.includes("w")) {
          left = clamp(s.x + dx, 0, right - minW);
        }
        if (ds.handle.includes("e")) {
          right = clamp(s.x + s.width + dx, left + minW, 1);
        }
        if (ds.handle.includes("n")) {
          top = clamp(s.y + dy, 0, bottom - minH);
        }
        if (ds.handle.includes("s")) {
          bottom = clamp(s.y + s.height + dy, top + minH, 1);
        }

        setCrop({
          x: left,
          y: top,
          width: right - left,
          height: bottom - top,
        });
        return;
      }

      // Locked aspect ratio resize in normalized coordinates: width = k * height
      const imgAspect = naturalSize.w / naturalSize.h;
      const k = activeAspect / imgAspect;

      let x = s.x;
      let y = s.y;
      let w = s.width;
      let h = s.height;

      if (ds.handle === "se") {
        const ax = s.x;
        const ay = s.y;
        const maxW = Math.min(1 - ax, (1 - ay) * k);
        const minWForAspect = Math.min(Math.max(minW, minH * k), maxW);
        const delta = Math.abs(dx) >= Math.abs(dy * k) ? dx : dy * k;
        w = clamp(s.width + delta, minWForAspect, maxW);
        h = w / k;
        x = ax;
        y = ay;
      } else if (ds.handle === "sw") {
        const ax = s.x + s.width;
        const ay = s.y;
        const maxW = Math.min(ax, (1 - ay) * k);
        const minWForAspect = Math.min(Math.max(minW, minH * k), maxW);
        const delta = Math.abs(dx) >= Math.abs(dy * k) ? -dx : dy * k;
        w = clamp(s.width + delta, minWForAspect, maxW);
        h = w / k;
        x = ax - w;
        y = ay;
      } else if (ds.handle === "ne") {
        const ax = s.x;
        const ay = s.y + s.height;
        const maxW = Math.min(1 - ax, ay * k);
        const minWForAspect = Math.min(Math.max(minW, minH * k), maxW);
        const delta = Math.abs(dx) >= Math.abs(dy * k) ? dx : -dy * k;
        w = clamp(s.width + delta, minWForAspect, maxW);
        h = w / k;
        x = ax;
        y = ay - h;
      } else if (ds.handle === "nw") {
        const ax = s.x + s.width;
        const ay = s.y + s.height;
        const maxW = Math.min(ax, ay * k);
        const minWForAspect = Math.min(Math.max(minW, minH * k), maxW);
        const delta = Math.abs(dx) >= Math.abs(dy * k) ? -dx : -dy * k;
        w = clamp(s.width + delta, minWForAspect, maxW);
        h = w / k;
        x = ax - w;
        y = ay - h;
      } else if (ds.handle === "e") {
        const ax = s.x;
        const cy = s.y + s.height / 2;
        const maxH = 2 * Math.min(cy, 1 - cy);
        const maxW = Math.min(1 - ax, maxH * k);
        const minWForAspect = Math.min(Math.max(minW, minH * k), maxW);
        w = clamp(s.width + dx, minWForAspect, maxW);
        h = w / k;
        x = ax;
        y = cy - h / 2;
      } else if (ds.handle === "w") {
        const ax = s.x + s.width;
        const cy = s.y + s.height / 2;
        const maxH = 2 * Math.min(cy, 1 - cy);
        const maxW = Math.min(ax, maxH * k);
        const minWForAspect = Math.min(Math.max(minW, minH * k), maxW);
        w = clamp(s.width - dx, minWForAspect, maxW);
        h = w / k;
        x = ax - w;
        y = cy - h / 2;
      } else if (ds.handle === "s") {
        const ay = s.y;
        const cx = s.x + s.width / 2;
        const maxW = 2 * Math.min(cx, 1 - cx);
        const maxH = Math.min(1 - ay, maxW / k);
        const minHForAspect = Math.min(Math.max(minH, minW / k), maxH);
        h = clamp(s.height + dy, minHForAspect, maxH);
        w = h * k;
        x = cx - w / 2;
        y = ay;
      } else if (ds.handle === "n") {
        const ay = s.y + s.height;
        const cx = s.x + s.width / 2;
        const maxW = 2 * Math.min(cx, 1 - cx);
        const maxH = Math.min(ay, maxW / k);
        const minHForAspect = Math.min(Math.max(minH, minW / k), maxH);
        h = clamp(s.height - dy, minHForAspect, maxH);
        w = h * k;
        x = cx - w / 2;
        y = ay - h;
      }

      setCrop({ x, y, width: w, height: h });
    },
    [activeAspect, naturalSize.w, naturalSize.h],
  );

  const endDrag = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (dragStateRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
      dragStateRef.current = null;
    }
  }, []);

  // Pixel dimensions of current crop region
  const outputPx = useMemo(() => {
    if (naturalSize.w <= 0 || naturalSize.h <= 0) {
      return { sx: 0, sy: 0, sw: 0, sh: 0 };
    }
    const sx = clamp(Math.round(crop.x * naturalSize.w), 0, naturalSize.w - 1);
    const sy = clamp(Math.round(crop.y * naturalSize.h), 0, naturalSize.h - 1);
    const sw = clamp(Math.round(crop.width * naturalSize.w), 1, naturalSize.w - sx);
    const sh = clamp(Math.round(crop.height * naturalSize.h), 1, naturalSize.h - sy);
    return { sx, sy, sw, sh };
  }, [crop, naturalSize]);

  // Explicit pixel dimensions for live preview frame so flex containers never distort it
  const previewFrameSize = useMemo(() => {
    const MAX_W = 240;
    const MAX_H = 180;
    if (outputPx.sw <= 0 || outputPx.sh <= 0) {
      return { width: 200, height: 140 };
    }
    const ratio = outputPx.sw / outputPx.sh;
    let w = MAX_W;
    let h = w / ratio;
    if (h > MAX_H) {
      h = MAX_H;
      w = h * ratio;
    }
    return { width: Math.round(w), height: Math.round(h) };
  }, [outputPx.sw, outputPx.sh]);

  const handleConfirmCrop = async () => {
    const img = imageRef.current;
    if (!img || outputPx.sw <= 0 || outputPx.sh <= 0) return;

    setIsExporting(true);
    setLocalError(null);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = outputPx.sw;
      canvas.height = outputPx.sh;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Unable to initialize canvas for cropping.");

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(
        img,
        outputPx.sx,
        outputPx.sy,
        outputPx.sw,
        outputPx.sh,
        0,
        0,
        outputPx.sw,
        outputPx.sh,
      );

      const outputMime = getSafeOutputMime(mimeType);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("Failed to export cropped image."))),
          outputMime,
          outputMime === "image/png" ? undefined : 0.92,
        );
      });

      const croppedFile = new File(
        [blob],
        buildCroppedFileName(fileName, outputMime),
        { type: outputMime },
      );

      await onCropComplete(croppedFile);
    } catch (err: unknown) {
      console.error("Crop export failed:", err);
      setLocalError(
        err instanceof Error
          ? err.message
          : "Failed to crop image. If this is an external URL, upload the file directly.",
      );
    } finally {
      setIsExporting(false);
    }
  };

  const busy = isProcessing || isExporting || isRotating;

  return (
    <div className="space-y-4 font-sans select-none">
      {/* Header Toolbar: Aspect Ratio Presets & Rotate/Reset */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-neutral-200">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500 mr-1 flex items-center gap-1">
            <Crop size={12} /> Ratio
          </span>
          {presets.map((preset) => {
            const active = selectedPresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={busy}
                onClick={() => handleSelectPreset(preset)}
                className={`text-[11px] font-medium px-2.5 py-1 rounded-md border transition-colors cursor-pointer disabled:opacity-50 ${
                  active
                    ? "bg-neutral-900 text-white border-neutral-900 shadow-sm"
                    : "bg-white text-neutral-700 border-neutral-200 hover:bg-neutral-100"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={busy || naturalSize.w <= 0}
            onClick={handleRotate}
            title="Rotate 90° clockwise"
            className="text-[11px] font-medium px-2.5 py-1 rounded-md border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-100 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
          >
            {isRotating ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <RotateCw size={12} />
            )}
            <span>Rotate</span>
          </button>
          <button
            type="button"
            disabled={busy || naturalSize.w <= 0}
            onClick={handleFullImage}
            title="Select entire image (freeform)"
            className="text-[11px] font-medium px-2.5 py-1 rounded-md border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-100 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Maximize2 size={12} />
            <span>Full</span>
          </button>
          <button
            type="button"
            disabled={busy || naturalSize.w <= 0}
            onClick={handleResetCrop}
            title="Reset crop selection"
            className="text-[11px] font-medium px-2.5 py-1 rounded-md border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-100 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RotateCcw size={12} />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {/* Main Workspace: Interactive Crop Stage + Live Preview Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Crop Canvas Area */}
        <div className="lg:col-span-8 flex flex-col gap-2">
          <div className="relative w-full min-h-[260px] max-h-[55vh] rounded-xl bg-neutral-950 border border-neutral-800 flex items-center justify-center p-4 overflow-hidden">
            {/* Image + Overlay Wrapper sized exactly to the rendered image */}
            <div
              ref={stageRef}
              className="relative inline-block max-w-full max-h-[calc(55vh-2rem)] leading-none touch-none"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                ref={imageRef}
                src={workingSrc}
                alt="Image to crop"
                crossOrigin="anonymous"
                draggable={false}
                onLoad={handleImageLoad}
                onError={() =>
                  setLocalError(
                    "Unable to load image for cropping. Please select a local image file.",
                  )
                }
                className="block max-w-full max-h-[calc(55vh-2rem)] w-auto h-auto select-none pointer-events-none"
              />

              {/* Interactive Crop Overlay (shown once natural image size is known) */}
              {naturalSize.w > 0 && naturalSize.h > 0 && (
                <div
                  role="application"
                  aria-label="Crop selection area"
                  onPointerDown={(e) => startDrag("move", e)}
                  onPointerMove={handlePointerMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  style={{
                    left: `${crop.x * 100}%`,
                    top: `${crop.y * 100}%`,
                    width: `${crop.width * 100}%`,
                    height: `${crop.height * 100}%`,
                    boxShadow: "0 0 0 9999px rgba(0, 0, 0, 0.62)",
                  }}
                  className="absolute border-2 border-white cursor-move touch-none z-10"
                >
                  {/* Rule of thirds grid */}
                  <div className="absolute inset-0 pointer-events-none">
                    <div className="absolute left-1/3 top-0 bottom-0 w-px bg-white/40" />
                    <div className="absolute left-2/3 top-0 bottom-0 w-px bg-white/40" />
                    <div className="absolute top-1/3 left-0 right-0 h-px bg-white/40" />
                    <div className="absolute top-2/3 left-0 right-0 h-px bg-white/40" />
                  </div>

                  {/* Output dimension badge inside crop box */}
                  <div className="absolute bottom-2 right-2 bg-black/75 text-white text-[10px] font-mono px-1.5 py-0.5 rounded pointer-events-none">
                    {outputPx.sw} × {outputPx.sh}
                  </div>

                  {/* Corner Handles */}
                  <div
                    onPointerDown={(e) => startDrag("nw", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    className="absolute -top-2 -left-2 w-4 h-4 bg-white border-2 border-neutral-900 rounded-sm shadow cursor-nwse-resize touch-none"
                  />
                  <div
                    onPointerDown={(e) => startDrag("ne", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    className="absolute -top-2 -right-2 w-4 h-4 bg-white border-2 border-neutral-900 rounded-sm shadow cursor-nesw-resize touch-none"
                  />
                  <div
                    onPointerDown={(e) => startDrag("sw", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    className="absolute -bottom-2 -left-2 w-4 h-4 bg-white border-2 border-neutral-900 rounded-sm shadow cursor-nesw-resize touch-none"
                  />
                  <div
                    onPointerDown={(e) => startDrag("se", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    className="absolute -bottom-2 -right-2 w-4 h-4 bg-white border-2 border-neutral-900 rounded-sm shadow cursor-nwse-resize touch-none"
                  />

                  {/* Edge Handles */}
                  <div
                    onPointerDown={(e) => startDrag("n", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    className="absolute -top-1.5 left-1/2 -translate-x-1/2 w-7 h-2.5 bg-white border border-neutral-900 rounded-full shadow cursor-ns-resize touch-none"
                  />
                  <div
                    onPointerDown={(e) => startDrag("s", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-7 h-2.5 bg-white border border-neutral-900 rounded-full shadow cursor-ns-resize touch-none"
                  />
                  <div
                    onPointerDown={(e) => startDrag("w", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    className="absolute -left-1.5 top-1/2 -translate-y-1/2 w-2.5 h-7 bg-white border border-neutral-900 rounded-full shadow cursor-ew-resize touch-none"
                  />
                  <div
                    onPointerDown={(e) => startDrag("e", e)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    className="absolute -right-1.5 top-1/2 -translate-y-1/2 w-2.5 h-7 bg-white border border-neutral-900 rounded-full shadow cursor-ew-resize touch-none"
                  />
                </div>
              )}
            </div>
          </div>
          <p className="text-[11px] text-neutral-500">
            Drag inside the box to reposition, or drag any corner / edge handle to resize your crop.
          </p>
        </div>

        {/* Right: Live Cropped Preview & Image Info */}
        <div className="lg:col-span-4 space-y-3">
          <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-700 flex items-center gap-1.5">
                <Eye size={13} /> Live Preview
              </span>
              {sectionLabel && (
                <span className="text-[10px] font-mono text-neutral-500 truncate max-w-[140px]">
                  {sectionLabel}
                </span>
              )}
            </div>

            {/* Exact-aspect Live Preview Frame */}
            <div className="w-full h-[200px] bg-neutral-200/70 rounded-lg border border-neutral-200 flex items-center justify-center p-2 overflow-hidden">
              {naturalSize.w > 0 && naturalSize.h > 0 ? (
                <div
                  className="relative overflow-hidden rounded shadow-sm bg-white border border-neutral-300"
                  style={{
                    width: `${previewFrameSize.width}px`,
                    height: `${previewFrameSize.height}px`,
                  }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={workingSrc}
                    alt="Cropped output preview"
                    draggable={false}
                    className="absolute max-w-none max-h-none select-none pointer-events-none"
                    style={{
                      width: `${(1 / crop.width) * 100}%`,
                      height: `${(1 / crop.height) * 100}%`,
                      left: `${-(crop.x / crop.width) * 100}%`,
                      top: `${-(crop.y / crop.height) * 100}%`,
                    }}
                  />
                </div>
              ) : (
                <Loader2 size={20} className="animate-spin text-neutral-500" />
              )}
            </div>

            {/* Dimensions Summary */}
            <div className="space-y-1.5 text-[11px] border-t border-neutral-200 pt-2.5">
              <div className="flex items-center justify-between">
                <span className="text-neutral-500">Original</span>
                <span className="font-mono text-neutral-800">
                  {naturalSize.w > 0
                    ? `${naturalSize.w} × ${naturalSize.h} px`
                    : "Loading..."}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-neutral-500">Cropped Output</span>
                <span className="font-mono font-semibold text-neutral-900">
                  {outputPx.sw > 0
                    ? `${outputPx.sw} × ${outputPx.sh} px`
                    : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-neutral-500">Aspect Ratio</span>
                <span className="font-mono text-neutral-800">
                  {activePreset?.label || "Free"}
                  {rotationCount > 0 ? ` · ${rotationCount}°` : ""}
                </span>
              </div>
            </div>
          </div>

          {recommendedAspect && (
            <p className="text-[11px] text-neutral-500 leading-relaxed px-1">
              Tip: Use <strong>{recommendedAspectLabel || "Section Fit"}</strong> so your image matches this section cleanly without awkward auto-cropping on the live page, or choose <strong>Free</strong> to crop as you like.
            </p>
          )}
        </div>
      </div>

      {/* Local Error Message */}
      {localError && (
        <div className="flex items-center gap-2 text-xs text-red-700 bg-red-50 border border-red-200 px-3 py-2 rounded-md">
          <AlertCircle size={14} className="shrink-0" />
          <span>{localError}</span>
        </div>
      )}

      {/* Footer Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-neutral-200">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="flex items-center gap-1.5 text-xs font-medium text-neutral-600 hover:text-neutral-900 px-3.5 py-2 rounded-lg border border-neutral-200 hover:bg-neutral-100 transition-colors cursor-pointer disabled:opacity-50"
        >
          <X size={14} /> Cancel
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {onUseOriginal && (
            <button
              type="button"
              onClick={onUseOriginal}
              disabled={busy}
              className="flex items-center gap-1.5 text-xs font-medium text-neutral-800 bg-neutral-100 hover:bg-neutral-200 px-3.5 py-2 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              <Upload size={13} />
              <span>Upload Original</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleConfirmCrop}
            disabled={busy || naturalSize.w <= 0}
            className="flex items-center gap-1.5 text-xs font-semibold text-white bg-neutral-900 hover:bg-neutral-800 px-4 py-2 rounded-lg shadow-sm transition-all cursor-pointer disabled:opacity-50"
          >
            {isProcessing || isExporting ? (
              <>
                <Loader2 size={14} className="animate-spin" />
                <span>{isExporting ? "Cropping..." : "Uploading..."}</span>
              </>
            ) : (
              <>
                <Check size={14} />
                <span>{confirmLabel}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
