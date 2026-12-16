import {
  downloadImage,
  type ImageAuditReport,
  type ImagePaletteColor,
} from "@/lib/image-forensics";

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN_X = 42;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;
const TOP_LIMIT = PAGE_HEIGHT - 54;
const BOTTOM_LIMIT = 46;

type EmbeddedJpeg = {
  bytes: Uint8Array;
  width: number;
  height: number;
};

type PdfPageBuilder = {
  commands: string[];
  hasImage: boolean;
};

function toPdfAscii(input: string): string {
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u00D7/g, "x")
    .replace(/\u00B7/g, " | ")
    .replace(/\u00B0/g, " deg")
    .replace(/\u2264/g, "<=")
    .replace(/\u2265/g, ">=")
    .replace(/\u2026/g, "...")
    .replace(/\u2726/g, "*")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapePdfString(input: string): string {
  const safe = toPdfAscii(input);
  return safe.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function wrapText(text: string, maxChars: number): string[] {
  const safe = toPdfAscii(text);
  if (!safe) return ["-"];
  const words = safe.split(" ");
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    if (word.length > maxChars) {
      if (current) {
        lines.push(current);
        current = "";
      }
      for (let i = 0; i < word.length; i += maxChars) {
        lines.push(word.slice(i, i + maxChars));
      }
      continue;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : ["-"];
}

function hexToPdfRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return [0.1, 0.28, 0.22];
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  if ([r, g, b].some((v) => Number.isNaN(v))) return [0.1, 0.28, 0.22];
  return [r, g, b];
}

export async function renderPdfPreviewJpeg(
  previewUrl?: string | null,
): Promise<EmbeddedJpeg | null> {
  if (!previewUrl || typeof document === "undefined" || typeof Image === "undefined") {
    return null;
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      const timeoutId = setTimeout(() => {
        element.onload = null;
        element.onerror = null;
        reject(new Error("Preview load timed out"));
      }, 4000);
      element.onload = () => {
        clearTimeout(timeoutId);
        resolve(element);
      };
      element.onerror = () => {
        clearTimeout(timeoutId);
        reject(new Error("Preview failed"));
      };
      element.src = previewUrl;
    });

    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;
    if (naturalW <= 0 || naturalH <= 0) return null;

    const maxDim = 220;
    const scale = Math.min(1, maxDim / Math.max(naturalW, naturalH));
    const width = Math.max(1, Math.round(naturalW * scale));
    const height = Math.max(1, Math.round(naturalH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof canvas.toDataURL !== "function") return null;

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const dataUrl = canvas.toDataURL("image/jpeg", 0.84);
    canvas.width = 0;
    canvas.height = 0;

    const base64 = dataUrl.split(",")[1];
    if (!base64 || typeof atob !== "function") return null;
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    return { bytes, width, height };
  } catch {
    return null;
  }
}

function drawText(
  commands: string[],
  x: number,
  y: number,
  text: string,
  options?: { font?: "F1" | "F2" | "F3"; size?: number; color?: string },
) {
  const font = options?.font ?? "F1";
  const size = options?.size ?? 9;
  const color = options?.color ?? "0.14 0.16 0.15";
  commands.push(
    `BT /${font} ${size} Tf ${color} rg 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${escapePdfString(text)}) Tj ET`,
  );
}

function appendReportPages(
  pages: PdfPageBuilder[],
  report: ImageAuditReport,
  imageRefName: string | null,
  embeddedJpeg: EmbeddedJpeg | null,
) {
  let current: PdfPageBuilder = { commands: [], hasImage: false };
  pages.push(current);
  let cursorY = TOP_LIMIT;

  const startNewPage = () => {
    current = { commands: [], hasImage: false };
    pages.push(current);
    cursorY = TOP_LIMIT;
    drawText(
      current.commands,
      MARGIN_X,
      PAGE_HEIGHT - 32,
      `STUDIO VAULT  |  A-Z ${report.mediaKind === "video" ? "VIDEO" : "IMAGE"} FORENSIC REPORT  |  ${report.filename}`,
      { font: "F2", size: 8, color: "0.42 0.46 0.44" },
    );
    current.commands.push(
      `0.85 0.88 0.86 RG 0.6 w ${MARGIN_X} ${(PAGE_HEIGHT - 39).toFixed(2)} m ${(PAGE_WIDTH - MARGIN_X).toFixed(2)} ${(PAGE_HEIGHT - 39).toFixed(2)} l S`,
    );
    cursorY = PAGE_HEIGHT - 58;
  };

  const ensureSpace = (neededHeight: number) => {
    if (cursorY - neededHeight < BOTTOM_LIMIT) {
      startNewPage();
    }
  };

  // Top dark emerald brand banner
  const bannerHeight = 58;
  const bannerY = PAGE_HEIGHT - 28 - bannerHeight;
  current.commands.push(
    `0.094 0.278 0.216 rg ${MARGIN_X} ${bannerY.toFixed(2)} ${CONTENT_WIDTH.toFixed(2)} ${bannerHeight} re f`,
  );
  drawText(
    current.commands,
    MARGIN_X + 16,
    bannerY + 37,
    `STUDIO VAULT  |  ${report.mediaKind === "video" ? "VIDEO" : "IMAGE"} A TO Z REPORT`,
    {
      font: "F2",
      size: 13,
      color: "0.98 0.99 0.98",
    },
  );
  drawText(
    current.commands,
    MARGIN_X + 16,
    bannerY + 19,
    `Generated: ${report.analyzedAt}   |   Source: ${report.sourceLabel}`,
    { font: "F1", size: 8.5, color: "0.84 0.90 0.87" },
  );
  cursorY = bannerY - 18;

  // Overview + Optional Thumbnail card
  const hasThumb = Boolean(imageRefName && embeddedJpeg);
  const thumbBoxSize = 92;
  const overviewHeight = 104;
  current.commands.push(
    `0.968 0.976 0.971 rg ${MARGIN_X} ${(cursorY - overviewHeight).toFixed(2)} ${CONTENT_WIDTH.toFixed(2)} ${overviewHeight} re f`,
  );
  current.commands.push(
    `0.84 0.87 0.85 RG 0.7 w ${MARGIN_X} ${(cursorY - overviewHeight).toFixed(2)} ${CONTENT_WIDTH.toFixed(2)} ${overviewHeight} re S`,
  );

  let textX = MARGIN_X + 12;
  if (hasThumb && embeddedJpeg && imageRefName) {
    const scale = Math.min(thumbBoxSize / embeddedJpeg.width, thumbBoxSize / embeddedJpeg.height);
    const drawW = embeddedJpeg.width * scale;
    const drawH = embeddedJpeg.height * scale;
    const imgX = MARGIN_X + 10 + (thumbBoxSize - drawW) / 2;
    const imgY = cursorY - overviewHeight + (overviewHeight - drawH) / 2;
    current.commands.push(
      `q ${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${imgX.toFixed(2)} ${imgY.toFixed(2)} cm /${imageRefName} Do Q`,
    );
    current.hasImage = true;
    textX = MARGIN_X + thumbBoxSize + 24;
  }

  const maxOverviewChars = hasThumb ? 62 : 84;
  const titleLines = wrapText(report.filename, maxOverviewChars).slice(0, 1);
  drawText(current.commands, textX, cursorY - 20, titleLines[0] ?? report.filename, {
    font: "F2",
    size: 12,
    color: "0.10 0.14 0.12",
  });
  drawText(
    current.commands,
    textX,
    cursorY - 36,
    `${report.format}  |  ${report.dimensions}  |  ${report.megapixels}  |  ${report.fileSize}`,
    { font: "F1", size: 8.8, color: "0.28 0.32 0.30" },
  );
  drawText(
    current.commands,
    textX,
    cursorY - 51,
    `Aspect: ${report.aspectRatio}  |  Density: ${report.dpi}  |  Tags: ${report.totalTagsCount} (A-Z)`,
    { font: "F1", size: 8.5, color: "0.35 0.39 0.37" },
  );
  drawText(current.commands, textX, cursorY - 68, `SHA-256: ${report.cryptographicHash}`, {
    font: "F3",
    size: 7.2,
    color: "0.20 0.24 0.22",
  });
  drawText(
    current.commands,
    textX,
    cursorY - 81,
    `Visual dHash: ${report.perceptualHash}  |  Encoding: ${report.encoding}`,
    { font: "F3", size: 7.4, color: "0.28 0.33 0.31" },
  );
  if (report.sourceUrl) {
    const urlLine = wrapText(`URL: ${report.sourceUrl}`, maxOverviewChars + 10)[0] ?? "";
    drawText(current.commands, textX, cursorY - 94, urlLine, {
      font: "F1",
      size: 7.4,
      color: "0.38 0.42 0.40",
    });
  }

  cursorY -= overviewHeight + 16;

  // Color Palette & Luminance Histogram block
  if (report.colors.palette.length > 0 || report.colors.histogram.length > 0) {
    ensureSpace(88);
    drawText(
      current.commands,
      MARGIN_X,
      cursorY,
      `COLOR ANALYSIS  (Average RGB: ${report.colors.averageRgb})`,
      { font: "F2", size: 9.5, color: "0.094 0.278 0.216" },
    );
    cursorY -= 8;
    current.commands.push(
      `0.84 0.87 0.85 RG 0.6 w ${MARGIN_X} ${cursorY.toFixed(2)} m ${(PAGE_WIDTH - MARGIN_X).toFixed(2)} ${cursorY.toFixed(2)} l S`,
    );
    cursorY -= 16;

    const palette: ImagePaletteColor[] = report.colors.palette.slice(0, 6);
    palette.forEach((swatch, idx) => {
      const colX = MARGIN_X + (idx % 3) * 124;
      const rowY = cursorY - Math.floor(idx / 3) * 24;
      const [r, g, b] = hexToPdfRgb(swatch.hex);
      current.commands.push(
        `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${colX.toFixed(2)} ${(rowY - 4).toFixed(2)} 14 14 re f`,
      );
      current.commands.push(
        `0.75 0.78 0.76 RG 0.5 w ${colX.toFixed(2)} ${(rowY - 4).toFixed(2)} 14 14 re S`,
      );
      drawText(current.commands, colX + 19, rowY + 1, `${swatch.hex} (${swatch.share}%)`, {
        font: "F3",
        size: 8,
        color: "0.18 0.22 0.20",
      });
    });

    // Luminance histogram vector bars on right side
    if (report.colors.histogram.length > 0) {
      const histValues = report.colors.histogram.map(Number);
      const histMax = Math.max(...histValues, 1);
      const histX = PAGE_WIDTH - MARGIN_X - 120;
      const histBaseY = cursorY - 28;
      const barWidth = 12;
      histValues.forEach((val, idx) => {
        const barH = Math.max(2, (val / histMax) * 34);
        const bx = histX + idx * (barWidth + 3);
        current.commands.push(
          `0.094 0.278 0.216 rg ${bx.toFixed(2)} ${histBaseY.toFixed(2)} ${barWidth} ${barH.toFixed(2)} re f`,
        );
      });
      drawText(current.commands, histX, histBaseY - 10, "Luminance distribution", {
        font: "F1",
        size: 7,
        color: "0.45 0.48 0.46",
      });
    }

    cursorY -= 58;
  }

  // Standard Pixel & Signal Forensics Summary (when computed)
  if (report.zeroHeaderDiagnosis || report.signalForensics) {
    ensureSpace(44);
    drawText(current.commands, MARGIN_X, cursorY, "PIXEL & SIGNAL FORENSICS LAB", {
      font: "F2",
      size: 9.5,
      color: "0.094 0.278 0.216",
    });
    cursorY -= 6;
    current.commands.push(
      `0.094 0.278 0.216 RG 0.8 w ${MARGIN_X} ${cursorY.toFixed(2)} m ${(PAGE_WIDTH - MARGIN_X).toFixed(2)} ${cursorY.toFixed(2)} l S`,
    );
    cursorY -= 14;
    if (report.zeroHeaderDiagnosis) {
      const diagLines = wrapText(report.zeroHeaderDiagnosis, 90);
      ensureSpace(diagLines.length * 11 + 6);
      for (const line of diagLines) {
        drawText(current.commands, MARGIN_X, cursorY, line, {
          font: "F1",
          size: 8.1,
          color: "0.35 0.24 0.12",
        });
        cursorY -= 11;
      }
      cursorY -= 4;
    }
    if (report.signalForensics) {
      const sf = report.signalForensics;
      const sigRows: Array<[string, string]> = [
        [
          "ELA Q90 (Mean / Peak)",
          `${sf.elaMeanDelta} / ${sf.elaMaxDelta} (${sf.elaHighRegionPercent}% high-error)`,
        ],
        ["8x8 JPEG Block Grid", `${sf.jpegBlockGridRatio}x boundary ratio`],
        ["Noise Floor / Edge", `${sf.noiseFloorSigma} sigma | Edge sharpness ${sf.edgeSharpness}`],
        ["LSB Bit-Plane Entropy", `${sf.lsbEntropyBits} bits/bit`],
        ["Pixel Bitrate", `${sf.bitsPerPixel} (${sf.compressionRatio})`],
        [
          "Dynamic Range & Clipping",
          `${sf.dynamicRange} | Dark ${sf.clippedShadowPercent}% / Bright ${sf.clippedHighlightPercent}%`,
        ],
        ["Smooth / Grainless Area", `${sf.flatSmoothBlockPercent}% low-noise regions`],
        ["Dimension Geometry", sf.dimensionGeometryHint],
        ["Spatial ELA Anomaly (4x4)", sf.elaSpatialAnomaly],
        ["Resampling Periodicity", sf.resamplingHint],
      ];
      for (const [k, v] of sigRows) {
        ensureSpace(14);
        drawText(current.commands, MARGIN_X, cursorY, k, {
          font: "F2",
          size: 8,
          color: "0.32 0.36 0.34",
        });
        drawText(current.commands, MARGIN_X + 150, cursorY, v, {
          font: "F1",
          size: 8.1,
          color: "0.14 0.16 0.15",
        });
        cursorY -= 12;
      }
      cursorY -= 6;
    }
  }

  // Chronological XMP / Photoshop Editing History Timeline (when present)
  if (report.historyTimeline.length > 0) {
    ensureSpace(36);
    drawText(current.commands, MARGIN_X, cursorY, "CHRONOLOGICAL EDITING HISTORY TIMELINE", {
      font: "F2",
      size: 9.5,
      color: "0.094 0.278 0.216",
    });
    cursorY -= 6;
    current.commands.push(
      `0.094 0.278 0.216 RG 0.8 w ${MARGIN_X} ${cursorY.toFixed(2)} m ${(PAGE_WIDTH - MARGIN_X).toFixed(2)} ${cursorY.toFixed(2)} l S`,
    );
    cursorY -= 14;

    for (const evt of report.historyTimeline) {
      const label = `#${evt.step} ${evt.action}`;
      const summary =
        [evt.when, evt.software, evt.details].filter(Boolean).join(" | ") || evt.action;
      const wrapped = wrapText(summary, 66);
      ensureSpace(wrapped.length * 12 + 6);
      drawText(current.commands, MARGIN_X, cursorY, label, {
        font: "F2",
        size: 8.3,
        color: "0.14 0.18 0.16",
      });
      wrapped.forEach((line, lineIdx) => {
        drawText(current.commands, MARGIN_X + 135, cursorY - lineIdx * 11, line, {
          font: "F1",
          size: 8.2,
          color: "0.24 0.27 0.25",
        });
      });
      cursorY -= wrapped.length * 11 + 6;
    }
    cursorY -= 6;
  }

  // All Forensic Sections
  for (const section of report.sections) {
    ensureSpace(34);
    drawText(current.commands, MARGIN_X, cursorY, section.title.toUpperCase(), {
      font: "F2",
      size: 9.2,
      color: "0.094 0.278 0.216",
    });
    cursorY -= 5;
    current.commands.push(
      `0.82 0.86 0.84 RG 0.6 w ${MARGIN_X} ${cursorY.toFixed(2)} m ${(PAGE_WIDTH - MARGIN_X).toFixed(2)} ${cursorY.toFixed(2)} l S`,
    );
    cursorY -= 13;

    if (section.note) {
      const noteLines = wrapText(section.note, 92);
      ensureSpace(noteLines.length * 10 + 4);
      noteLines.forEach((line) => {
        drawText(current.commands, MARGIN_X, cursorY, line, {
          font: "F1",
          size: 7.5,
          color: "0.45 0.49 0.47",
        });
        cursorY -= 10;
      });
      cursorY -= 2;
    }

    for (const item of section.values) {
      const labelLines = wrapText(item.label, 28);
      const valueLines = wrapText(item.value, 64);
      const rowLines = Math.max(labelLines.length, valueLines.length);
      ensureSpace(rowLines * 11 + 5);

      labelLines.forEach((line, idx) => {
        drawText(current.commands, MARGIN_X, cursorY - idx * 11, line, {
          font: "F2",
          size: 8,
          color: "0.32 0.36 0.34",
        });
      });
      valueLines.forEach((line, idx) => {
        drawText(current.commands, MARGIN_X + 150, cursorY - idx * 11, line, {
          font: "F1",
          size: 8.1,
          color: "0.14 0.16 0.15",
        });
      });
      cursorY -= rowLines * 11 + 4;
    }
    cursorY -= 8;
  }

  // Complete Alphabetical A-Z Metadata Registry
  if (report.allTags.length > 0) {
    ensureSpace(40);
    drawText(
      current.commands,
      MARGIN_X,
      cursorY,
      `COMPLETE EMBEDDED METADATA INDEX (A-Z  |  ${report.allTags.length} TAGS)`,
      { font: "F2", size: 9.5, color: "0.094 0.278 0.216" },
    );
    cursorY -= 5;
    current.commands.push(
      `0.094 0.278 0.216 RG 0.8 w ${MARGIN_X} ${cursorY.toFixed(2)} m ${(PAGE_WIDTH - MARGIN_X).toFixed(2)} ${cursorY.toFixed(2)} l S`,
    );
    cursorY -= 14;

    for (const tag of report.allTags) {
      const keyLines = wrapText(`${tag.key} [${tag.category}]`, 34);
      const valLines = wrapText(tag.value, 58);
      const rows = Math.max(keyLines.length, valLines.length);
      ensureSpace(rows * 10.5 + 5);

      keyLines.forEach((line, idx) => {
        drawText(current.commands, MARGIN_X, cursorY - idx * 10.5, line, {
          font: "F2",
          size: 7.7,
          color: "0.28 0.33 0.31",
        });
      });
      valLines.forEach((line, idx) => {
        drawText(current.commands, MARGIN_X + 185, cursorY - idx * 10.5, line, {
          font: "F1",
          size: 7.8,
          color: "0.14 0.16 0.15",
        });
      });
      cursorY -= rows * 10.5 + 4;
    }
  }
}

function finalizePdfDocument(
  pages: PdfPageBuilder[],
  images: Array<{ name: string; jpeg: EmbeddedJpeg }>,
): Blob {
  // Add footer page numbers on every page
  const totalPages = pages.length;
  pages.forEach((page, index) => {
    page.commands.push(
      `0.85 0.88 0.86 RG 0.5 w ${MARGIN_X} 34 m ${(PAGE_WIDTH - MARGIN_X).toFixed(2)} 34 l S`,
    );
    drawText(
      page.commands,
      MARGIN_X,
      22,
      "Studio Vault | Generated locally in your browser (zero server upload)",
      { font: "F1", size: 7.5, color: "0.46 0.50 0.48" },
    );
    drawText(page.commands, PAGE_WIDTH - MARGIN_X - 58, 22, `Page ${index + 1} of ${totalPages}`, {
      font: "F1",
      size: 7.5,
      color: "0.46 0.50 0.48",
    });
  });

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0];
  let currentOffset = 0;

  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    currentOffset += bytes.byteLength;
  };
  const pushText = (text: string) => {
    pushBytes(encoder.encode(text));
  };

  pushText("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

  const startObject = (id: number) => {
    offsets[id] = currentOffset;
    pushText(`${id} 0 obj\n`);
  };
  const endObject = () => {
    pushText("\nendobj\n");
  };

  // Object allocation:
  // 1: Catalog
  // 2: Pages
  // 3: Helvetica
  // 4: Helvetica-Bold
  // 5: Courier
  // 6..(5+images.length): Image XObjects
  // Next: Page & Content stream pairs
  const firstImageId = 6;
  const imageObjectIds = new Map<string, number>();
  images.forEach((img, idx) => {
    imageObjectIds.set(img.name, firstImageId + idx);
  });

  const firstPageObjId = firstImageId + images.length;
  const pageObjIds = pages.map((_, idx) => firstPageObjId + idx * 2);

  // 1: Catalog
  startObject(1);
  pushText("<< /Type /Catalog /Pages 2 0 R >>");
  endObject();

  // 2: Pages
  startObject(2);
  pushText(
    `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`,
  );
  endObject();

  // 3, 4, 5: Base14 standard fonts
  startObject(3);
  pushText("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  endObject();

  startObject(4);
  pushText(
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
  );
  endObject();

  startObject(5);
  pushText("<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>");
  endObject();

  // Image XObjects
  images.forEach((img) => {
    const objId = imageObjectIds.get(img.name) ?? 0;
    startObject(objId);
    pushText(
      `<< /Type /XObject /Subtype /Image /Width ${img.jpeg.width} /Height ${img.jpeg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.jpeg.bytes.byteLength} >>\nstream\n`,
    );
    pushBytes(img.jpeg.bytes);
    pushText("\nendstream");
    endObject();
  });

  const xObjectDict =
    images.length > 0
      ? ` /XObject << ${images.map((img) => `/${img.name} ${imageObjectIds.get(img.name)} 0 R`).join(" ")} >>`
      : "";

  // Pages & content streams
  pages.forEach((page, idx) => {
    const pageObjId = firstPageObjId + idx * 2;
    const contentObjId = pageObjId + 1;
    const streamBytes = encoder.encode(page.commands.join("\n"));

    startObject(pageObjId);
    pushText(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH.toFixed(2)} ${PAGE_HEIGHT.toFixed(2)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >>${xObjectDict} >> /Contents ${contentObjId} 0 R >>`,
    );
    endObject();

    startObject(contentObjId);
    pushText(`<< /Length ${streamBytes.byteLength} >>\nstream\n`);
    pushBytes(streamBytes);
    pushText("\nendstream");
    endObject();
  });

  const totalObjects = firstPageObjId + pages.length * 2;
  const xrefOffset = currentOffset;
  pushText(`xref\n0 ${totalObjects}\n`);
  pushText("0000000000 65535 f \n");
  for (let id = 1; id < totalObjects; id += 1) {
    const off = offsets[id] ?? 0;
    pushText(`${String(off).padStart(10, "0")} 00000 n \n`);
  }
  pushText(`trailer\n<< /Size ${totalObjects} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const blobParts: ArrayBuffer[] = chunks.map((chunk) => {
    const copy = new Uint8Array(chunk.byteLength);
    copy.set(chunk);
    return copy.buffer;
  });
  return new Blob(blobParts, { type: "application/pdf" });
}

export async function createImageAuditPdfBlob(
  report: ImageAuditReport,
  previewUrl?: string | null,
): Promise<Blob> {
  return createBatchImageAuditPdfBlob([{ report, previewUrl }]);
}

export async function createBatchImageAuditPdfBlob(
  items: Array<{ report: ImageAuditReport; previewUrl?: string | null | undefined }>,
): Promise<Blob> {
  const pages: PdfPageBuilder[] = [];
  const images: Array<{ name: string; jpeg: EmbeddedJpeg }> = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (!item) continue;
    const sourcePreview =
      item.report.mediaKind === "video"
        ? item.report.thumbnail
        : (item.previewUrl ?? item.report.thumbnail);
    const jpeg = await renderPdfPreviewJpeg(sourcePreview);
    let imageRef: string | null = null;
    if (jpeg) {
      imageRef = `Im${index + 1}`;
      images.push({ name: imageRef, jpeg });
    }
    appendReportPages(pages, item.report, imageRef, jpeg);
  }

  return finalizePdfDocument(pages, images);
}

export function pdfReportFilename(imageFilename: string): string {
  const stem = imageFilename.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]+/g, "-") || "image";
  return `${stem}-a-to-z-details.pdf`;
}

export async function downloadImagePdfReport(
  report: ImageAuditReport,
  previewUrl?: string | null,
): Promise<void> {
  const blob = await createImageAuditPdfBlob(report, previewUrl);
  downloadImage(blob, pdfReportFilename(report.filename));
}

export async function downloadBatchImagePdfReport(
  items: Array<{ report: ImageAuditReport; previewUrl?: string | null | undefined }>,
  filename = "studio-vault-a-to-z-image-reports.pdf",
): Promise<void> {
  const blob = await createBatchImageAuditPdfBlob(items);
  downloadImage(blob, filename);
}

export function downloadImageJsonReport(report: ImageAuditReport): void {
  const serializable: Omit<ImageAuditReport, "thumbnail"> & { thumbnail?: undefined } = {
    ...report,
    thumbnail: undefined,
  };
  delete serializable.thumbnail;
  const blob = new Blob([JSON.stringify(serializable, null, 2)], { type: "application/json" });
  const stem = report.filename.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]+/g, "-") || "image";
  downloadImage(blob, `${stem}-a-to-z-details.json`);
}
