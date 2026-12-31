import JSZip from "jszip";
import { describe, expect, it } from "vitest";

import {
  buildCleanTreeTargetPath,
  buildTreeItemsFromRawFiles,
  cleanFolderTreeToZip,
} from "@/lib/folder-cleaner";
import { extractImageStructure } from "@/lib/image-forensics";

function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("Failed reading ZIP blob"));
    reader.readAsArrayBuffer(blob);
  });
}

describe("Tree-structure folder cleaner", () => {
  it("preserves nested directory tree and applies dynamic starting name prefix", () => {
    expect(
      buildCleanTreeTargetPath("Catalog/Rings/Solitaire/01-front.jpg", {
        startingPrefix: "Aurelia Fine",
        outputFormat: "webp",
      }),
    ).toBe("Catalog/Rings/Solitaire/aurelia-fine-01-front.webp");

    expect(
      buildCleanTreeTargetPath("Catalog/Rings/Solitaire/01-front.jpg", {
        startingPrefix: "",
        outputFormat: "original",
      }),
    ).toBe("Catalog/Rings/Solitaire/01-front.jpg");
  });

  it("strips EXIF metadata across nested folders while tracking % and pending files", async () => {
    const dirtyJpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe1, 0x00, 0x06, 0x45, 0x78, 0x69, 0x66, 0xff, 0xda, 0x00, 0x04, 0x01,
      0x00, 0xaa, 0xff, 0xd9,
    ]);
    const items = buildTreeItemsFromRawFiles([
      {
        blob: new Blob([dirtyJpeg], { type: "image/jpeg" }),
        relativePath: "StoreA/Rings/emerald.jpg",
      },
      {
        blob: new Blob(["hello"], { type: "text/plain" }),
        relativePath: "StoreA/Rings/notes.txt",
      },
    ]);

    const updates: Array<{ done: number; pending: number; percent: number }> = [];
    const result = await cleanFolderTreeToZip(
      items,
      {
        stripMetadata: true,
        startingPrefix: "custom",
        outputFormat: "original",
        maxDimension: 0,
        frameMode: "original",
        includeNonImages: true,
        neutralizeTimestamps: true,
      },
      (progress) => {
        updates.push({
          done: progress.done,
          pending: progress.pending,
          percent: progress.percent,
        });
      },
    );

    expect(result.cleanedImages).toBe(1);
    expect(result.copiedOther).toBe(1);
    expect(updates.some((u) => u.pending === 1)).toBe(true);
    expect(updates.at(-1)?.percent).toBe(100);

    const archive = await JSZip.loadAsync(await readBlobAsArrayBuffer(result.blob));
    expect(archive.file("StoreA/Rings/custom-emerald.jpg")).toBeTruthy();
    expect(archive.file("StoreA/Rings/notes.txt")).toBeTruthy();

    const cleanedBytes = await archive.file("StoreA/Rings/custom-emerald.jpg")!.async("uint8array");
    const structure = extractImageStructure(cleanedBytes, "JPEG");
    expect(structure.some((s) => s.name.includes("EXIF"))).toBe(false);

    // Ensure cleaned ZIP timestamps use current calendar year/date instead of year 2000
    const now = new Date();
    const cleanedEntry = archive.file("StoreA/Rings/custom-emerald.jpg")!;
    expect(cleanedEntry.date.getUTCFullYear()).toBe(now.getFullYear());
    expect(cleanedEntry.date.getUTCMonth()).toBe(now.getMonth());
    expect(cleanedEntry.date.getUTCDate()).toBe(now.getDate());
  });

  it("imports and scrubs videos across folder trees even when outputFormat=webp and includeNonImages=false", async () => {
    const appName = new TextEncoder().encode("Chrome");
    const webm = new Uint8Array([
      0x1a,
      0x45,
      0xdf,
      0xa3,
      0x01,
      0x00,
      0x00,
      0x00,
      0x42,
      0x82,
      0x84,
      0x77,
      0x65,
      0x62,
      0x6d,
      0x4d,
      0x80,
      0x80 | appName.byteLength,
      ...appName,
    ]);
    const items = buildTreeItemsFromRawFiles([
      {
        blob: new Blob([webm], { type: "video/webm" }),
        relativePath: "ER-1/ER-OV-1.webm",
      },
      {
        blob: new Blob(["notes"], { type: "text/plain" }),
        relativePath: "ER-1/DETAIL.txt",
      },
    ]);

    const result = await cleanFolderTreeToZip(
      items,
      {
        stripMetadata: true,
        startingPrefix: "times",
        outputFormat: "webp",
        maxDimension: 0,
        frameMode: "original",
        includeNonImages: false,
        neutralizeTimestamps: true,
      },
      () => {},
    );

    expect(result.cleanedImages).toBe(1);
    const archive = await JSZip.loadAsync(await readBlobAsArrayBuffer(result.blob));
    expect(archive.file("ER-1/times-ER-OV-1.webm")).toBeTruthy();
    expect(archive.file("ER-1/DETAIL.txt")).toBeNull();
    const cleanedVideoBytes = await archive.file("ER-1/times-ER-OV-1.webm")!.async("uint8array");
    expect(new TextDecoder("latin1").decode(cleanedVideoBytes)).not.toContain("Chrome");
  });

  it("overrides top root folder cleanly when customRootFolder is specified", async () => {
    const cleanJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0x01, 0x00, 0xff, 0xd9]);
    const items = buildTreeItemsFromRawFiles([
      {
        blob: new Blob([cleanJpeg], { type: "image/jpeg" }),
        relativePath: "old-folder/ER-1/ring.jpg",
      },
    ]);

    const result = await cleanFolderTreeToZip(
      items,
      {
        stripMetadata: true,
        startingPrefix: "",
        outputFormat: "original",
        maxDimension: 0,
        frameMode: "original",
        includeNonImages: false,
        neutralizeTimestamps: true,
        customRootFolder: "Renamed Target Folder",
      },
      () => {},
    );

    expect(result.rootFolderName).toBe("Renamed Target Folder");
    const archive = await JSZip.loadAsync(await readBlobAsArrayBuffer(result.blob));
    expect(archive.file("Renamed Target Folder/ER-1/ring.jpg")).toBeTruthy();
    expect(archive.file("old-folder/ER-1/ring.jpg")).toBeNull();
  });

  it("splits cleanFolderTreeToZip into Part 1 / Part 2 ZIPs when exceeding maxPartBytes", async () => {
    const jpeg1 = new Uint8Array([0xff, 0xd8, 0xff, 0xda, ...new Array(600).fill(1), 0xff, 0xd9]);
    const jpeg2 = new Uint8Array([0xff, 0xd8, 0xff, 0xda, ...new Array(600).fill(2), 0xff, 0xd9]);
    const items = buildTreeItemsFromRawFiles([
      { blob: new Blob([jpeg1], { type: "image/jpeg" }), relativePath: "ER-1/one.jpg" },
      { blob: new Blob([jpeg2], { type: "image/jpeg" }), relativePath: "ER-1/two.jpg" },
    ]);

    const emittedFilenames: string[] = [];
    const result = await cleanFolderTreeToZip(
      items,
      {
        stripMetadata: true,
        startingPrefix: "",
        outputFormat: "original",
        maxDimension: 0,
        frameMode: "original",
        includeNonImages: false,
        neutralizeTimestamps: true,
        customRootFolder: "Huge Folder",
        maxPartBytes: 800,
        onPartReady: (part) => {
          emittedFilenames.push(part.filename);
        },
      },
      () => {},
    );

    expect(result.partCount).toBe(2);
    expect(emittedFilenames).toEqual(["Huge Folder-part-01.zip", "Huge Folder-part-02.zip"]);
  });
});
