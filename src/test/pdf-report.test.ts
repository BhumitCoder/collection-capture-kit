import { describe, expect, it } from "vitest";

import type { ImageAuditReport } from "@/lib/image-forensics";
import { createImageAuditPdfBlob, pdfReportFilename } from "@/lib/pdf-report";

function readBlobAsText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("Could not read PDF blob"));
    reader.readAsBinaryString(blob);
  });
}

describe("A–Z PDF image audit report", () => {
  it("formats PDF output filenames cleanly", () => {
    expect(pdfReportFilename("Emerald Ring 01.jpg")).toBe("Emerald-Ring-01-a-to-z-details.pdf");
  });

  it("generates a valid multi-section PDF containing full A–Z details and editing history", async () => {
    const sampleReport: ImageAuditReport = {
      filename: "emerald-solitaire.jpg",
      format: "JPEG",
      mimeType: "image/jpeg",
      fileSize: "1.42 MB",
      rawBytesSize: 1_488_977,
      modifiedDate: "2026-12-10",
      analyzedAt: "2026-12-16 14:15:00",
      dimensions: "2000 × 2000 px",
      megapixels: "4.00 MP",
      aspectRatio: "1:1 (1.00:1)",
      resolution: "2000 × 2000 px",
      dpi: "300 DPI",
      bitDepth: "8-bit per channel (3 channels)",
      encoding: "JPEG Baseline DCT",
      sourceLabel: "Fetched URL",
      sourceUrl: "https://cdn.shopify.com/s/files/1/emerald-solitaire.jpg",
      cryptographicHash: "a".repeat(64),
      perceptualHash: "0123456789abcdef",
      totalTagsCount: 3,
      historyTimeline: [
        {
          step: 1,
          action: "created",
          when: "2026-11-01T10:00:00Z",
          software: "Adobe Photoshop 25.0",
          details: "Changed: /metadata",
        },
      ],
      allTags: [
        { key: "Copyright", value: "Times Jewels", category: "Device & editing" },
        { key: "Make", value: "SONY", category: "EXIF & camera" },
        { key: "Model", value: "ILCE-7RM5", category: "EXIF & camera" },
      ],
      sections: [
        {
          title: "Basic metadata",
          note: "File, pixel, density and container properties",
          values: [
            { label: "Filename", value: "emerald-solitaire.jpg" },
            { label: "Format", value: "JPEG" },
          ],
        },
        {
          title: "Editing history",
          note: "Chronological XMP/Photoshop history",
          values: [
            {
              label: "Step 1 · created",
              value: "2026-11-01T10:00:00Z · Adobe Photoshop 25.0",
            },
          ],
        },
      ],
      colors: {
        averageRgb: "24, 71, 55",
        palette: [{ hex: "#184737", rgb: "24, 71, 55", hsv: "160°, 66%, 28%", share: 62 }],
        histogram: ["10", "25", "40", "80", "65", "30", "12", "5"],
      },
      thumbnail: null,
      thumbnailType: "image/jpeg",
      clearCopyNote: "Re-encoded locally.",
    };

    const blob = await createImageAuditPdfBlob(sampleReport);
    expect(blob.type).toBe("application/pdf");
    expect(blob.size).toBeGreaterThan(500);

    const pdfText = await readBlobAsText(blob);
    expect(pdfText.startsWith("%PDF-1.4")).toBe(true);
    expect(pdfText.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(pdfText).toContain("xref");
    expect(pdfText).toContain("STUDIO VAULT | IMAGE A TO Z REPORT");
    expect(pdfText).toContain("emerald-solitaire.jpg");
    expect(pdfText).toContain("CHRONOLOGICAL EDITING HISTORY TIMELINE");
    expect(pdfText).toContain("Adobe Photoshop 25.0");
    expect(pdfText).toContain("COMPLETE EMBEDDED METADATA INDEX");
    expect(pdfText).toContain("ILCE-7RM5");
  });
});
