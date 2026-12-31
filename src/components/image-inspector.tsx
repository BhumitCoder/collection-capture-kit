import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  ArrowDownToLine,
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FileImage,
  FileText,
  Flame,
  FolderArchive,
  Globe,
  History,
  LoaderCircle,
  LockKeyhole,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import { FolderNameModal, type FolderNameConfirmPayload } from "@/components/folder-name-modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChunkedZipWriter } from "@/lib/chunked-zip";
import { recordExportJob } from "@/lib/export-jobs";
import {
  exportChunkedPart,
  pickLocalParentDirectory,
  type LocalDirectoryHandle,
} from "@/lib/folder-download";
import {
  analyzeImage,
  computeDHashDistance,
  createMetadataFreeCopy,
  downloadImage,
  fetchImageForInspection,
  formatBytes,
  metadataFreeFilename,
  type HttpMediaProvenance,
  type ImageAuditReport,
  type ImageOutputFormat,
} from "@/lib/image-forensics";
import {
  downloadBatchImagePdfReport,
  downloadImageJsonReport,
  downloadImagePdfReport,
} from "@/lib/pdf-report";
import {
  createCurrentZipDate,
  downloadArchive,
  fetchProductDetail,
  getProductAssets,
  sanitizeDownloadFolderName,
} from "@/lib/shopify-storefront";
import { stripVideoContainerMetadata } from "@/lib/video-forensics";

type CleanVerification = {
  tagsBefore: number;
  tagsAfter: number;
  sizeBefore: string;
  sizeAfter: string;
  cleanSha256: string;
  cleanFormat: string;
};

type InspectedImage = {
  id: string;
  file: Blob;
  filename: string;
  lastModified?: number;
  previewUrl: string;
  sourceLabel: string;
  sourceUrl?: string;
  httpProvenance?: HttpMediaProvenance;
  report?: ImageAuditReport;
  error?: string;
  cleanError?: string;
  cleaning?: boolean;
  verifying?: boolean;
  verification?: CleanVerification;
  pdfGenerating?: boolean;
  pdfError?: string;
};

type SavedAuditHistoryItem = {
  id: string;
  savedAt: string;
  report: Omit<ImageAuditReport, "thumbnail">;
};

export type ImageInspectorProps = {
  initialUrl?: string | undefined;
  initialName?: string | undefined;
  initialStore?: string | undefined;
  initialProductHandle?: string | undefined;
};

const IMAGE_EXTENSION_PATTERN = /\.(jpe?g|png|webp|gif|avif|bmp|tiff?|svg|heic|heif)$/i;
const VIDEO_EXTENSION_PATTERN = /\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i;
const INSPECTION_HISTORY_STORAGE_KEY = "studio-vault-inspection-history";
const MAX_SAVED_HISTORY = 20;

function isLikelyImageFile(file: File): boolean {
  if (file.type.startsWith("image/") || file.type.startsWith("video/")) return true;
  if (
    !file.type &&
    (IMAGE_EXTENSION_PATTERN.test(file.name) || VIDEO_EXTENSION_PATTERN.test(file.name))
  ) {
    return true;
  }
  return false;
}

function releaseEntry(entry: InspectedImage) {
  URL.revokeObjectURL(entry.previewUrl);
  if (entry.report?.thumbnail) URL.revokeObjectURL(entry.report.thumbnail);
}

function loadAuditHistory(): SavedAuditHistoryItem[] {
  try {
    const raw = window.localStorage.getItem(INSPECTION_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as SavedAuditHistoryItem[]) : [];
  } catch {
    return [];
  }
}

function persistAuditHistory(items: SavedAuditHistoryItem[]): void {
  try {
    window.localStorage.setItem(INSPECTION_HISTORY_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Keep inspector working when browser storage quota is unavailable.
  }
}

function matchesDeepQuery(entry: InspectedImage, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (entry.filename.toLowerCase().includes(q)) return true;
  if (entry.sourceLabel.toLowerCase().includes(q)) return true;
  if (entry.sourceUrl?.toLowerCase().includes(q)) return true;
  const r = entry.report;
  if (!r) return false;
  if (
    r.format.toLowerCase().includes(q) ||
    r.dimensions.toLowerCase().includes(q) ||
    r.cryptographicHash.toLowerCase().includes(q) ||
    r.perceptualHash.toLowerCase().includes(q) ||
    r.encoding.toLowerCase().includes(q)
  ) {
    return true;
  }
  if (r.colors.palette.some((c) => c.hex.toLowerCase().includes(q))) return true;
  if (
    r.historyTimeline.some(
      (evt) =>
        evt.action.toLowerCase().includes(q) ||
        (evt.software ?? "").toLowerCase().includes(q) ||
        (evt.details ?? "").toLowerCase().includes(q),
    )
  ) {
    return true;
  }
  return r.allTags.some(
    (tag) =>
      tag.key.toLowerCase().includes(q) ||
      tag.value.toLowerCase().includes(q) ||
      tag.category.toLowerCase().includes(q),
  );
}

export function ImageInspector({
  initialUrl,
  initialName,
  initialStore,
  initialProductHandle,
}: ImageInspectorProps) {
  const [images, setImages] = useState<InspectedImage[]>([]);
  const [analyzingCount, setAnalyzingCount] = useState(0);
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [batchPdfLoading, setBatchPdfLoading] = useState(false);
  const [batchZipProgress, setBatchZipProgress] = useState<{
    done: number;
    pending: number;
    total: number;
    percent: number;
  } | null>(null);
  const [startingPrefix, setStartingPrefix] = useState("");
  const [cleanFormat, setCleanFormat] = useState<ImageOutputFormat>("original");
  const [globalSearch, setGlobalSearch] = useState("");
  const [urlInput, setUrlInput] = useState(initialUrl ?? "");
  const [isDragging, setIsDragging] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [fetchStatus, setFetchStatus] = useState("");
  const [expandedTagsById, setExpandedTagsById] = useState<Record<string, boolean>>({});
  const [tagFilterById, setTagFilterById] = useState<Record<string, string>>({});
  const [copiedKey, setCopiedKey] = useState("");
  const [auditHistory, setAuditHistory] = useState<SavedAuditHistoryItem[]>(() =>
    typeof window !== "undefined" ? loadAuditHistory() : [],
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareIds, setCompareIds] = useState<[string, string]>(["", ""]);
  const [folderModalOpen, setFolderModalOpen] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const imagesRef = useRef(images);
  const activeIdsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const dragDepthRef = useRef(0);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const autoLoadedKeyRef = useRef("");

  imagesRef.current = images;
  const analyzing = analyzingCount > 0;

  useEffect(() => {
    mountedRef.current = true;
    const activeIds = activeIdsRef.current;
    return () => {
      mountedRef.current = false;
      activeIds.clear();
      fetchAbortRef.current?.abort();
      imagesRef.current.forEach(releaseEntry);
    };
  }, []);

  const recordHistoryReport = useCallback((report: ImageAuditReport) => {
    const cleanSignal = report.signalForensics ? { ...report.signalForensics } : undefined;
    if (cleanSignal) {
      Reflect.deleteProperty(cleanSignal, "elaHeatmapUrl");
      Reflect.deleteProperty(cleanSignal, "noiseMapUrl");
      Reflect.deleteProperty(cleanSignal, "lsbMapUrl");
    }
    const serializable: Omit<ImageAuditReport, "thumbnail"> = {
      ...report,
      ...(cleanSignal ? { signalForensics: cleanSignal } : {}),
    };
    Reflect.deleteProperty(serializable, "thumbnail");
    Reflect.deleteProperty(serializable, "filmstripFrames");
    const item: SavedAuditHistoryItem = {
      id: `${report.cryptographicHash}-${Date.now()}`,
      savedAt: new Date().toISOString(),
      report: serializable,
    };
    setAuditHistory((current) => {
      const deduped = current.filter(
        (existing) =>
          !(
            existing.report.cryptographicHash === report.cryptographicHash &&
            existing.report.filename === report.filename
          ),
      );
      const next = [item, ...deduped].slice(0, MAX_SAVED_HISTORY);
      persistAuditHistory(next);
      return next;
    });
  }, []);

  const runInspectionBatch = useCallback(
    async (
      items: Array<{
        blob: Blob;
        filename: string;
        lastModified?: number;
        sourceLabel: string;
        sourceUrl?: string;
        httpProvenance?: HttpMediaProvenance;
      }>,
    ) => {
      if (items.length === 0) return;

      const batch: InspectedImage[] = items.map((item, index) => ({
        id: `${item.filename}-${item.lastModified ?? 0}-${item.blob.size}-${Date.now()}-${index}`,
        file: item.blob,
        filename: item.filename,
        ...(item.lastModified !== undefined ? { lastModified: item.lastModified } : {}),
        previewUrl: URL.createObjectURL(item.blob),
        sourceLabel: item.sourceLabel,
        ...(item.sourceUrl ? { sourceUrl: item.sourceUrl } : {}),
        ...(item.httpProvenance ? { httpProvenance: item.httpProvenance } : {}),
      }));

      batch.forEach((entry) => activeIdsRef.current.add(entry.id));
      setImages((current) => [...current, ...batch]);
      setAnalyzingCount((count) => count + 1);

      try {
        for (const entry of batch) {
          if (!mountedRef.current || !activeIdsRef.current.has(entry.id)) continue;
          try {
            const report = await analyzeImage(entry.file, entry.filename, entry.lastModified, {
              sourceLabel: entry.sourceLabel,
              ...(entry.sourceUrl ? { sourceUrl: entry.sourceUrl } : {}),
              ...(entry.httpProvenance ? { httpProvenance: entry.httpProvenance } : {}),
            });
            if (!mountedRef.current || !activeIdsRef.current.has(entry.id)) {
              if (report.thumbnail) URL.revokeObjectURL(report.thumbnail);
              continue;
            }
            recordHistoryReport(report);
            setImages((current) =>
              current.map((item) => (item.id === entry.id ? { ...item, report } : item)),
            );
          } catch (cause) {
            if (!mountedRef.current || !activeIdsRef.current.has(entry.id)) continue;
            const message =
              cause instanceof Error ? cause.message : "This image could not be inspected.";
            setImages((current) =>
              current.map((item) => (item.id === entry.id ? { ...item, error: message } : item)),
            );
          }
        }
      } finally {
        if (mountedRef.current) {
          setAnalyzingCount((count) => Math.max(0, count - 1));
        }
      }
    },
    [recordHistoryReport],
  );

  const inspectFiles = async (fileList: FileList | File[] | null) => {
    const files = Array.from(fileList ?? []);
    const mediaFiles = files.filter(isLikelyImageFile);
    setUploadError(
      files.length > mediaFiles.length ? "Only image or video files can be inspected." : "",
    );
    setFetchStatus("");
    if (mediaFiles.length === 0) return;

    await runInspectionBatch(
      mediaFiles.map((file) => ({
        blob: file,
        filename: file.name,
        lastModified: file.lastModified,
        sourceLabel: "Local file on device",
      })),
    );
  };

  const inspectRemoteUrl = useCallback(
    async (rawUrl: string, overrideName?: string) => {
      const target = rawUrl.trim();
      if (!target) {
        setUploadError("Enter a public HTTPS image URL to fetch its details.");
        return;
      }

      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;

      setFetchingUrl(true);
      setUploadError("");
      setFetchStatus("Fetching image bytes & full A–Z metadata…");

      try {
        const fetched = await fetchImageForInspection(target, controller.signal);
        if (!mountedRef.current || controller.signal.aborted) return;
        setFetchStatus(
          fetched.fetchedViaProxy
            ? `Fetched ${overrideName || fetched.filename} via secure media proxy.`
            : `Fetched ${overrideName || fetched.filename}.`,
        );
        await runInspectionBatch([
          {
            blob: fetched.blob,
            filename: overrideName?.trim() || fetched.filename,
            sourceLabel: fetched.fetchedViaProxy ? "Fetched URL (via proxy)" : "Fetched URL",
            sourceUrl: fetched.resolvedUrl,
            ...(fetched.httpProvenance ? { httpProvenance: fetched.httpProvenance } : {}),
          },
        ]);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setFetchStatus("");
        setUploadError(
          cause instanceof Error ? cause.message : "Could not fetch image details from URL.",
        );
      } finally {
        if (mountedRef.current && fetchAbortRef.current === controller) {
          fetchAbortRef.current = null;
          setFetchingUrl(false);
        }
      }
    },
    [runInspectionBatch],
  );

  const inspectShopifyProduct = useCallback(
    async (storeOrigin: string, productHandle: string) => {
      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;

      setFetchingUrl(true);
      setUploadError("");
      setFetchStatus(`Fetching product gallery for ${productHandle}…`);

      try {
        const detail = await fetchProductDetail(storeOrigin, productHandle, controller.signal);
        if (controller.signal.aborted) return;
        const mediaAssets = getProductAssets(detail, storeOrigin).filter(
          (asset) => asset.kind === "image" || asset.kind === "video",
        );
        if (mediaAssets.length === 0) {
          throw new Error("No downloadable product images or videos were found for this item.");
        }

        const fetchedItems: Array<{
          blob: Blob;
          filename: string;
          sourceLabel: string;
          sourceUrl?: string;
        }> = [];

        for (const [index, asset] of mediaAssets.entries()) {
          if (controller.signal.aborted) return;
          setFetchStatus(`Fetching ${detail.title} · Asset ${index + 1} of ${mediaAssets.length}…`);
          try {
            const fetched = await fetchImageForInspection(asset.url, controller.signal);
            fetchedItems.push({
              blob: fetched.blob,
              filename: `${detail.handle}-${String(index + 1).padStart(2, "0")}.${fetched.filename.split(".").pop() ?? (asset.kind === "video" ? "mp4" : "jpg")}`,
              sourceLabel: `Shopify · ${detail.title}`,
              sourceUrl: fetched.resolvedUrl,
            });
          } catch {
            // Skip unreachable asset and continue with remaining gallery media.
          }
        }

        if (!mountedRef.current || controller.signal.aborted) return;
        if (fetchedItems.length === 0) {
          throw new Error("Could not fetch any images for this Shopify product.");
        }
        setFetchStatus(`Loaded ${fetchedItems.length} gallery image(s) for ${detail.title}.`);
        await runInspectionBatch(fetchedItems);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setFetchStatus("");
        setUploadError(
          cause instanceof Error ? cause.message : "Could not load Shopify product images.",
        );
      } finally {
        if (mountedRef.current && fetchAbortRef.current === controller) {
          fetchAbortRef.current = null;
          setFetchingUrl(false);
        }
      }
    },
    [runInspectionBatch],
  );

  useEffect(() => {
    const key = `${initialStore ?? ""}|${initialProductHandle ?? ""}|${initialUrl ?? ""}`;
    if (!key.replace(/\|/g, "") || autoLoadedKeyRef.current === key) return;
    autoLoadedKeyRef.current = key;

    if (initialStore && initialProductHandle) {
      void inspectShopifyProduct(initialStore, initialProductHandle);
    } else if (initialUrl) {
      setUrlInput(initialUrl);
      void inspectRemoteUrl(initialUrl, initialName);
    }
  }, [
    initialName,
    initialProductHandle,
    initialStore,
    initialUrl,
    inspectRemoteUrl,
    inspectShopifyProduct,
  ]);

  const clearImages = () => {
    activeIdsRef.current.clear();
    imagesRef.current.forEach(releaseEntry);
    setImages([]);
    setUploadError("");
    setFetchStatus("");
    if (inputRef.current) inputRef.current.value = "";
  };

  const removeImage = (entry: InspectedImage) => {
    activeIdsRef.current.delete(entry.id);
    releaseEntry(entry);
    setImages((current) => current.filter((item) => item.id !== entry.id));
  };

  const makeCleanCopy = async (entry: InspectedImage) => {
    setImages((current) =>
      current.map((item) =>
        item.id === entry.id ? { ...item, cleaning: true, cleanError: "" } : item,
      ),
    );
    try {
      const cleanCopy = await createMetadataFreeCopy(entry.file, entry.file.type, {
        outputFormat: cleanFormat,
      });
      if (!mountedRef.current) return;
      downloadImage(
        cleanCopy,
        metadataFreeFilename(entry.filename, cleanCopy.type || entry.file.type, startingPrefix),
      );
    } catch (cause) {
      if (!mountedRef.current) return;
      const message = cause instanceof Error ? cause.message : "A clean copy could not be created.";
      setImages((current) =>
        current.map((item) => (item.id === entry.id ? { ...item, cleanError: message } : item)),
      );
    } finally {
      if (mountedRef.current) {
        setImages((current) =>
          current.map((item) => (item.id === entry.id ? { ...item, cleaning: false } : item)),
        );
      }
    }
  };

  const verifyCleanCopy = async (entry: InspectedImage) => {
    if (!entry.report) return;
    setImages((current) =>
      current.map((item) =>
        item.id === entry.id ? { ...item, verifying: true, cleanError: "" } : item,
      ),
    );
    try {
      const cleanCopy = await createMetadataFreeCopy(entry.file, entry.file.type, {
        outputFormat: cleanFormat,
      });
      const cleanReport = await analyzeImage(
        cleanCopy,
        metadataFreeFilename(entry.filename, cleanCopy.type || entry.file.type, startingPrefix),
        Date.now(),
        { sourceLabel: "Verified clean copy" },
      );
      if (cleanReport.thumbnail) URL.revokeObjectURL(cleanReport.thumbnail);
      if (!mountedRef.current) return;
      setImages((current) =>
        current.map((item) =>
          item.id === entry.id
            ? {
                ...item,
                verification: {
                  tagsBefore: entry.report?.totalTagsCount ?? 0,
                  tagsAfter: cleanReport.totalTagsCount,
                  sizeBefore: entry.report?.fileSize ?? formatBytes(entry.file.size),
                  sizeAfter: cleanReport.fileSize,
                  cleanSha256: cleanReport.cryptographicHash,
                  cleanFormat: cleanReport.format,
                },
              }
            : item,
        ),
      );
    } catch (cause) {
      if (!mountedRef.current) return;
      const message =
        cause instanceof Error ? cause.message : "Could not verify the clean image copy.";
      setImages((current) =>
        current.map((item) => (item.id === entry.id ? { ...item, cleanError: message } : item)),
      );
    } finally {
      if (mountedRef.current) {
        setImages((current) =>
          current.map((item) => (item.id === entry.id ? { ...item, verifying: false } : item)),
        );
      }
    }
  };

  const downloadEntryPdf = async (entry: InspectedImage) => {
    if (!entry.report) return;
    setImages((current) =>
      current.map((item) =>
        item.id === entry.id ? { ...item, pdfGenerating: true, pdfError: "" } : item,
      ),
    );
    try {
      await downloadImagePdfReport(entry.report, entry.previewUrl);
      recordExportJob({
        action: "A–Z Audit PDF",
        target: entry.filename,
        status: "succeeded",
        done: 1,
        failed: 0,
        total: 1,
      });
    } catch (cause) {
      if (!mountedRef.current) return;
      setImages((current) =>
        current.map((item) =>
          item.id === entry.id
            ? {
                ...item,
                pdfError: cause instanceof Error ? cause.message : "Could not generate PDF report.",
              }
            : item,
        ),
      );
    } finally {
      if (mountedRef.current) {
        setImages((current) =>
          current.map((item) => (item.id === entry.id ? { ...item, pdfGenerating: false } : item)),
        );
      }
    }
  };

  const completedEntries = useMemo(
    () =>
      images.filter((item): item is InspectedImage & { report: ImageAuditReport } =>
        Boolean(item.report),
      ),
    [images],
  );

  const visibleImages = useMemo(
    () => images.filter((entry) => matchesDeepQuery(entry, globalSearch)),
    [globalSearch, images],
  );

  useEffect(() => {
    if (completedEntries.length >= 2) {
      setCompareIds(([first, second]) => [
        completedEntries.some((item) => item.id === first)
          ? first
          : (completedEntries[0]?.id ?? ""),
        completedEntries.some((item) => item.id === second)
          ? second
          : (completedEntries[1]?.id ?? ""),
      ]);
    }
  }, [completedEntries]);

  const comparePair = useMemo(() => {
    const left = completedEntries.find((item) => item.id === compareIds[0]);
    const right = completedEntries.find((item) => item.id === compareIds[1]);
    if (!left || !right) return null;
    const distance = computeDHashDistance(left.report.perceptualHash, right.report.perceptualHash);
    return {
      left,
      right,
      exactShaMatch: left.report.cryptographicHash === right.report.cryptographicHash,
      dHashDistance: distance,
      similarityPct: distance !== null ? Math.round(((64 - distance) / 64) * 100) : null,
    };
  }, [compareIds, completedEntries]);

  const downloadAllPdf = async () => {
    if (completedEntries.length === 0 || batchPdfLoading) return;
    setBatchPdfLoading(true);
    try {
      await downloadBatchImagePdfReport(
        completedEntries.map((entry) => ({ report: entry.report, previewUrl: entry.previewUrl })),
      );
      recordExportJob({
        action: "Batch A–Z Audit PDF",
        target: `${completedEntries.length} images`,
        status: "succeeded",
        done: completedEntries.length,
        failed: 0,
        total: completedEntries.length,
      });
    } finally {
      if (mountedRef.current) setBatchPdfLoading(false);
    }
  };

  const downloadAllCleanZip = async ({
    folderName,
    saveDirectToFolder,
  }: FolderNameConfirmPayload) => {
    if (completedEntries.length === 0 || batchZipProgress) return;
    let pickedDir: LocalDirectoryHandle | null = null;
    if (saveDirectToFolder) {
      try {
        pickedDir = await pickLocalParentDirectory();
      } catch (cause) {
        setFetchStatus(cause instanceof Error ? cause.message : "Could not open PC folder picker.");
        return;
      }
      if (!pickedDir) return;
    }

    setFolderModalOpen(false);
    const safeFolder = sanitizeDownloadFolderName(folderName, "studio-vault-clean");
    const total = completedEntries.length;
    setBatchZipProgress({ done: 0, pending: total, total, percent: 0 });
    try {
      const partNames: string[] = [];
      let totalDirFiles = 0;
      let done = 0;
      let failed = 0;

      const writer = new ChunkedZipWriter({
        baseZipName: safeFolder,
        neutralizeTimestamps: true,
        emptyComment: true,
        onPartReady: async (part) => {
          partNames.push(part.filename);
          const written = await exportChunkedPart(part, safeFolder, pickedDir);
          totalDirFiles += written.filesWritten;
        },
        onArchiveProgress: (pct) => {
          if (mountedRef.current) {
            setBatchZipProgress({
              done,
              pending: Math.max(0, total - done - failed),
              total,
              percent: 90 + Math.round(pct * 0.1),
            });
          }
        },
      });
      const usedNames = new Set<string>();

      for (const entry of completedEntries) {
        try {
          const isVideoEntry =
            VIDEO_EXTENSION_PATTERN.test(entry.filename) ||
            entry.file.type.toLowerCase().startsWith("video/");
          let outBytes: Uint8Array;
          let outName: string;

          if (isVideoEntry) {
            const rawBuf = await entry.file.arrayBuffer();
            outBytes = stripVideoContainerMetadata(new Uint8Array(rawBuf), entry.file.type);
            outName = metadataFreeFilename(
              entry.filename,
              entry.file.type || "video/mp4",
              startingPrefix,
            );
          } else {
            const cleanCopy = await createMetadataFreeCopy(entry.file, entry.file.type, {
              outputFormat: cleanFormat,
            });
            outName = metadataFreeFilename(
              entry.filename,
              cleanCopy.type || entry.file.type,
              startingPrefix,
            );
            outBytes = new Uint8Array(await cleanCopy.arrayBuffer());
          }

          if (usedNames.has(outName)) {
            const dotIdx = outName.lastIndexOf(".");
            const base = dotIdx > 0 ? outName.slice(0, dotIdx) : outName;
            const ext = dotIdx > 0 ? outName.slice(dotIdx) : "";
            let n = 2;
            while (usedNames.has(`${base}-${String(n).padStart(2, "0")}${ext}`)) n += 1;
            outName = `${base}-${String(n).padStart(2, "0")}${ext}`;
          }
          usedNames.add(outName);
          await writer.addFile(`${safeFolder}/${outName}`, outBytes);
          done += 1;
        } catch {
          failed += 1;
        }
        const pending = Math.max(0, total - done - failed);
        const percent = Math.min(90, Math.round(((done + failed) / total) * 90));
        if (mountedRef.current) {
          setBatchZipProgress({ done, pending, total, percent });
        }
      }

      const finalized = await writer.finalize();
      const targetNote = pickedDir
        ? `${pickedDir.name}/${safeFolder}/ (${totalDirFiles} files)`
        : partNames.length > 1
          ? `${partNames.length} ZIP parts (${partNames[0]} … ${partNames[partNames.length - 1]})`
          : partNames[0] || `${safeFolder}.zip`;
      if (pickedDir || partNames.length > 1) {
        setFetchStatus(`Exported ${done} clean files into ${targetNote}`);
      }
      recordExportJob({
        action:
          finalized.partCount > 1
            ? `Batch Clean Media (${finalized.partCount} parts)`
            : "Batch Clean Media ZIP",
        target: targetNote,
        status: failed > 0 ? "partial" : "succeeded",
        done,
        failed,
        total,
        bytesLabel: formatBytes(finalized.totalBytes),
      });
    } finally {
      if (mountedRef.current) setBatchZipProgress(null);
    }
  };

  const copyText = (key: string, value: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        if (mountedRef.current) setCopiedKey("");
      }, 1500);
    }
  };

  const clearAuditHistory = () => {
    setAuditHistory([]);
    persistAuditHistory([]);
  };

  const similarityMatchesById = useMemo(() => {
    const matches = new Map<string, string[]>();
    for (let i = 0; i < completedEntries.length; i += 1) {
      const current = completedEntries[i];
      if (!current) continue;
      const notes: string[] = [];
      for (let j = 0; j < completedEntries.length; j += 1) {
        if (i === j) continue;
        const other = completedEntries[j];
        if (!other) continue;
        if (current.report.cryptographicHash === other.report.cryptographicHash) {
          notes.push(`Exact duplicate of ${other.filename}`);
        } else {
          const dist = computeDHashDistance(
            current.report.perceptualHash,
            other.report.perceptualHash,
          );
          if (dist !== null && dist <= 8) {
            notes.push(`Visually similar to ${other.filename} (dHash distance ${dist}/64)`);
          }
        }
      }
      if (notes.length > 0) matches.set(current.id, notes);
    }
    return matches;
  }, [completedEntries]);

  const totalTagsAudited = useMemo(
    () => completedEntries.reduce((sum, item) => sum + item.report.totalTagsCount, 0),
    [completedEntries],
  );
  const totalHistoryEvents = useMemo(
    () => completedEntries.reduce((sum, item) => sum + item.report.historyTimeline.length, 0),
    [completedEntries],
  );

  return (
    <main
      className={`dashboard-page ${isDragging ? "is-dragging" : ""}`}
      onDragEnter={(event) => {
        event.preventDefault();
        dragDepthRef.current += 1;
        setIsDragging(true);
      }}
      onDragOver={(event) => {
        event.preventDefault();
      }}
      onDragLeave={(event) => {
        event.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setIsDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        dragDepthRef.current = 0;
        setIsDragging(false);
        void inspectFiles(event.dataTransfer.files);
      }}
    >
      <div className="dashboard-page-head">
        <div>
          <h1>Image &amp; video details · clean copies</h1>
          <p>
            Fetch an image or video URL or drop local files to inspect full A–Z EXIF, XMP, DQT
            quality, QuickTime/MP4 atoms, editing history, color profiles, and export clean copies
            or PDF reports.
          </p>
        </div>
        <div className="dashboard-head-actions">
          <input
            ref={inputRef}
            className="sr-only"
            type="file"
            accept="image/*,video/*,.mp4,.mov,.m4v,.webm,.mkv,.avi,.3gp"
            multiple
            aria-label="Choose images or videos to inspect"
            onChange={(event) => {
              void inspectFiles(event.currentTarget.files);
              event.currentTarget.value = "";
            }}
          />
          <Button onClick={() => inputRef.current?.click()}>
            {analyzing ? <LoaderCircle className="animate-spin" /> : <Upload />} Add photos / videos
          </Button>
          {completedEntries.length > 1 && (
            <>
              <Button
                variant="outline"
                onClick={() => void downloadAllPdf()}
                disabled={batchPdfLoading}
              >
                {batchPdfLoading ? <LoaderCircle className="animate-spin" /> : <FileText />} Export
                all PDF
              </Button>
              <Button
                variant="outline"
                onClick={() => setFolderModalOpen(true)}
                disabled={Boolean(batchZipProgress)}
              >
                {batchZipProgress ? <LoaderCircle className="animate-spin" /> : <FolderArchive />}
                {batchZipProgress ? `Packing ${batchZipProgress.percent}%` : "Clean All ZIP"}
              </Button>
              <Button
                variant={compareOpen ? "secondary" : "outline"}
                onClick={() => setCompareOpen((v) => !v)}
              >
                <ArrowLeftRight /> Compare
              </Button>
            </>
          )}
          <Button
            variant={historyOpen ? "secondary" : "outline"}
            onClick={() => setHistoryOpen((open) => !open)}
          >
            <History /> History ({auditHistory.length})
          </Button>
          <Button variant="outline" onClick={clearImages} disabled={images.length === 0}>
            <Trash2 /> Clear all
          </Button>
        </div>
      </div>

      {/* KPI Metric Strip */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">
            <span className="kpi-dot kpi-dot-slate" />
            <span>Loaded Images</span>
          </div>
          <div className="kpi-value">{images.length}</div>
          <div className="kpi-bar">
            <span style={{ width: images.length > 0 ? "100%" : "0%" }} />
          </div>
          <div className="kpi-foot">{completedEntries.length} audited</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">
            <span className="kpi-dot kpi-dot-blue" />
            <span>A–Z Tags Found</span>
          </div>
          <div className="kpi-value kpi-value-blue">{totalTagsAudited}</div>
          <div className="kpi-bar kpi-bar-blue">
            <span style={{ width: totalTagsAudited > 0 ? "100%" : "0%" }} />
          </div>
          <div className="kpi-foot">EXIF, XMP, IPTC, ICC &amp; binary</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">
            <span className="kpi-dot kpi-dot-amber" />
            <span>History Events</span>
          </div>
          <div className="kpi-value kpi-value-amber">{totalHistoryEvents}</div>
          <div className="kpi-bar kpi-bar-amber">
            <span style={{ width: totalHistoryEvents > 0 ? "100%" : "0%" }} />
          </div>
          <div className="kpi-foot">Embedded XMP / Photoshop steps</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">
            <span className="kpi-dot kpi-dot-green" />
            <span>Clean Export Queue</span>
          </div>
          <div className="kpi-value kpi-value-green">
            {batchZipProgress ? `${batchZipProgress.percent}%` : `${auditHistory.length}`}
          </div>
          <div className="kpi-bar kpi-bar-green">
            <span
              style={{
                width: batchZipProgress
                  ? `${batchZipProgress.percent}%`
                  : auditHistory.length > 0
                    ? "100%"
                    : "0%",
              }}
            />
          </div>
          <div className="kpi-foot">
            {batchZipProgress
              ? `${batchZipProgress.done} done · ${batchZipProgress.pending} pending`
              : "Saved local audit logs"}
          </div>
        </div>
      </div>

      {/* URL Fetch + Deep Search + Dynamic Clean Filename Bar */}
      <section className="saas-card inspector-controls-card">
        <form
          className="inspector-url-form"
          style={{ marginTop: 0 }}
          onSubmit={(event) => {
            event.preventDefault();
            void inspectRemoteUrl(urlInput);
          }}
        >
          <div className="inspector-url-input-wrap">
            <Globe aria-hidden="true" />
            <Input
              type="url"
              value={urlInput}
              onChange={(event) => setUrlInput(event.target.value)}
              placeholder="Paste image URL to fetch A–Z details (https://cdn.shopify.com/...)"
              aria-label="Image URL to inspect"
            />
            {urlInput && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Clear image URL"
                onClick={() => setUrlInput("")}
              >
                <X />
              </Button>
            )}
          </div>
          <Button type="submit" disabled={fetchingUrl}>
            {fetchingUrl ? <LoaderCircle className="animate-spin" /> : <Search />}
            {fetchingUrl ? "Fetching…" : "Fetch image details"}
          </Button>
        </form>

        <div className="inspector-subcontrols-grid">
          <div className="inspector-subcontrol">
            <label htmlFor="deep-inspector-search">DEEP SEARCH ACROSS ALL AUDITED IMAGES</label>
            <div className="inspector-url-input-wrap">
              <Search aria-hidden="true" />
              <Input
                id="deep-inspector-search"
                value={globalSearch}
                onChange={(event) => setGlobalSearch(event.target.value)}
                placeholder="Search any tag, software, camera, hex, SHA-256 or filename…"
                aria-label="Deep search audited images"
              />
            </div>
          </div>

          <div className="inspector-subcontrol">
            <label htmlFor="inspector-starting-prefix">
              DYNAMIC CLEAN IMAGE STARTING NAME (OPTIONAL)
            </label>
            <div className="inspector-prefix-row">
              <Input
                id="inspector-starting-prefix"
                value={startingPrefix}
                onChange={(event) => setStartingPrefix(event.target.value)}
                placeholder="e.g. stienhardt (empty = original stem)"
                aria-label="Dynamic clean image starting name"
              />
              <div className="clean-chips">
                {(["original", "webp", "jpeg", "png"] as ImageOutputFormat[]).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    className={cleanFormat === fmt ? "is-selected" : ""}
                    onClick={() => setCleanFormat(fmt)}
                  >
                    {fmt === "jpeg" ? "JPG" : fmt === "original" ? "Orig" : fmt.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {batchZipProgress && (
        <section className="saas-card live-progress-card" role="status">
          <div className="live-progress-head">
            <div>
              <strong>
                <LoaderCircle className="animate-spin" aria-hidden="true" /> Cleaning &amp; packing
                images locally…
              </strong>
              <span>
                {batchZipProgress.done} done · {batchZipProgress.pending} pending of{" "}
                {batchZipProgress.total}
              </span>
            </div>
            <span className="live-progress-pct">{batchZipProgress.percent}%</span>
          </div>
          <div className="live-progress-track">
            <div className="live-progress-fill" style={{ width: `${batchZipProgress.percent}%` }} />
          </div>
        </section>
      )}

      {fetchStatus && (
        <div className="inspector-fetch-status" role="status">
          {fetchingUrl ? <LoaderCircle className="animate-spin" /> : <Check />}
          <span>{fetchStatus}</span>
        </div>
      )}

      <div className="inspector-privacy">
        <LockKeyhole aria-hidden="true" /> Local uploaded files stay 100% on your device; remote
        URLs are fetched on demand (direct or via secure proxy) and audited right in your browser.
      </div>

      {compareOpen && completedEntries.length >= 2 && (
        <section className="saas-card compare-panel" aria-label="Side-by-side image comparison">
          <div className="saas-card-head">
            <div>
              <h2>Side-by-Side Image &amp; Fingerprint Comparison</h2>
              <p>Compare exact cryptographic SHA-256 and perceptual dHash visual similarity</p>
            </div>
            <div className="compare-selectors">
              <select
                aria-label="First image to compare"
                value={compareIds[0]}
                onChange={(e) => setCompareIds(([_, second]) => [e.target.value, second])}
              >
                {completedEntries.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.filename}
                  </option>
                ))}
              </select>
              <span>vs</span>
              <select
                aria-label="Second image to compare"
                value={compareIds[1]}
                onChange={(e) => setCompareIds(([first, _]) => [first, e.target.value])}
              >
                {completedEntries.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.filename}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {comparePair && (
            <div className="compare-grid">
              <div className="compare-summary-banner">
                <strong>
                  {comparePair.exactShaMatch
                    ? "Exact binary match (100% identical SHA-256)"
                    : comparePair.similarityPct !== null
                      ? `Visual similarity: ${comparePair.similarityPct}% (dHash Hamming distance ${comparePair.dHashDistance}/64)`
                      : "Visual comparison unavailable"}
                </strong>
              </div>
              <div className="compare-columns">
                {[comparePair.left, comparePair.right].map((side) => (
                  <div key={side.id} className="compare-col">
                    <strong>{side.filename}</strong>
                    <dl>
                      <div>
                        <dt>Format / Size</dt>
                        <dd>
                          {side.report.format} · {side.report.fileSize}
                        </dd>
                      </div>
                      <div>
                        <dt>Dimensions</dt>
                        <dd>
                          {side.report.dimensions} ({side.report.dpi})
                        </dd>
                      </div>
                      <div>
                        <dt>Tags Found</dt>
                        <dd>{side.report.totalTagsCount} tags</dd>
                      </div>
                      <div>
                        <dt>SHA-256</dt>
                        <dd className="mono-cell">{side.report.cryptographicHash.slice(0, 24)}…</dd>
                      </div>
                      <div>
                        <dt>dHash</dt>
                        <dd className="mono-cell">{side.report.perceptualHash}</dd>
                      </div>
                    </dl>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {historyOpen && (
        <section className="saas-card inspector-history-drawer" aria-label="Inspection history">
          <div className="inspector-history-head">
            <div>
              <strong>Recent A–Z Inspection History</strong>
              <span>
                Stored locally in browser storage (metadata summaries only, zero photos saved)
              </span>
            </div>
            {auditHistory.length > 0 && (
              <Button type="button" variant="ghost" size="sm" onClick={clearAuditHistory}>
                <Trash2 /> Clear history
              </Button>
            )}
          </div>
          {auditHistory.length === 0 ? (
            <p className="inspector-history-empty">No image audits saved in browser history yet.</p>
          ) : (
            <ul className="inspector-history-list">
              {auditHistory.map((item) => (
                <li key={item.id} className="inspector-history-row">
                  <div className="inspector-history-meta">
                    <strong>{item.report.filename}</strong>
                    <span>
                      {item.report.format} · {item.report.dimensions} · {item.report.fileSize} ·{" "}
                      {item.report.totalTagsCount} tags · {new Date(item.savedAt).toLocaleString()}
                    </span>
                    <code>SHA-256: {item.report.cryptographicHash}</code>
                  </div>
                  <div className="inspector-history-actions">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        void downloadImagePdfReport({ ...item.report, thumbnail: null })
                      }
                    >
                      <FileText /> PDF
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => downloadImageJsonReport({ ...item.report, thumbnail: null })}
                    >
                      JSON
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {images.length === 0 ? (
        <div className={`inspector-dropzone saas-card ${isDragging ? "is-dragging" : ""}`}>
          <span className="inspector-upload-mark">
            <FileImage aria-hidden="true" />
          </span>
          <h2>
            {isDragging
              ? "Drop images or videos to inspect"
              : "Choose images, videos, or fetch a URL"}
          </h2>
          <p>
            Drag &amp; drop photos or videos (MP4, MOV, WebM, MKV, AVI) here, browse files, or paste
            a media URL above to inspect full A–Z metadata, editing history, fingerprints, colors,
            container segments, and download clean files or PDF reports.
          </p>
          <Button variant="outline" onClick={() => inputRef.current?.click()}>
            <Upload /> Choose image or video files
          </Button>
          {uploadError && (
            <p className="inspector-error" role="alert">
              {uploadError}
            </p>
          )}
        </div>
      ) : (
        <>
          <div className="inspector-list-heading">
            <div>
              <h2>Images</h2>
              <span>
                {visibleImages.length}
                {globalSearch ? ` matching of ${images.length}` : ""} file
                {images.length === 1 ? "" : "s"}
              </span>
            </div>
            {analyzing && (
              <span className="inspector-running">
                <LoaderCircle className="animate-spin" /> Reading full A–Z image details…
              </span>
            )}
          </div>
          {uploadError && (
            <div className="inspector-error" role="alert">
              {uploadError}
            </div>
          )}
          <div className="inspected-images">
            {visibleImages.map((entry) => {
              const report = entry.report;
              const histogramValues = report?.colors.histogram.map(Number) ?? [];
              const histogramMax = Math.max(...histogramValues, 1);
              const similarityNotes = similarityMatchesById.get(entry.id) ?? [];
              const tagsExpanded = Boolean(expandedTagsById[entry.id]) || Boolean(globalSearch);
              const tagFilter = (tagFilterById[entry.id] ?? globalSearch).trim().toLowerCase();
              const filteredAllTags = report
                ? tagFilter
                  ? report.allTags.filter(
                      (tag) =>
                        tag.key.toLowerCase().includes(tagFilter) ||
                        tag.value.toLowerCase().includes(tagFilter) ||
                        tag.category.toLowerCase().includes(tagFilter),
                    )
                  : report.allTags
                : [];

              return (
                <article className="inspected-image saas-card" key={entry.id}>
                  <div className="inspected-image-head">
                    {report?.mediaKind === "video" || entry.file.type.startsWith("video/") ? (
                      <video
                        className="inspected-preview"
                        src={entry.previewUrl}
                        controls
                        muted
                        playsInline
                        aria-label={`Preview of ${entry.filename}`}
                      />
                    ) : (
                      <img
                        className="inspected-preview"
                        src={entry.previewUrl}
                        alt={`Preview of ${entry.filename}`}
                      />
                    )}
                    <div className="inspected-file-info">
                      <div className="eyebrow">
                        {report?.format ?? (entry.file.type || "IMAGE FILE")}
                        {report ? ` · ${report.totalTagsCount} TAGS (A–Z)` : ""}
                      </div>
                      <h3>{entry.filename}</h3>
                      <p>
                        {formatBytes(entry.file.size)} <span>·</span>{" "}
                        {report?.dimensions ?? "Reading dimensions…"}
                        {report && report.megapixels !== "Unavailable" ? (
                          <>
                            {" "}
                            <span>·</span> {report.megapixels}
                          </>
                        ) : null}
                        {report && report.dpi !== "Not specified" ? (
                          <>
                            {" "}
                            <span>·</span> {report.dpi}
                          </>
                        ) : null}
                      </p>
                      <span className="inspected-source-line">{entry.sourceLabel}</span>
                    </div>
                    <div className="inspected-actions">
                      {entry.sourceUrl && (
                        <Button asChild variant="outline">
                          <Link
                            to="/rank-studio"
                            search={{ url: entry.sourceUrl, name: entry.filename }}
                          >
                            <Flame /> Rank &amp; Viral
                          </Link>
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        onClick={() => void downloadEntryPdf(entry)}
                        disabled={!report || Boolean(entry.pdfGenerating || entry.error)}
                      >
                        {entry.pdfGenerating ? (
                          <LoaderCircle className="animate-spin" />
                        ) : (
                          <FileText />
                        )}
                        {entry.pdfGenerating ? "Building PDF…" : "Download PDF"}
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => report && downloadImageJsonReport(report)}
                        disabled={!report || Boolean(entry.error)}
                        title="Download full A–Z metadata JSON"
                      >
                        JSON
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => void verifyCleanCopy(entry)}
                        disabled={!report || Boolean(entry.verifying || entry.error)}
                        title="Test clean copy locally and compare metadata tags before vs after"
                      >
                        {entry.verifying ? (
                          <LoaderCircle className="animate-spin" />
                        ) : (
                          <ShieldCheck />
                        )}
                        {entry.verifying ? "Verifying…" : "Verify clean"}
                      </Button>
                      <Button
                        onClick={() => void makeCleanCopy(entry)}
                        disabled={!report || Boolean(entry.cleaning || entry.error)}
                      >
                        {entry.cleaning ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
                        {entry.cleaning ? "Creating…" : "Create clean copy"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove ${entry.filename}`}
                        title="Remove image"
                        onClick={() => removeImage(entry)}
                      >
                        <X />
                      </Button>
                    </div>
                  </div>
                  {entry.error ? (
                    <p className="inspector-error" role="alert">
                      {entry.error}
                    </p>
                  ) : null}
                  {entry.cleanError ? (
                    <p className="inspector-error" role="alert">
                      {entry.cleanError}
                    </p>
                  ) : null}
                  {entry.pdfError ? (
                    <p className="inspector-error" role="alert">
                      {entry.pdfError}
                    </p>
                  ) : null}

                  {similarityNotes.length > 0 && (
                    <div className="audit-similarity-banner">
                      {similarityNotes.map((note) => (
                        <span key={note}>{note}</span>
                      ))}
                    </div>
                  )}

                  {entry.verification && (
                    <div className="audit-verification-banner" role="status">
                      <ShieldCheck aria-hidden="true" />
                      <div>
                        <strong>Clean copy verified locally:</strong> Metadata tags reduced{" "}
                        <code>
                          {entry.verification.tagsBefore} → {entry.verification.tagsAfter}
                        </code>{" "}
                        · Size{" "}
                        <code>
                          {entry.verification.sizeBefore} → {entry.verification.sizeAfter}
                        </code>{" "}
                        · Clean SHA-256: <code>{entry.verification.cleanSha256.slice(0, 16)}…</code>
                      </div>
                    </div>
                  )}

                  {report ? (
                    <>
                      {report.zeroHeaderDiagnosis && (
                        <div className="audit-zero-banner" role="note">
                          <strong>Stripped-Header Forensic Explanation:</strong>{" "}
                          {report.zeroHeaderDiagnosis}
                        </div>
                      )}

                      <div className="audit-color-summary">
                        <div className="audit-color-title">
                          <strong>Color analysis</strong>
                          <span>Average RGB {report.colors.averageRgb}</span>
                        </div>
                        <div className="audit-palette">
                          {report.colors.palette.map((color, index) => (
                            <div className="audit-swatch" key={`${color.hex}-${index}`}>
                              <span
                                className="audit-swatch-color"
                                style={{ backgroundColor: color.hex }}
                              />
                              <span>{color.hex}</span>
                              <small>{color.share}%</small>
                            </div>
                          ))}
                        </div>
                        <div
                          className="audit-histogram"
                          aria-label={`Image luminance histogram: ${report.colors.histogram.join(", ")}`}
                        >
                          {report.colors.histogram.map((value, index) => (
                            <span
                              key={index}
                              title={`${value} pixels`}
                              style={{
                                height: `${Math.max(4, (Number(value) / histogramMax) * 100)}%`,
                              }}
                            />
                          ))}
                        </div>
                      </div>

                      {report.signalForensics && (
                        <div className="audit-signal-lab">
                          <div className="audit-timeline-head">
                            <strong>Standard Pixel &amp; Signal Forensics Lab</strong>
                            <span>{report.signalForensics.summaryNote}</span>
                          </div>
                          <div className="audit-signal-metrics">
                            <div>
                              <span>ELA Q90 (Mean / Peak)</span>
                              <strong>
                                {report.signalForensics.elaMeanDelta} /{" "}
                                {report.signalForensics.elaMaxDelta}
                              </strong>
                            </div>
                            <div>
                              <span>8x8 JPEG Block Grid</span>
                              <strong>{report.signalForensics.jpegBlockGridRatio}x</strong>
                            </div>
                            <div>
                              <span>Noise Floor / Edge</span>
                              <strong>
                                {report.signalForensics.noiseFloorSigma}σ ·{" "}
                                {report.signalForensics.edgeSharpness}
                              </strong>
                            </div>
                            <div>
                              <span>LSB Entropy</span>
                              <strong>{report.signalForensics.lsbEntropyBits} bits</strong>
                            </div>
                            <div>
                              <span>Pixel Bitrate</span>
                              <strong>{report.signalForensics.bitsPerPixel}</strong>
                            </div>
                            <div>
                              <span>Dynamic Range</span>
                              <strong>{report.signalForensics.dynamicRange}</strong>
                            </div>
                            <div>
                              <span>Smooth Area</span>
                              <strong>{report.signalForensics.flatSmoothBlockPercent}% flat</strong>
                            </div>
                            <div>
                              <span>Canvas Geometry</span>
                              <strong>{report.signalForensics.dimensionGeometryHint}</strong>
                            </div>
                            <div>
                              <span>Spatial ELA Grid</span>
                              <strong>{report.signalForensics.elaSpatialAnomaly}</strong>
                            </div>
                            <div>
                              <span>Resampling Trace</span>
                              <strong>{report.signalForensics.resamplingHint}</strong>
                            </div>
                          </div>
                          {(report.signalForensics.elaHeatmapUrl ||
                            report.signalForensics.noiseMapUrl ||
                            report.signalForensics.lsbMapUrl) && (
                            <div className="audit-signal-maps">
                              {report.signalForensics.elaHeatmapUrl && (
                                <figure>
                                  <img
                                    src={report.signalForensics.elaHeatmapUrl}
                                    alt={`ELA heatmap for ${entry.filename}`}
                                  />
                                  <figcaption>
                                    Error Level Analysis (Q90 ·{" "}
                                    {report.signalForensics.elaHighRegionPercent}% high-delta)
                                  </figcaption>
                                </figure>
                              )}
                              {report.signalForensics.noiseMapUrl && (
                                <figure>
                                  <img
                                    src={report.signalForensics.noiseMapUrl}
                                    alt={`Noise residual map for ${entry.filename}`}
                                  />
                                  <figcaption>
                                    Laplacian Noise Residual (
                                    {report.signalForensics.noiseFloorSigma}σ floor)
                                  </figcaption>
                                </figure>
                              )}
                              {report.signalForensics.lsbMapUrl && (
                                <figure>
                                  <img
                                    src={report.signalForensics.lsbMapUrl}
                                    alt={`LSB bit-plane map for ${entry.filename}`}
                                  />
                                  <figcaption>
                                    LSB Bit-Plane (Entropy {report.signalForensics.lsbEntropyBits}b)
                                  </figcaption>
                                </figure>
                              )}
                            </div>
                          )}
                          <div className="audit-osint-bar">
                            <span>Reverse-Origin &amp; Watermark Verification (OSINT):</span>
                            <div className="audit-osint-links">
                              <a
                                href={
                                  entry.sourceUrl
                                    ? `https://tineye.com/search?url=${encodeURIComponent(entry.sourceUrl)}`
                                    : "https://tineye.com/"
                                }
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <ExternalLink aria-hidden="true" /> TinEye Earliest Source
                              </a>
                              <a
                                href={
                                  entry.sourceUrl
                                    ? `https://lens.google.com/uploadbyurl?url=${encodeURIComponent(entry.sourceUrl)}`
                                    : "https://lens.google.com/"
                                }
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <ExternalLink aria-hidden="true" /> Google Lens Lookup
                              </a>
                              <a
                                href={
                                  entry.sourceUrl
                                    ? `https://yandex.com/images/search?rpt=imageview&url=${encodeURIComponent(entry.sourceUrl)}`
                                    : "https://yandex.com/images/"
                                }
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <ExternalLink aria-hidden="true" /> Yandex Visual Match
                              </a>
                              <a
                                href="https://contentcredentials.org/verify"
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <ExternalLink aria-hidden="true" /> C2PA Verify
                              </a>
                              <a
                                href="https://gemini.google.com/"
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <ExternalLink aria-hidden="true" /> Google SynthID Check
                              </a>
                            </div>
                          </div>
                        </div>
                      )}

                      {report.filmstripFrames && report.filmstripFrames.length > 0 && (
                        <div className="audit-filmstrip">
                          <div className="audit-timeline-head">
                            <strong>Video Timeline Keyframe Filmstrip</strong>
                            <span>Start · Midpoint · End sampled frames</span>
                          </div>
                          <div className="audit-filmstrip-grid">
                            {report.filmstripFrames.map((src, idx) => (
                              <figure key={idx}>
                                <img src={src} alt={`Frame ${idx + 1} of ${entry.filename}`} />
                                <figcaption>
                                  {idx === 0 ? "5% Start" : idx === 1 ? "50% Mid" : "90% End"}
                                </figcaption>
                              </figure>
                            ))}
                          </div>
                        </div>
                      )}

                      {report.historyTimeline.length > 0 && (
                        <div className="audit-timeline-block">
                          <div className="audit-timeline-head">
                            <strong>Chronological Editing History Timeline (A–Z)</strong>
                            <span>
                              {report.historyTimeline.length} recorded edit step
                              {report.historyTimeline.length === 1 ? "" : "s"}
                            </span>
                          </div>
                          <ol className="audit-timeline-list">
                            {report.historyTimeline.map((evt) => (
                              <li key={`${evt.step}-${evt.action}`}>
                                <span className="audit-timeline-step">#{evt.step}</span>
                                <div className="audit-timeline-body">
                                  <strong>{evt.action}</strong>
                                  <span>
                                    {[evt.when, evt.software, evt.details]
                                      .filter(Boolean)
                                      .join(" · ") || "Embedded edit entry"}
                                  </span>
                                </div>
                              </li>
                            ))}
                          </ol>
                        </div>
                      )}

                      <div className="audit-sections">
                        {report.sections.map((section) => (
                          <section className="audit-section" key={section.title}>
                            <div className="audit-section-title">
                              <h4>{section.title}</h4>
                              {section.note && <p>{section.note}</p>}
                            </div>
                            <dl>
                              {section.values.map((item, index) => (
                                <div className="audit-value" key={`${item.label}-${index}`}>
                                  <dt>{item.label}</dt>
                                  <dd>
                                    {item.value}
                                    {item.label === "SHA-256" && (
                                      <button
                                        type="button"
                                        className="audit-copy-btn"
                                        aria-label="Copy SHA-256"
                                        onClick={() => copyText(`${entry.id}-sha`, item.value)}
                                      >
                                        {copiedKey === `${entry.id}-sha` ? <Check /> : <Copy />}
                                      </button>
                                    )}
                                  </dd>
                                </div>
                              ))}
                            </dl>
                            {section.title === "Embedded thumbnail" && report.thumbnail && (
                              <img
                                className="audit-embedded-thumbnail"
                                src={report.thumbnail}
                                alt="Embedded image thumbnail"
                              />
                            )}
                          </section>
                        ))}
                      </div>

                      <div className="audit-all-tags-block">
                        <div className="audit-all-tags-head">
                          <div>
                            <strong>Complete A–Z Embedded Metadata Index</strong>
                            <span>
                              {report.allTags.length} tag{report.allTags.length === 1 ? "" : "s"}{" "}
                              extracted from EXIF, XMP, IPTC, ICC &amp; binary container
                            </span>
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              setExpandedTagsById((curr) => ({
                                ...curr,
                                [entry.id]: !curr[entry.id],
                              }))
                            }
                          >
                            {tagsExpanded ? <ChevronUp /> : <ChevronDown />}
                            {tagsExpanded
                              ? "Hide A–Z tags"
                              : `View all ${report.allTags.length} tags (A–Z)`}
                          </Button>
                        </div>

                        {tagsExpanded && (
                          <div className="audit-all-tags-body">
                            <div className="audit-tag-search">
                              <Search aria-hidden="true" />
                              <Input
                                value={tagFilterById[entry.id] ?? ""}
                                onChange={(event) =>
                                  setTagFilterById((curr) => ({
                                    ...curr,
                                    [entry.id]: event.target.value,
                                  }))
                                }
                                placeholder="Filter A–Z metadata tags by name, category or value…"
                                aria-label={`Filter A–Z tags for ${entry.filename}`}
                              />
                            </div>
                            {filteredAllTags.length === 0 ? (
                              <p className="audit-tags-empty">
                                {report.allTags.length === 0
                                  ? "No embedded metadata tags exist in this file."
                                  : "No embedded tags match your filter."}
                              </p>
                            ) : (
                              <div className="audit-all-tags-table-wrap">
                                <table className="audit-all-tags-table">
                                  <thead>
                                    <tr>
                                      <th>Tag</th>
                                      <th>Category</th>
                                      <th>Value</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {filteredAllTags.map((tag, idx) => (
                                      <tr key={`${tag.key}-${idx}`}>
                                        <td>{tag.key}</td>
                                        <td>{tag.category}</td>
                                        <td>{tag.value}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="inspector-clean-note">
                        <ArrowDownToLine aria-hidden="true" /> {report.clearCopyNote}
                      </div>
                    </>
                  ) : null}
                </article>
              );
            })}
          </div>
          <div className="inspector-add-more">
            <Button variant="outline" onClick={() => inputRef.current?.click()}>
              <Upload /> Add more images
            </Button>
          </div>
        </>
      )}
      <FolderNameModal
        open={folderModalOpen}
        defaultFolderName={sanitizeDownloadFolderName(
          startingPrefix.trim() || "studio-vault-clean",
          "studio-vault-clean",
        )}
        description={`Scrub metadata from ${completedEntries.length} loaded file(s) and pack them into this folder.`}
        confirmLabel="Clean & Download"
        onConfirm={(payload) => void downloadAllCleanZip(payload)}
        onCancel={() => setFolderModalOpen(false)}
      />
    </main>
  );
}
