import type JSZip from "jszip";

/**
 * 550 MB safe ceiling per generated ZIP part.
 * Keeps individual Blob allocations and JSZip assembly well below Chromium's ~2 GB ArrayBuffer/Blob limit
 * so large multi-GB archives (thousands of high-res photos or videos) never throw "Bug : can't construct the Blob.".
 */
export const DEFAULT_MAX_ZIP_PART_BYTES = 550 * 1024 * 1024;
const SINGLE_RAW_FILE_FALLBACK_BYTES = 1450 * 1024 * 1024;

export type ChunkedZipPart = {
  partNumber: number;
  filename: string;
  blob: Blob;
  filesCount: number;
  bytes: number;
  isRawSingleFile?: boolean;
};

export type ChunkedZipOptions = {
  /** Base filename without `.zip` extension. */
  baseZipName: string;
  maxPartBytes?: number | undefined;
  neutralizeTimestamps?: boolean | undefined;
  emptyComment?: boolean | undefined;
  onPartReady?: ((part: ChunkedZipPart) => void | Promise<void>) | undefined;
  onArchiveProgress?: ((percent: number, partNumber: number) => void) | undefined;
};

function delayMs(ms: number): Promise<void> {
  if (ms <= 0 || typeof window === "undefined") return Promise.resolve();
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function normalizeBaseZipName(rawName: string): string {
  const cleaned = rawName.trim().replace(/\.zip$/i, "");
  return cleaned || "studio-export";
}

export function formatZipPartFilename(
  baseZipName: string,
  partNumber: number,
  isMultiPart: boolean,
): string {
  const base = normalizeBaseZipName(baseZipName);
  if (!isMultiPart && partNumber === 1) {
    return `${base}.zip`;
  }
  return `${base}-part-${String(partNumber).padStart(2, "0")}.zip`;
}

export async function downloadArchivePart(blob: Blob, filename: string): Promise<void> {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  const isTestEnv =
    typeof import.meta !== "undefined" &&
    Boolean((import.meta as { env?: { VITEST?: unknown } }).env?.VITEST);
  if (!isTestEnv) {
    await delayMs(250);
  }
}

export class ChunkedZipWriter {
  private readonly baseZipName: string;
  private readonly maxPartBytes: number;
  private readonly neutralizeTimestamps: boolean;
  private readonly emptyComment: boolean;
  private readonly onPartReady: ((part: ChunkedZipPart) => void | Promise<void>) | undefined;
  private readonly onArchiveProgress: ((percent: number, partNumber: number) => void) | undefined;

  private zipCtor: typeof JSZip | null = null;
  private currentZip: JSZip | null = null;
  private currentBytes = 0;
  private currentFiles = 0;
  private emittedParts: ChunkedZipPart[] = [];
  private totalFiles = 0;
  private totalBytes = 0;
  private fixedDate: Date | null = null;
  private mutex: Promise<void> = Promise.resolve();

  constructor(options: ChunkedZipOptions) {
    this.baseZipName = normalizeBaseZipName(options.baseZipName);
    this.maxPartBytes =
      options.maxPartBytes && options.maxPartBytes > 0
        ? options.maxPartBytes
        : DEFAULT_MAX_ZIP_PART_BYTES;
    this.neutralizeTimestamps = Boolean(options.neutralizeTimestamps);
    this.emptyComment = Boolean(options.emptyComment ?? options.neutralizeTimestamps);
    this.onPartReady = options.onPartReady;
    this.onArchiveProgress = options.onArchiveProgress;
    if (this.neutralizeTimestamps) {
      const now = new Date();
      this.fixedDate = new Date(
        Date.UTC(
          now.getFullYear(),
          now.getMonth(),
          now.getDate(),
          now.getHours(),
          now.getMinutes(),
          now.getSeconds(),
        ),
      );
    }
  }

  private async ensureZip(): Promise<JSZip> {
    if (!this.zipCtor) {
      const mod = await import("jszip");
      this.zipCtor = mod.default;
    }
    if (!this.currentZip) {
      this.currentZip = new this.zipCtor();
    }
    return this.currentZip;
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.mutex.then(fn);
    this.mutex = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  async addFile(path: string, bytes: Uint8Array, date?: Date): Promise<void> {
    return this.runSerialized(async () => {
      const size = bytes.byteLength;

      // Flush current part cleanly BEFORE exceeding maxPartBytes
      if (this.currentFiles > 0 && this.currentBytes + size > this.maxPartBytes) {
        await this.flushPartInternal(false);
      }

      // If a single media file itself exceeds ~1.45 GB, emit directly as raw Blob instead of risking JSZip 2GB Blob crash
      if (size > SINGLE_RAW_FILE_FALLBACK_BYTES) {
        if (this.currentFiles > 0) {
          await this.flushPartInternal(false);
        }
        const partNumber = this.emittedParts.length + 1;
        const leafName = path.split("/").filter(Boolean).pop() || `file-part-${partNumber}.bin`;
        const partFilename = `${this.baseZipName}-part-${String(partNumber).padStart(2, "0")}-${leafName}`;
        const exactBuf = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer;
        const rawPart: ChunkedZipPart = {
          partNumber,
          filename: partFilename,
          blob: new Blob([exactBuf]),
          filesCount: 1,
          bytes: size,
          isRawSingleFile: true,
        };
        this.totalFiles += 1;
        this.totalBytes += size;
        await this.emitPart(rawPart);
        return;
      }

      const zip = await this.ensureZip();
      const entryDate = this.fixedDate ?? date;
      zip.file(path, bytes, entryDate ? { date: entryDate } : undefined);
      this.currentBytes += size;
      this.currentFiles += 1;
      this.totalFiles += 1;
      this.totalBytes += size;
    });
  }

  private async emitPart(part: ChunkedZipPart): Promise<void> {
    if (this.onPartReady) {
      await this.onPartReady(part);
      // Keep tiny summary reference without holding full multi-hundred-MB Blob after handler downloads it
      this.emittedParts.push({
        ...part,
        blob: new Blob([]),
      });
    } else {
      this.emittedParts.push(part);
    }
  }

  private async flushPartInternal(isFinal: boolean): Promise<void> {
    if (!this.currentZip || this.currentFiles === 0) {
      this.currentZip = null;
      this.currentBytes = 0;
      this.currentFiles = 0;
      return;
    }

    const partNumber = this.emittedParts.length + 1;
    const isMultiPart = !isFinal || this.emittedParts.length > 0;
    const filename = formatZipPartFilename(this.baseZipName, partNumber, isMultiPart);
    const activeZip = this.currentZip;
    const filesInPart = this.currentFiles;
    const bytesInPart = this.currentBytes;

    // Reset state immediately before async Blob assembly so memory references drop as soon as done
    this.currentZip = null;
    this.currentBytes = 0;
    this.currentFiles = 0;

    if (this.fixedDate) {
      for (const entry of Object.values(activeZip.files)) {
        entry.date = this.fixedDate;
      }
    }

    const blob = await activeZip.generateAsync(
      {
        type: "blob",
        compression: "STORE",
        streamFiles: true,
        ...(this.emptyComment ? { comment: "" } : {}),
      },
      (meta) => {
        this.onArchiveProgress?.(Math.round(meta.percent), partNumber);
      },
    );

    await this.emitPart({
      partNumber,
      filename,
      blob,
      filesCount: filesInPart,
      bytes: bytesInPart,
    });
  }

  async finalize(): Promise<{
    parts: ChunkedZipPart[];
    partCount: number;
    totalFiles: number;
    totalBytes: number;
    firstBlob: Blob;
  }> {
    return this.runSerialized(async () => {
      await this.flushPartInternal(true);
      const firstBlob = this.emittedParts[0]?.blob ?? new Blob([]);
      return {
        parts: this.emittedParts,
        partCount: this.emittedParts.length,
        totalFiles: this.totalFiles,
        totalBytes: this.totalBytes,
        firstBlob,
      };
    });
  }
}
