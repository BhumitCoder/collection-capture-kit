import JSZip from "jszip";
import { describe, expect, it } from "vitest";

import { ChunkedZipWriter, formatZipPartFilename } from "@/lib/chunked-zip";

function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

describe("chunked auto-split ZIP writer", () => {
  it("formats single-part and multi-part ZIP filenames cleanly", () => {
    expect(formatZipPartFilename("3-pro-23-12.zip", 1, false)).toBe("3-pro-23-12.zip");
    expect(formatZipPartFilename("3-pro-23-12", 1, true)).toBe("3-pro-23-12-part-01.zip");
    expect(formatZipPartFilename("3-pro-23-12", 4, true)).toBe("3-pro-23-12-part-04.zip");
  });

  it("auto-splits large multi-file exports at maxPartBytes and fires onPartReady sequentially", async () => {
    const emitted: Array<{ filename: string; filesCount: number; zipFiles: string[] }> = [];
    const writer = new ChunkedZipWriter({
      baseZipName: "Large Jewelry Batch",
      maxPartBytes: 1000,
      neutralizeTimestamps: true,
      onPartReady: async (part) => {
        const loaded = await JSZip.loadAsync(await readBlobAsArrayBuffer(part.blob));
        const zipFiles = Object.keys(loaded.files).filter((k) => !loaded.files[k]?.dir);
        emitted.push({ filename: part.filename, filesCount: part.filesCount, zipFiles });
      },
    });

    // Each payload is 600 bytes -> 2 files exceed 1000 bytes -> triggers Part 1, Part 2, Part 3!
    await writer.addFile("Large Jewelry Batch/ring-1.jpg", new Uint8Array(600).fill(1));
    await writer.addFile("Large Jewelry Batch/ring-2.jpg", new Uint8Array(600).fill(2));
    await writer.addFile("Large Jewelry Batch/ring-3.jpg", new Uint8Array(600).fill(3));

    const summary = await writer.finalize();
    expect(summary.partCount).toBe(3);
    expect(summary.totalFiles).toBe(3);
    expect(summary.totalBytes).toBe(1800);
    expect(emitted.map((p) => p.filename)).toEqual([
      "Large Jewelry Batch-part-01.zip",
      "Large Jewelry Batch-part-02.zip",
      "Large Jewelry Batch-part-03.zip",
    ]);
    expect(emitted[0]?.zipFiles).toEqual(["Large Jewelry Batch/ring-1.jpg"]);
    expect(emitted[1]?.zipFiles).toEqual(["Large Jewelry Batch/ring-2.jpg"]);
    expect(emitted[2]?.zipFiles).toEqual(["Large Jewelry Batch/ring-3.jpg"]);
  });

  it("keeps standard single .zip filename when total bytes fit under maxPartBytes", async () => {
    const emittedNames: string[] = [];
    const writer = new ChunkedZipWriter({
      baseZipName: "Small Batch",
      maxPartBytes: 5000,
      onPartReady: (part) => {
        emittedNames.push(part.filename);
      },
    });

    await writer.addFile("Small Batch/a.jpg", new Uint8Array(400));
    await writer.addFile("Small Batch/b.jpg", new Uint8Array(400));
    const summary = await writer.finalize();

    expect(summary.partCount).toBe(1);
    expect(emittedNames).toEqual(["Small Batch.zip"]);
  });
});
