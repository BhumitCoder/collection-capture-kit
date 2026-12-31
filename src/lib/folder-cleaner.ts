import { ChunkedZipWriter, type ChunkedZipPart } from "@/lib/chunked-zip";
import {
  sanitizeImageBytes,
  type ImageFrameMode,
  type ImageOutputFormat,
  type ImageTransformOptions,
} from "@/lib/image-forensics";
import { sanitizeDownloadFolderName } from "@/lib/shopify-storefront";
import { stripVideoContainerMetadata } from "@/lib/video-forensics";

export type TreeFileStatus = "pending" | "cleaned" | "copied" | "skipped";

export type TreeFileItem = {
  id: string;
  blob: Blob;
  relativePath: string;
  folderPath: string;
  filename: string;
  size: number;
  isImage: boolean;
  isVideo?: boolean | undefined;
  status: TreeFileStatus;
  outputPath?: string | undefined;
  cleanedSize?: number | undefined;
  error?: string | undefined;
};

export type FolderCleanOptions = {
  stripMetadata: boolean;
  startingPrefix: string;
  outputFormat: ImageOutputFormat;
  maxDimension: number;
  frameMode: ImageFrameMode;
  includeNonImages: boolean;
  neutralizeTimestamps: boolean;
  customRootFolder?: string | undefined;
  maxPartBytes?: number | undefined;
  onPartReady?: ((part: ChunkedZipPart) => void | Promise<void>) | undefined;
};

export type FolderCleanProgress = {
  done: number;
  pending: number;
  skipped: number;
  total: number;
  percent: number;
  bytesBefore: number;
  bytesAfter: number;
  currentPath: string;
  phase: "scrubbing" | "archive";
};

export type FolderCleanResult = {
  blob: Blob;
  parts: ChunkedZipPart[];
  partCount: number;
  totalFiles: number;
  cleanedImages: number;
  copiedOther: number;
  skippedFiles: number;
  bytesBefore: number;
  bytesAfter: number;
  foldersCount: number;
  rootFolderName: string;
};

const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|gif|avif|heic|heif|bmp|tiff?|svg)$/i;
const VIDEO_EXT_REGEX = /\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i;

export function isImageFilename(filename: string, mimeType = ""): boolean {
  if (mimeType.toLowerCase().startsWith("image/")) return true;
  return IMAGE_EXT_REGEX.test(filename);
}

export function isVideoFilename(filename: string, mimeType = ""): boolean {
  if (mimeType.toLowerCase().startsWith("video/")) return true;
  return VIDEO_EXT_REGEX.test(filename);
}

export function normalizeTreePath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .split("/")
    .filter((segment) => Boolean(segment && segment !== "." && segment !== ".."))
    .join("/");
}

function splitPathParts(relativePath: string): { folderPath: string; filename: string } {
  const normalized = normalizeTreePath(relativePath);
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash < 0) {
    return { folderPath: "", filename: normalized || "file" };
  }
  return {
    folderPath: normalized.slice(0, lastSlash),
    filename: normalized.slice(lastSlash + 1) || "file",
  };
}

function extensionFromMime(mimeType: string, fallbackExt: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("image/webp")) return "webp";
  if (lower.includes("image/jpeg") || lower.includes("image/jpg")) return "jpg";
  if (lower.includes("image/png")) return "png";
  if (lower.includes("image/gif")) return "gif";
  if (lower.includes("image/avif")) return "avif";
  if (lower.includes("image/svg")) return "svg";
  return fallbackExt;
}

function sanitizePrefixSlug(prefix: string): string {
  return prefix
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function buildCleanTreeTargetPath(
  relativePath: string,
  options: Pick<FolderCleanOptions, "startingPrefix" | "outputFormat">,
  resolvedMime = "",
): string {
  const { folderPath, filename } = splitPathParts(relativePath);
  const extMatch = filename.match(/\.([a-zA-Z0-9]{1,8})$/);
  const origExt = extMatch?.[1]?.toLowerCase() ?? "jpg";
  const stem = filename.replace(/\.[^.]+$/, "");
  const cleanStem = stem.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "image";
  const prefix = sanitizePrefixSlug(options.startingPrefix);

  const targetExt =
    options.outputFormat === "webp"
      ? "webp"
      : options.outputFormat === "jpeg"
        ? "jpg"
        : options.outputFormat === "png"
          ? "png"
          : resolvedMime
            ? extensionFromMime(resolvedMime, origExt)
            : origExt;

  const finalName = prefix ? `${prefix}-${cleanStem}.${targetExt}` : `${cleanStem}.${targetExt}`;

  return folderPath ? `${folderPath}/${finalName}` : finalName;
}

export function buildTreeItemsFromRawFiles(
  rawFiles: Array<{ blob: Blob; relativePath: string }>,
): TreeFileItem[] {
  const seen = new Set<string>();
  const items: TreeFileItem[] = [];

  for (const [index, entry] of rawFiles.entries()) {
    const normalized = normalizeTreePath(entry.relativePath);
    if (!normalized) continue;
    if (/\.DS_Store$|Thumbs\.db$|desktop\.ini$/i.test(normalized)) continue;

    let uniquePath = normalized;
    let suffix = 2;
    while (seen.has(uniquePath)) {
      const { folderPath, filename } = splitPathParts(normalized);
      const extMatch = filename.match(/(\.[^.]+)$/);
      const stem = filename.replace(/\.[^.]+$/, "");
      const candidateName = `${stem}-${suffix}${extMatch?.[1] ?? ""}`;
      uniquePath = folderPath ? `${folderPath}/${candidateName}` : candidateName;
      suffix += 1;
    }
    seen.add(uniquePath);

    const { folderPath, filename } = splitPathParts(uniquePath);
    items.push({
      id: `${uniquePath}-${entry.blob.size}-${index}`,
      blob: entry.blob,
      relativePath: uniquePath,
      folderPath,
      filename,
      size: entry.blob.size,
      isImage: isImageFilename(filename, entry.blob.type),
      isVideo: isVideoFilename(filename, entry.blob.type),
      status: "pending",
    });
  }

  return items.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

async function readZipArchiveEntries(
  zipBlob: Blob,
  rootPrefix = "",
): Promise<Array<{ blob: Blob; relativePath: string }>> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(zipBlob);
  const extracted: Array<{ blob: Blob; relativePath: string }> = [];

  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const path = normalizeTreePath(rootPrefix ? `${rootPrefix}/${entry.name}` : entry.name);
    if (!path || path.startsWith("__MACOSX/")) continue;
    const bytes = await entry.async("uint8array");
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    extracted.push({
      blob: new Blob([copy.buffer]),
      relativePath: path,
    });
  }
  return extracted;
}

export async function collectFilesFromInput(
  fileList: FileList | File[] | null,
): Promise<TreeFileItem[]> {
  const files = Array.from(fileList ?? []);
  const raw: Array<{ blob: Blob; relativePath: string }> = [];

  for (const file of files) {
    const rel =
      "webkitRelativePath" in file &&
      typeof file.webkitRelativePath === "string" &&
      file.webkitRelativePath
        ? file.webkitRelativePath
        : file.name;
    if (/\.zip$/i.test(file.name)) {
      const zipEntries = await readZipArchiveEntries(file, file.name.replace(/\.zip$/i, ""));
      raw.push(...zipEntries);
    } else {
      raw.push({ blob: file, relativePath: rel });
    }
  }

  return buildTreeItemsFromRawFiles(raw);
}

type EntryLike = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath?: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (success: (entries: EntryLike[]) => void, error?: (err: unknown) => void) => void;
  };
};

async function readEntryRecursively(
  entry: EntryLike,
  parentPath = "",
): Promise<Array<{ blob: Blob; relativePath: string }>> {
  if (entry.isFile && typeof entry.file === "function") {
    const file = await new Promise<File>((resolve, reject) => {
      entry.file?.(resolve, reject);
    });
    const rel = parentPath ? `${parentPath}/${entry.name}` : entry.name;
    if (/\.zip$/i.test(file.name)) {
      return readZipArchiveEntries(file, parentPath || file.name.replace(/\.zip$/i, ""));
    }
    return [{ blob: file, relativePath: rel }];
  }

  if (entry.isDirectory && typeof entry.createReader === "function") {
    const reader = entry.createReader();
    const allEntries: EntryLike[] = [];
    while (true) {
      const batch = await new Promise<EntryLike[]>((resolve, reject) => {
        reader.readEntries(resolve, reject);
      });
      if (!batch || batch.length === 0) break;
      allEntries.push(...batch);
    }
    const nextParent = parentPath ? `${parentPath}/${entry.name}` : entry.name;
    const nested: Array<{ blob: Blob; relativePath: string }> = [];
    for (const child of allEntries) {
      const childFiles = await readEntryRecursively(child, nextParent);
      nested.push(...childFiles);
    }
    return nested;
  }

  return [];
}

export async function collectFilesFromDrop(dataTransfer: DataTransfer): Promise<TreeFileItem[]> {
  const items = Array.from(dataTransfer.items ?? []);
  const entries: EntryLike[] = [];
  for (const item of items) {
    if (typeof item.webkitGetAsEntry === "function") {
      const entry = item.webkitGetAsEntry();
      if (entry) entries.push(entry as unknown as EntryLike);
    }
  }

  if (entries.length > 0) {
    const collected: Array<{ blob: Blob; relativePath: string }> = [];
    for (const entry of entries) {
      collected.push(...(await readEntryRecursively(entry)));
    }
    return buildTreeItemsFromRawFiles(collected);
  }

  return collectFilesFromInput(dataTransfer.files);
}

async function readBlobBytes(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof blob.arrayBuffer === "function") {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error("Could not read file bytes."));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("Could not read file bytes."));
    reader.readAsArrayBuffer(blob);
  });
}

function applyCustomRootFolder(
  targetPath: string,
  customRootFolder: string | undefined,
  sharedOriginalRoot: string | null,
): string {
  if (!customRootFolder?.trim()) return targetPath;
  const safeRoot = sanitizeDownloadFolderName(customRootFolder, "folder-tree");
  if (sharedOriginalRoot && targetPath.startsWith(`${sharedOriginalRoot}/`)) {
    return `${safeRoot}/${targetPath.slice(sharedOriginalRoot.length + 1)}`;
  }
  return `${safeRoot}/${targetPath}`;
}

export async function cleanFolderTreeToZip(
  items: TreeFileItem[],
  options: FolderCleanOptions,
  onProgress: (
    progress: FolderCleanProgress,
    itemUpdate?: {
      id: string;
      status: TreeFileStatus;
      outputPath?: string;
      cleanedSize?: number;
      error?: string;
    },
  ) => void,
  signal?: AbortSignal,
): Promise<FolderCleanResult> {
  const activeItems = options.includeNonImages
    ? items
    : items.filter((item) => item.isImage || item.isVideo);
  if (activeItems.length === 0) {
    throw new Error("No eligible files found in the selected folder tree.");
  }

  const firstSegments = new Set(
    activeItems
      .map((entry) => (entry.relativePath.includes("/") ? entry.relativePath.split("/")[0] : ""))
      .filter(Boolean),
  );
  const allHaveDirs = activeItems.every((entry) => entry.relativePath.includes("/"));
  const sharedOriginalRoot =
    allHaveDirs && firstSegments.size === 1 ? (Array.from(firstSegments)[0] ?? null) : null;
  const customRootFolder = options.customRootFolder?.trim()
    ? sanitizeDownloadFolderName(options.customRootFolder, "folder-tree")
    : undefined;
  const firstRoot = activeItems[0]?.relativePath.split("/")[0] || "folder-tree";
  const resolvedRootName = customRootFolder || sanitizePrefixSlug(firstRoot) || "folder-tree";
  const baseZipName = customRootFolder
    ? customRootFolder
    : options.startingPrefix.trim()
      ? `${sanitizePrefixSlug(options.startingPrefix)}-tree-clean`
      : `${resolvedRootName}-clean`;

  const total = activeItems.length;
  let done = 0;
  let skipped = 0;
  let cleanedImages = 0;
  let copiedOther = 0;
  let bytesBefore = 0;
  let bytesAfter = 0;
  const folders = new Set<string>();

  const writer = new ChunkedZipWriter({
    baseZipName,
    maxPartBytes: options.maxPartBytes,
    neutralizeTimestamps: options.neutralizeTimestamps,
    emptyComment: options.neutralizeTimestamps,
    onPartReady: options.onPartReady,
    onArchiveProgress: (pct, partNum) => {
      onProgress({
        done,
        pending: Math.max(0, total - done - skipped),
        skipped,
        total,
        percent:
          done + skipped < total
            ? Math.min(90, Math.round(((done + skipped) / total) * 90))
            : 90 + Math.round(pct * 0.1),
        bytesBefore,
        bytesAfter,
        currentPath: `Packing Part ${partNum} ZIP (${pct}%)…`,
        phase: "archive",
      });
    },
  });

  const transform: ImageTransformOptions | undefined =
    options.outputFormat !== "original" ||
    options.maxDimension > 0 ||
    options.frameMode !== "original"
      ? {
          outputFormat: options.outputFormat,
          maxDimension: options.maxDimension,
          frameMode: options.frameMode,
        }
      : undefined;

  for (const item of activeItems) {
    if (signal?.aborted) {
      const err = new Error("Folder clean cancelled.");
      err.name = "AbortError";
      throw err;
    }

    bytesBefore += item.size;
    if (item.folderPath) folders.add(item.folderPath);

    try {
      const bytes = await readBlobBytes(item.blob);

      if (item.isVideo && options.stripMetadata) {
        const cleanVideoBytes = stripVideoContainerMetadata(bytes, item.blob.type);
        const outputPath = applyCustomRootFolder(
          buildCleanTreeTargetPath(item.relativePath, {
            startingPrefix: options.startingPrefix,
            outputFormat: "original",
          }),
          customRootFolder,
          sharedOriginalRoot,
        );
        await writer.addFile(outputPath, cleanVideoBytes);
        done += 1;
        cleanedImages += 1;
        bytesAfter += cleanVideoBytes.byteLength;
        const pending = Math.max(0, total - done - skipped);
        const percent = Math.min(90, Math.round(((done + skipped) / total) * 90));
        onProgress(
          {
            done,
            pending,
            skipped,
            total,
            percent,
            bytesBefore,
            bytesAfter,
            currentPath: item.relativePath,
            phase: "scrubbing",
          },
          {
            id: item.id,
            status: "cleaned",
            outputPath,
            cleanedSize: cleanVideoBytes.byteLength,
          },
        );
      } else if (item.isImage && (options.stripMetadata || transform)) {
        const sanitized = await sanitizeImageBytes(bytes, item.blob.type, transform);
        if (signal?.aborted) {
          const err = new Error("Folder clean cancelled.");
          err.name = "AbortError";
          throw err;
        }
        const outputPath = applyCustomRootFolder(
          buildCleanTreeTargetPath(item.relativePath, options, sanitized.mimeType),
          customRootFolder,
          sharedOriginalRoot,
        );
        await writer.addFile(outputPath, sanitized.bytes);
        done += 1;
        cleanedImages += 1;
        bytesAfter += sanitized.bytes.byteLength;
        const pending = Math.max(0, total - done - skipped);
        const percent = Math.min(90, Math.round(((done + skipped) / total) * 90));
        onProgress(
          {
            done,
            pending,
            skipped,
            total,
            percent,
            bytesBefore,
            bytesAfter,
            currentPath: item.relativePath,
            phase: "scrubbing",
          },
          {
            id: item.id,
            status: "cleaned",
            outputPath,
            cleanedSize: sanitized.bytes.byteLength,
          },
        );
      } else {
        const rawOutputPath = item.isVideo
          ? buildCleanTreeTargetPath(item.relativePath, {
              startingPrefix: options.startingPrefix,
              outputFormat: "original",
            })
          : item.isImage
            ? buildCleanTreeTargetPath(item.relativePath, options, item.blob.type)
            : item.relativePath;
        const outputPath = applyCustomRootFolder(
          rawOutputPath,
          customRootFolder,
          sharedOriginalRoot,
        );
        await writer.addFile(outputPath, bytes);
        done += 1;
        copiedOther += 1;
        bytesAfter += bytes.byteLength;
        const pending = Math.max(0, total - done - skipped);
        const percent = Math.min(90, Math.round(((done + skipped) / total) * 90));
        onProgress(
          {
            done,
            pending,
            skipped,
            total,
            percent,
            bytesBefore,
            bytesAfter,
            currentPath: item.relativePath,
            phase: "scrubbing",
          },
          {
            id: item.id,
            status: "copied",
            outputPath,
            cleanedSize: bytes.byteLength,
          },
        );
      }
    } catch (cause) {
      if (signal?.aborted || (cause instanceof Error && cause.name === "AbortError")) {
        throw cause;
      }
      skipped += 1;
      const errMsg = cause instanceof Error ? cause.message : "Could not process file.";
      const pending = Math.max(0, total - done - skipped);
      const percent = Math.min(90, Math.round(((done + skipped) / total) * 90));
      onProgress(
        {
          done,
          pending,
          skipped,
          total,
          percent,
          bytesBefore,
          bytesAfter,
          currentPath: item.relativePath,
          phase: "scrubbing",
        },
        { id: item.id, status: "skipped", error: errMsg },
      );
    }
  }

  onProgress({
    done,
    pending: 0,
    skipped,
    total,
    percent: 92,
    bytesBefore,
    bytesAfter,
    currentPath: "Finalizing clean ZIP archive…",
    phase: "archive",
  });

  const finalized = await writer.finalize();

  return {
    blob: finalized.firstBlob,
    parts: finalized.parts,
    partCount: finalized.partCount,
    totalFiles: total,
    cleanedImages,
    copiedOther,
    skippedFiles: skipped,
    bytesBefore,
    bytesAfter,
    foldersCount: Math.max(1, folders.size),
    rootFolderName: resolvedRootName,
  };
}
