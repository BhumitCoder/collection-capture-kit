import { downloadArchivePart, type ChunkedZipPart } from "@/lib/chunked-zip";
import { sanitizeDownloadFolderName } from "@/lib/shopify-storefront";

export type LocalDirectoryHandle = {
  name: string;
  getDirectoryHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<LocalDirectoryHandle>;
  getFileHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<{
    createWritable: () => Promise<{
      write: (data: Uint8Array | ArrayBuffer | Blob) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
};

export function supportsLocalDirectoryPicker(): boolean {
  if (typeof window === "undefined") return false;
  return (
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker ===
    "function"
  );
}

export async function pickLocalParentDirectory(): Promise<LocalDirectoryHandle | null> {
  if (!supportsLocalDirectoryPicker()) return null;
  const picker = (
    window as unknown as {
      showDirectoryPicker: (options?: {
        mode?: "read" | "readwrite";
      }) => Promise<LocalDirectoryHandle>;
    }
  ).showDirectoryPicker;
  try {
    return await picker({ mode: "readwrite" });
  } catch (cause) {
    if (cause instanceof Error && cause.name === "AbortError") {
      return null;
    }
    throw cause;
  }
}

/**
 * Unpacks all files from a generated ZIP blob into `<parentDir>/<folderName>/...` on disk.
 */
export async function saveZipArchiveToDirectory(
  parentDir: LocalDirectoryHandle,
  folderName: string,
  zipBlob: Blob,
): Promise<{ filesWritten: number; targetFolderName: string }> {
  const safeRoot = sanitizeDownloadFolderName(folderName, "studio-export");
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(zipBlob);
  const targetDir = await parentDir.getDirectoryHandle(safeRoot, { create: true });

  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  let filesWritten = 0;

  for (const entry of entries) {
    const rawParts = entry.name.split("/").filter(Boolean);
    if (rawParts.length === 0) continue;
    // Strip matching root segment if the ZIP already wraps everything inside `<safeRoot>/`
    const parts = rawParts[0] === safeRoot && rawParts.length > 1 ? rawParts.slice(1) : rawParts;
    const fileName = parts[parts.length - 1];
    if (!fileName) continue;

    let currentDir = targetDir;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = sanitizeDownloadFolderName(parts[i] ?? "", "folder");
      currentDir = await currentDir.getDirectoryHandle(seg, { create: true });
    }

    const fileHandle = await currentDir.getFileHandle(
      sanitizeDownloadFolderName(fileName, "file"),
      {
        create: true,
      },
    );
    const writable = await fileHandle.createWritable();
    try {
      const bytes = await entry.async("uint8array");
      const exactBuffer = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      await writable.write(exactBuffer);
    } finally {
      await writable.close();
    }
    filesWritten += 1;
  }

  return { filesWritten, targetFolderName: safeRoot };
}

export async function exportChunkedPart(
  part: ChunkedZipPart,
  folderName: string,
  pickedDir: LocalDirectoryHandle | null,
): Promise<{ filesWritten: number }> {
  if (!pickedDir) {
    await downloadArchivePart(part.blob, part.filename);
    return { filesWritten: part.filesCount };
  }
  if (part.isRawSingleFile) {
    const safeRoot = sanitizeDownloadFolderName(folderName, "studio-export");
    const targetDir = await pickedDir.getDirectoryHandle(safeRoot, { create: true });
    const fh = await targetDir.getFileHandle(sanitizeDownloadFolderName(part.filename, "file"), {
      create: true,
    });
    const writable = await fh.createWritable();
    try {
      await writable.write(part.blob);
    } finally {
      await writable.close();
    }
    return { filesWritten: 1 };
  }
  const res = await saveZipArchiveToDirectory(pickedDir, folderName, part.blob);
  return { filesWritten: res.filesWritten };
}
