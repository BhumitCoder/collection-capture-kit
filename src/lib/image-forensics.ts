import {
  extractC2paJumbfBytes,
  parseC2paManifest,
  type C2paForensicsResult,
} from "@/lib/c2pa-forensics";
import {
  analyzeCanvasSignalForensics,
  buildZeroHeaderDiagnosis,
  computeDqtFingerprint,
  type SignalForensicsResult,
} from "@/lib/signal-forensics";
import {
  analyzeVideoFile,
  detectVideoFormat,
  stripVideoContainerMetadata,
  videoMimeTypeFromFormat,
} from "@/lib/video-forensics";

export type ImageDataSection = {
  title: string;
  note?: string;
  values: Array<{ label: string; value: string }>;
};

export type ImageTagEntry = {
  key: string;
  value: string;
  category: string;
};

export type ImageHistoryEvent = {
  step: number;
  action: string;
  when?: string;
  software?: string;
  details?: string;
};

export type ImagePaletteColor = {
  hex: string;
  rgb: string;
  hsv: string;
  share: number;
};

export type ImageAuditReport = {
  mediaKind?: "image" | "video" | undefined;
  filename: string;
  format: string;
  mimeType: string;
  fileSize: string;
  rawBytesSize: number;
  modifiedDate: string;
  analyzedAt: string;
  dimensions: string;
  megapixels: string;
  aspectRatio: string;
  resolution: string;
  dpi: string;
  bitDepth: string;
  encoding: string;
  sourceLabel: string;
  sourceUrl?: string;
  cryptographicHash: string;
  perceptualHash: string;
  totalTagsCount: number;
  historyTimeline: ImageHistoryEvent[];
  allTags: ImageTagEntry[];
  sections: ImageDataSection[];
  colors: { averageRgb: string; palette: ImagePaletteColor[]; histogram: string[] };
  signalForensics?: SignalForensicsResult;
  filmstripFrames?: string[];
  zeroHeaderDiagnosis?: string;
  thumbnail: string | null;
  thumbnailType: string;
  clearCopyNote: string;
};

const jpegMarkers = new Map<number, string>([
  [0xe0, "APP0 · JFIF"],
  [0xe1, "APP1 · EXIF / XMP"],
  [0xe2, "APP2 · ICC profile"],
  [0xe3, "APP3 · Metadata"],
  [0xec, "APP12 · Photoshop Ducky"],
  [0xed, "APP13 · IPTC / Photoshop"],
  [0xeb, "APP11 · JUMBF / C2PA"],
  [0xee, "APP14 · Adobe"],
  [0xfe, "Comment"],
]);

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function detectImageFormat(bytes: Uint8Array, mimeType = ""): string {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "JPEG";
  if (bytes[0] === 0x89 && String.fromCharCode(...bytes.slice(1, 4)) === "PNG") return "PNG";
  if (
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  ) {
    return "WebP";
  }
  if (String.fromCharCode(...bytes.slice(0, 3)) === "GIF") return "GIF";
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return "BMP";
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
    (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)
  ) {
    return "TIFF";
  }
  const ftyp = String.fromCharCode(...bytes.slice(4, 12));
  if (ftyp === "ftypavif" || ftyp === "ftypavis") return "AVIF";
  if (ftyp === "ftypheic" || ftyp === "ftypheix" || ftyp === "ftypmif1" || ftyp === "ftypmsf1") {
    return "HEIC";
  }
  if (mimeType.startsWith("image/")) return mimeType.slice(6).toUpperCase();
  return "Unknown";
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function hasTrailingJpegEoi(bytes: Uint8Array, fromOffset: number): boolean {
  for (let index = bytes.length - 2; index >= fromOffset; index -= 1) {
    if (bytes[index] === 0xff && bytes[index + 1] === 0xd9) {
      return true;
    }
  }
  return false;
}

export function extractImageStructure(
  bytes: Uint8Array,
  format: string,
): Array<{ name: string; size: number }> {
  const chunks: Array<{ name: string; size: number }> = [];

  if (format === "JPEG" && bytes[0] === 0xff && bytes[1] === 0xd8) {
    chunks.push({ name: "SOI · Start of image", size: 2 });
    let offset = 2;
    let foundEoi = false;

    while (offset + 1 < bytes.length) {
      while (offset < bytes.length && bytes[offset] !== 0xff) offset += 1;
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
      const marker = bytes[offset];
      if (marker === undefined) break;
      if (marker === 0xd9) {
        foundEoi = true;
        break;
      }
      offset += 1;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) break;

      const segmentLength = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
      if (segmentLength < 2 || offset + segmentLength > bytes.length) break;

      const name = jpegMarkers.get(marker);
      if (name) chunks.push({ name, size: segmentLength - 2 });

      if (marker === 0xda) {
        const scanStart = offset + segmentLength;
        foundEoi = hasTrailingJpegEoi(bytes, scanStart);
        const scanSize = Math.max(0, bytes.length - scanStart - (foundEoi ? 2 : 0));
        chunks.push({ name: "Image scan data", size: scanSize });
        break;
      }
      offset += segmentLength;
    }

    if (foundEoi) {
      chunks.push({ name: "EOI · End of image", size: 2 });
    }
  } else if (format === "PNG" && bytes.length >= 8) {
    let offset = 8;
    while (offset + 12 <= bytes.length) {
      const length = readUint32BE(bytes, offset);
      const name = String.fromCharCode(...bytes.slice(offset + 4, offset + 8));
      if (offset + 12 + length > bytes.length) break;
      const labelSuffix =
        name === "eXIf"
          ? " · EXIF"
          : name === "iCCP"
            ? " · ICC profile"
            : name === "caBX" || name === "c2pa"
              ? " · C2PA / JUMBF Content Credentials"
              : name === "iTXt" || name === "tEXt" || name === "zTXt"
                ? " · Text metadata"
                : "";
      chunks.push({ name: `${name}${labelSuffix}`, size: length });
      offset += length + 12;
      if (name === "IEND") break;
    }
  } else if (format === "WebP" && bytes.length >= 12) {
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const name = String.fromCharCode(...bytes.slice(offset, offset + 4));
      const length = readUint32LE(bytes, offset + 4);
      if (offset + 8 + length > bytes.length) break;
      const labelSuffix =
        name === "EXIF"
          ? " · EXIF"
          : name === "XMP "
            ? " · XMP"
            : name === "ICCP"
              ? " · ICC profile"
              : name === "C2PA" || name === "JUMB"
                ? " · C2PA / JUMBF"
                : "";
      chunks.push({ name: `${name}${labelSuffix}`, size: length });
      offset += length + (length % 2) + 8;
    }
  } else if ((format === "HEIC" || format === "AVIF") && bytes.length >= 12) {
    let offset = 0;
    while (offset + 8 <= bytes.length) {
      const rawSize = readUint32BE(bytes, offset);
      const boxType = String.fromCharCode(...bytes.slice(offset + 4, offset + 8));
      const size = rawSize === 0 ? bytes.length - offset : rawSize;
      if (size < 8 || offset + size > bytes.length) break;
      chunks.push({ name: `ISOBMFF · ${boxType}`, size });
      offset += size;
    }
  } else if (format === "BMP" && bytes.length >= 14) {
    chunks.push({ name: "BMP File & DIB Header", size: Math.min(bytes.length, 54) });
    chunks.push({ name: "BMP Pixel Raster", size: Math.max(0, bytes.length - 54) });
  } else if (format === "TIFF" && bytes.length >= 8) {
    chunks.push({ name: "TIFF Header & IFD Stream", size: bytes.length });
  }

  return chunks;
}

function displayValue(value: unknown): string {
  if (value instanceof Uint8Array) return `${value.byteLength} bytes`;
  if (value instanceof ArrayBuffer) return `${value.byteLength} bytes`;
  if (Array.isArray(value)) return value.map(displayValue).join(", ");
  if (value instanceof Date) return value.toLocaleString();
  if (typeof value === "object" && value !== null) {
    return Object.entries(value)
      .map(([key, item]) => `${key}: ${displayValue(item)}`)
      .join(" · ");
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(Number(value.toFixed(5)));
  return String(value);
}

function exifEntries(metadata: Record<string, unknown> | null) {
  return Object.entries(metadata ?? {})
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([label, value]) => ({ label, value: displayValue(value) }));
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim();
}

function readXmlAttribute(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = attrs.match(new RegExp(`\\b${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
  const raw = match?.[1] ?? match?.[2];
  return raw ? decodeXmlEntities(raw) : undefined;
}

function readXmlElementText(xml: string, tagName: string): string | undefined {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = xml.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped}>`, "i"));
  if (!match?.[1]) return undefined;
  const inner = match[1]
    .replace(/<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>/gi, (_, item: string) => `${item}, `)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .replace(/,\s*$/, "");
  const cleaned = decodeXmlEntities(inner);
  return cleaned || undefined;
}

export type XmpForensics = {
  fields: Array<{ key: string; value: string }>;
  historyTimeline: ImageHistoryEvent[];
};

function extractReassembledXmpText(bytes: Uint8Array): string {
  // Reassemble standard JPEG APP1 XMP + ExtendedXMP chunks so long >65KB Photoshop histories never tear mid-tag.
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const stdChunks: string[] = [];
    const extChunks: Array<{ offset: number; chunk: Uint8Array }> = [];
    let offset = 2;
    while (offset + 1 < bytes.length) {
      while (offset < bytes.length && bytes[offset] !== 0xff) offset += 1;
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
      const marker = bytes[offset];
      if (marker === undefined || marker === 0xd9 || marker === 0xda) break;
      offset += 1;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) break;
      const segLen = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
      if (segLen < 2 || offset + segLen > bytes.length) break;

      if (marker === 0xe1 && segLen > 32) {
        const payload = bytes.subarray(offset + 2, offset + segLen);
        const head36 = new TextDecoder("latin1").decode(
          payload.subarray(0, Math.min(36, payload.length)),
        );
        if (head36.startsWith("http://ns.adobe.com/xap/1.0/\0")) {
          stdChunks.push(new TextDecoder("utf-8", { fatal: false }).decode(payload.subarray(29)));
        } else if (
          head36.startsWith("http://ns.adobe.com/xmp/extension/\0") &&
          payload.length > 75
        ) {
          // 35-byte header + 32-byte GUID + 4-byte fullLen + 4-byte chunkOffset = 75 bytes
          const chunkOffset = readUint32BE(payload, 71);
          extChunks.push({ offset: chunkOffset, chunk: payload.subarray(75) });
        }
      }
      offset += segLen;
    }

    if (extChunks.length > 0) {
      extChunks.sort((a, b) => a.offset - b.offset);
      const totalExt = extChunks.reduce((sum, c) => sum + c.chunk.byteLength, 0);
      const merged = new Uint8Array(totalExt);
      let pos = 0;
      for (const part of extChunks) {
        merged.set(part.chunk, pos);
        pos += part.chunk.byteLength;
      }
      stdChunks.push(new TextDecoder("utf-8", { fatal: false }).decode(merged));
    }

    if (stdChunks.length > 0) {
      return stdChunks.join("\n");
    }
  }

  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

export function extractXmpForensics(bytes: Uint8Array): XmpForensics {
  const fields: Array<{ key: string; value: string }> = [];
  const historyTimeline: ImageHistoryEvent[] = [];

  if (bytes.length === 0) return { fields, historyTimeline };
  const text = extractReassembledXmpText(bytes);
  const packetMatches = [...text.matchAll(/<rdf:RDF\b[^>]*>[\s\S]*?<\/rdf:RDF>/gi)];
  const fallbackMatch =
    packetMatches.length === 0 ? text.match(/<(?:x:xmpmeta|rdf:RDF)\b[\s\S]{0,256000}/i) : null;
  const xmp =
    packetMatches.length > 0
      ? packetMatches.map((m) => m[0]).join("\n")
      : (fallbackMatch?.[0] ?? text);
  if (!/<(?:x:xmpmeta|rdf:RDF|stEvt:|xmpMM:|xmp:|photoshop:|dc:|crs:)/i.test(xmp)) {
    return { fields, historyTimeline };
  }

  const seenKeys = new Set<string>();
  const pushField = (key: string, value: string | undefined) => {
    const cleaned = value?.trim();
    if (!cleaned || seenKeys.has(key.toLowerCase())) return;
    seenKeys.add(key.toLowerCase());
    fields.push({ key, value: cleaned });
  };

  // Format <xmpMM:DerivedFrom ... /> nicely when present
  const derivedMatch = xmp.match(
    /<xmpMM:DerivedFrom\b([^>]*)(?:\/>|>([\s\S]*?)<\/xmpMM:DerivedFrom>)/i,
  );
  if (derivedMatch) {
    const dAttrs = derivedMatch[1] ?? "";
    const dBody = derivedMatch[2] ?? "";
    const inst =
      readXmlAttribute(dAttrs, "stRef:instanceID") ?? readXmlElementText(dBody, "stRef:instanceID");
    const doc =
      readXmlAttribute(dAttrs, "stRef:documentID") ?? readXmlElementText(dBody, "stRef:documentID");
    const orig =
      readXmlAttribute(dAttrs, "stRef:originalDocumentID") ??
      readXmlElementText(dBody, "stRef:originalDocumentID");
    const parts = [
      inst ? `instanceID: ${inst}` : "",
      doc ? `documentID: ${doc}` : "",
      orig ? `originalDocumentID: ${orig}` : "",
    ].filter(Boolean);
    if (parts.length > 0) pushField("xmpMM:DerivedFrom", parts.join(" · "));
  }

  // Extract priority XMP tags first
  const priorityXmpTags = [
    "xmp:CreatorTool",
    "xmp:CreateDate",
    "xmp:ModifyDate",
    "xmp:MetadataDate",
    "xmpMM:DocumentID",
    "xmpMM:OriginalDocumentID",
    "xmpMM:InstanceID",
    "photoshop:History",
    "photoshop:Credit",
    "photoshop:Source",
    "dc:title",
    "dc:description",
    "dc:creator",
    "dc:rights",
    "dc:subject",
    "Iptc4xmpExt:DigitalSourceType",
    "xmpRights:WebStatement",
    "plus:LicensorURL",
  ];
  for (const tag of priorityXmpTags) {
    pushField(tag, readXmlElementText(xmp, tag) ?? readXmlAttribute(xmp, tag));
  }

  // Dynamically scan all <rdf:Description ...> attributes & child elements (Camera Raw crs:, aux:, exif:, tiff:, lr:, etc.)
  const allowedPrefixes =
    /^(xmp|xmpMM|xmpRights|photoshop|dc|tiff|exif|exifEX|aux|crs|lr|Iptc4xmpCore|Iptc4xmpExt|plus|stRef|c2pa|GIMP|mediapro|dwc):([A-Za-z0-9_]+)$/i;
  const descAttrRegex = /\s([a-zA-Z0-9]+:[a-zA-Z0-9_]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let attrMatch: RegExpExecArray | null;
  while ((attrMatch = descAttrRegex.exec(xmp)) !== null) {
    const key = attrMatch[1] ?? "";
    const rawVal = attrMatch[2] ?? attrMatch[3] ?? "";
    if (allowedPrefixes.test(key) && rawVal) {
      pushField(key, decodeXmlEntities(rawVal));
    }
  }

  const elemRegex = /<([a-zA-Z0-9]+:[a-zA-Z0-9_]+)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g;
  let elemMatch: RegExpExecArray | null;
  while ((elemMatch = elemRegex.exec(xmp)) !== null) {
    const key = elemMatch[1] ?? "";
    if (
      key.toLowerCase() === "xmpmm:history" ||
      key.toLowerCase() === "xmpmm:derivedfrom" ||
      !allowedPrefixes.test(key)
    ) {
      continue;
    }
    const rawBody = (elemMatch[2] ?? "")
      .replace(/<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>/gi, (_, item: string) => `${item}, `)
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .replace(/,\s*$/, "");
    pushField(key, decodeXmlEntities(rawBody));
  }

  // Parse chronological <xmpMM:History> <rdf:li ...> entries
  const historyMatch = xmp.match(/<xmpMM:History\b[^>]*>([\s\S]*?)<\/xmpMM:History>/i);
  if (historyMatch?.[1]) {
    const liPattern = /<rdf:li\b([^>]*)(?:\/>|>([\s\S]*?)<\/rdf:li>)/gi;
    let step = 1;
    let match: RegExpExecArray | null;
    while ((match = liPattern.exec(historyMatch[1])) !== null) {
      const attrs = match[1] ?? "";
      const body = match[2] ?? "";
      const combinedAttrSource = `${attrs} ${body}`;
      const action =
        readXmlAttribute(combinedAttrSource, "stEvt:action") ??
        readXmlElementText(body, "stEvt:action");
      const when =
        readXmlAttribute(combinedAttrSource, "stEvt:when") ??
        readXmlElementText(body, "stEvt:when");
      const software =
        readXmlAttribute(combinedAttrSource, "stEvt:softwareAgent") ??
        readXmlElementText(body, "stEvt:softwareAgent");
      const changed =
        readXmlAttribute(combinedAttrSource, "stEvt:changed") ??
        readXmlElementText(body, "stEvt:changed");
      const parameters =
        readXmlAttribute(combinedAttrSource, "stEvt:parameters") ??
        readXmlElementText(body, "stEvt:parameters");
      const instanceId =
        readXmlAttribute(combinedAttrSource, "stEvt:instanceID") ??
        readXmlElementText(body, "stEvt:instanceID");

      if (action || when || software || changed || parameters) {
        const detailParts = [
          changed ? `Changed: ${changed}` : "",
          parameters ? `Params: ${parameters}` : "",
          instanceId ? `Instance: ${instanceId}` : "",
        ].filter(Boolean);
        historyTimeline.push({
          step,
          action: action ?? "modified",
          ...(when ? { when } : {}),
          ...(software ? { software } : {}),
          ...(detailParts.length > 0 ? { details: detailParts.join(" · ") } : {}),
        });
        step += 1;
      }
    }
  }

  // Also capture Photoshop plain-text History log entries if present
  const psHistory = fields.find((f) => f.key === "photoshop:History")?.value;
  if (psHistory) {
    const lines = psHistory
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    lines.forEach((line) => {
      historyTimeline.push({
        step: historyTimeline.length + 1,
        action: "Photoshop History",
        details: line,
      });
    });
  }

  return { fields, historyTimeline };
}

const IJG_LUMA_Q50 = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113,
  92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];

function estimateJpegQualityFromDqt(table: Uint8Array): number | null {
  if (table.length < 64) return null;
  let sumRatio = 0;
  for (let i = 0; i < 64; i += 1) {
    const q50 = IJG_LUMA_Q50[i] ?? 16;
    sumRatio += (table[i] ?? 16) / q50;
  }
  const avgScale = (sumRatio / 64) * 100;
  if (!Number.isFinite(avgScale) || avgScale <= 0) return null;
  const q = avgScale <= 100 ? (200 - avgScale) / 2 : 5000 / avgScale;
  return Math.max(1, Math.min(100, Math.round(q)));
}

type ContainerDetails = {
  dpi: string;
  bitDepth: string;
  encoding: string;
  textEntries: Array<{ key: string; value: string; category: string }>;
  hasC2paBox: boolean;
  chromaSubsampling: string;
  jpegQuality: string;
  trailingBytes: number;
};

function parseIccProfileBytes(
  icc: Uint8Array,
): Array<{ key: string; value: string; category: string }> {
  const entries: Array<{ key: string; value: string; category: string }> = [];
  if (icc.length < 132) return entries;
  const acsp = String.fromCharCode(icc[36] ?? 0, icc[37] ?? 0, icc[38] ?? 0, icc[39] ?? 0);
  if (acsp !== "acsp") return entries;

  const verMajor = icc[8] ?? 0;
  const verMinor = ((icc[9] ?? 0) >> 4) & 0x0f;
  const colorSpace = String.fromCharCode(
    icc[16] ?? 0,
    icc[17] ?? 0,
    icc[18] ?? 0,
    icc[19] ?? 0,
  ).trim();
  const creatorCode = String.fromCharCode(
    icc[80] ?? 0,
    icc[81] ?? 0,
    icc[82] ?? 0,
    icc[83] ?? 0,
  ).trim();
  const intentIdx = readUint32BE(icc, 64);
  const intents = [
    "Perceptual",
    "Media-relative colorimetric",
    "Saturation",
    "ICC-absolute colorimetric",
  ];

  entries.push({
    key: "ICC Profile Version",
    value: `${verMajor}.${verMinor}`,
    category: "Color profile",
  });
  if (colorSpace)
    entries.push({ key: "ICC Color Space", value: colorSpace, category: "Color profile" });
  if (intents[intentIdx])
    entries.push({
      key: "ICC Rendering Intent",
      value: intents[intentIdx] ?? "",
      category: "Color profile",
    });
  if (creatorCode && /^[A-Za-z0-9]{2,4}$/.test(creatorCode)) {
    const friendlyCreator =
      creatorCode === "GOOG"
        ? "Google Inc. (GOOG)"
        : creatorCode === "ADBE"
          ? "Adobe Systems (ADBE)"
          : creatorCode === "APPL"
            ? "Apple Inc. (APPL)"
            : creatorCode === "MSFT"
              ? "Microsoft (MSFT)"
              : creatorCode;
    entries.push({ key: "ICC Profile Creator", value: friendlyCreator, category: "Color profile" });
  }

  const yr = ((icc[24] ?? 0) << 8) | (icc[25] ?? 0);
  const mo = ((icc[26] ?? 0) << 8) | (icc[27] ?? 0);
  const dy = ((icc[28] ?? 0) << 8) | (icc[29] ?? 0);
  if (yr >= 1990 && yr <= 2100 && mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
    entries.push({
      key: "ICC ProfileDateTime",
      value: `${yr}-${String(mo).padStart(2, "0")}-${String(dy).padStart(2, "0")}`,
      category: "Color profile",
    });
  }

  const tagCount = Math.min(64, readUint32BE(icc, 128));
  for (let i = 0; i < tagCount; i += 1) {
    const tOff = 132 + i * 12;
    if (tOff + 12 > icc.length) break;
    const sig = String.fromCharCode(
      icc[tOff] ?? 0,
      icc[tOff + 1] ?? 0,
      icc[tOff + 2] ?? 0,
      icc[tOff + 3] ?? 0,
    );
    const dOff = readUint32BE(icc, tOff + 4);
    const dSize = readUint32BE(icc, tOff + 8);
    if (
      (sig === "desc" || sig === "cprt") &&
      dOff + 12 <= icc.length &&
      dOff + dSize <= icc.length
    ) {
      const tagType = String.fromCharCode(
        icc[dOff] ?? 0,
        icc[dOff + 1] ?? 0,
        icc[dOff + 2] ?? 0,
        icc[dOff + 3] ?? 0,
      );
      let decoded = "";
      if (tagType === "mluc" && dOff + 28 <= icc.length) {
        const strLen = readUint32BE(icc, dOff + 20);
        const strOff = readUint32BE(icc, dOff + 24);
        if (dOff + strOff + strLen <= icc.length && strLen > 0) {
          decoded = new TextDecoder("utf-16be", { fatal: false })
            .decode(icc.subarray(dOff + strOff, dOff + strOff + strLen))
            .replace(/[^A-Za-z0-9 .,:()_-]/g, "")
            .trim();
        }
      } else if ((tagType === "desc" || tagType === "text") && dOff + 12 < icc.length) {
        const start = tagType === "desc" ? dOff + 12 : dOff + 8;
        decoded = new TextDecoder("latin1")
          .decode(icc.subarray(start, Math.min(icc.length, dOff + dSize)))
          .replace(/[^A-Za-z0-9 .,:()_-]/g, "")
          .trim();
      }
      if (decoded) {
        entries.push({
          key: sig === "desc" ? "ICC Profile Description" : "ICC Profile Copyright",
          value: decoded,
          category: "Color profile",
        });
      }
    }
  }
  return entries;
}

const TIFF_IFD_TAGS: Record<number, { key: string; category: string }> = {
  0x010f: { key: "Make", category: "EXIF & camera" },
  0x0110: { key: "Model", category: "EXIF & camera" },
  0x0112: { key: "Orientation", category: "EXIF & camera" },
  0x0131: { key: "Software", category: "Device & editing" },
  0x0132: { key: "ModifyDate", category: "Dates & times" },
  0x013b: { key: "Artist", category: "Device & editing" },
  0x8298: { key: "Copyright", category: "Device & editing" },
  0x9003: { key: "DateTimeOriginal", category: "Dates & times" },
  0x9004: { key: "CreateDate", category: "Dates & times" },
  0x829a: { key: "ExposureTime", category: "EXIF & camera" },
  0x829d: { key: "FNumber", category: "EXIF & camera" },
  0x8827: { key: "ISO", category: "EXIF & camera" },
  0x920a: { key: "FocalLength", category: "EXIF & camera" },
  0xa434: { key: "LensModel", category: "EXIF & camera" },
  0xa431: { key: "SerialNumber", category: "EXIF & camera" },
};

/**
 * Pure-TS TIFF IFD0 + ExifIFD + GPS IFD fallback parser for raw TIFF headers,
 * WebP `EXIF` chunks, PNG `eXIf` chunks, and HEIC/AVIF `Exif` items.
 */
export function extractTiffExifEntries(
  rawBytes: Uint8Array,
): Array<{ key: string; value: string; category: string }> {
  const entries: Array<{ key: string; value: string; category: string }> = [];
  if (rawBytes.length < 14) return entries;

  // Strip optional 6-byte "Exif\0\0" prefix (or HEIC 4-byte exif_tiff_header_offset prefix)
  let tiffStart = 0;
  if (
    rawBytes[0] === 0x45 &&
    rawBytes[1] === 0x78 &&
    rawBytes[2] === 0x69 &&
    rawBytes[3] === 0x66 &&
    rawBytes[4] === 0 &&
    rawBytes[5] === 0
  ) {
    tiffStart = 6;
  } else {
    for (let i = 0; i <= Math.min(16, rawBytes.length - 8); i += 1) {
      const a = rawBytes[i];
      const b = rawBytes[i + 1];
      const c = rawBytes[i + 2];
      const d = rawBytes[i + 3];
      if (
        (a === 0x49 && b === 0x49 && c === 0x2a && d === 0x00) ||
        (a === 0x4d && b === 0x4d && c === 0x00 && d === 0x2a)
      ) {
        tiffStart = i;
        break;
      }
    }
  }

  const tiff = rawBytes.subarray(tiffStart);
  if (tiff.length < 8) return entries;
  const littleEndian = tiff[0] === 0x49 && tiff[1] === 0x49 && tiff[2] === 0x2a && tiff[3] === 0x00;
  const bigEndian = tiff[0] === 0x4d && tiff[1] === 0x4d && tiff[2] === 0x00 && tiff[3] === 0x2a;
  if (!littleEndian && !bigEndian) return entries;

  const u16 = (off: number) =>
    littleEndian
      ? (tiff[off] ?? 0) | ((tiff[off + 1] ?? 0) << 8)
      : ((tiff[off] ?? 0) << 8) | (tiff[off + 1] ?? 0);
  const u32 = (off: number) =>
    littleEndian
      ? ((tiff[off] ?? 0) |
          ((tiff[off + 1] ?? 0) << 8) |
          ((tiff[off + 2] ?? 0) << 16) |
          ((tiff[off + 3] ?? 0) << 24)) >>>
        0
      : (((tiff[off] ?? 0) << 24) |
          ((tiff[off + 1] ?? 0) << 16) |
          ((tiff[off + 2] ?? 0) << 8) |
          (tiff[off + 3] ?? 0)) >>>
        0;

  const typeSizes: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
  const readValueBytes = (
    type: number,
    count: number,
    valueOrOffsetPos: number,
  ): Uint8Array | null => {
    const unit = typeSizes[type] ?? 1;
    const total = unit * count;
    if (total <= 0 || total > 4096) return null;
    if (total <= 4) return tiff.subarray(valueOrOffsetPos, valueOrOffsetPos + total);
    const valOffset = u32(valueOrOffsetPos);
    if (valOffset + total > tiff.length) return null;
    return tiff.subarray(valOffset, valOffset + total);
  };

  let gpsLatRef = "N";
  let gpsLonRef = "E";
  let gpsLatDeg: number | null = null;
  let gpsLonDeg: number | null = null;
  let exifIfdOffset = 0;
  let gpsIfdOffset = 0;

  const readIfd = (ifdOffset: number, kind: "ifd0" | "exif" | "gps") => {
    if (ifdOffset <= 0 || ifdOffset + 2 > tiff.length) return;
    const count = Math.min(256, u16(ifdOffset));
    for (let i = 0; i < count; i += 1) {
      const eOff = ifdOffset + 2 + i * 12;
      if (eOff + 12 > tiff.length) break;
      const tag = u16(eOff);
      const type = u16(eOff + 2);
      const valCount = u32(eOff + 4);
      const rawValPos = eOff + 8;

      if (kind === "ifd0" && tag === 0x8769) {
        exifIfdOffset = u32(rawValPos);
        continue;
      }
      if (kind === "ifd0" && tag === 0x8825) {
        gpsIfdOffset = u32(rawValPos);
        continue;
      }

      if (kind === "gps") {
        const vb = readValueBytes(type, valCount, rawValPos);
        if (!vb) continue;
        if (tag === 0x0001) {
          gpsLatRef = String.fromCharCode(vb[0] ?? 78).toUpperCase();
        } else if (tag === 0x0003) {
          gpsLonRef = String.fromCharCode(vb[0] ?? 69).toUpperCase();
        } else if (
          (tag === 0x0002 || tag === 0x0004) &&
          type === 5 &&
          valCount >= 3 &&
          vb.length >= 24
        ) {
          const readRatAt = (pos: number) => {
            const sub = vb.subarray(pos, pos + 8);
            const num = littleEndian
              ? ((sub[0] ?? 0) |
                  ((sub[1] ?? 0) << 8) |
                  ((sub[2] ?? 0) << 16) |
                  ((sub[3] ?? 0) << 24)) >>>
                0
              : (((sub[0] ?? 0) << 24) |
                  ((sub[1] ?? 0) << 16) |
                  ((sub[2] ?? 0) << 8) |
                  (sub[3] ?? 0)) >>>
                0;
            const den = littleEndian
              ? ((sub[4] ?? 0) |
                  ((sub[5] ?? 0) << 8) |
                  ((sub[6] ?? 0) << 16) |
                  ((sub[7] ?? 0) << 24)) >>>
                0
              : (((sub[4] ?? 0) << 24) |
                  ((sub[5] ?? 0) << 16) |
                  ((sub[6] ?? 0) << 8) |
                  (sub[7] ?? 0)) >>>
                0;
            return den > 0 ? num / den : 0;
          };
          const deg = readRatAt(0) + readRatAt(8) / 60 + readRatAt(16) / 3600;
          if (tag === 0x0002) gpsLatDeg = deg;
          else gpsLonDeg = deg;
        }
        continue;
      }

      const spec = TIFF_IFD_TAGS[tag];
      if (!spec) continue;
      if (type === 2) {
        const vb = readValueBytes(type, valCount, rawValPos);
        if (!vb) continue;
        const str = new TextDecoder("utf-8", { fatal: false }).decode(vb).replace(/\0/g, "").trim();
        if (str) entries.push({ key: spec.key, value: str, category: spec.category });
      } else if (type === 3 && valCount === 1) {
        const num = u16(rawValPos);
        entries.push({ key: spec.key, value: String(num), category: spec.category });
      } else if (type === 5 && valCount === 1) {
        const vb = readValueBytes(type, valCount, rawValPos);
        if (vb && vb.length >= 8) {
          const num = littleEndian
            ? ((vb[0] ?? 0) | ((vb[1] ?? 0) << 8) | ((vb[2] ?? 0) << 16) | ((vb[3] ?? 0) << 24)) >>>
              0
            : (((vb[0] ?? 0) << 24) | ((vb[1] ?? 0) << 16) | ((vb[2] ?? 0) << 8) | (vb[3] ?? 0)) >>>
              0;
          const den = littleEndian
            ? ((vb[4] ?? 0) | ((vb[5] ?? 0) << 8) | ((vb[6] ?? 0) << 16) | ((vb[7] ?? 0) << 24)) >>>
              0
            : (((vb[4] ?? 0) << 24) | ((vb[5] ?? 0) << 16) | ((vb[6] ?? 0) << 8) | (vb[7] ?? 0)) >>>
              0;
          if (den > 0) {
            const val = num / den;
            entries.push({
              key: spec.key,
              value:
                tag === 0x829a && val < 1
                  ? `1/${Math.round(1 / val)} s`
                  : `${Number(val.toFixed(2))}`,
              category: spec.category,
            });
          }
        }
      }
    }
  };

  readIfd(u32(4), "ifd0");
  if (exifIfdOffset > 0) readIfd(exifIfdOffset, "exif");
  if (gpsIfdOffset > 0) readIfd(gpsIfdOffset, "gps");

  if (gpsLatDeg !== null && gpsLonDeg !== null) {
    const lat = gpsLatRef === "S" ? -gpsLatDeg : gpsLatDeg;
    const lon = gpsLonRef === "W" ? -gpsLonDeg : gpsLonDeg;
    entries.push({
      key: "GPS Coordinates",
      value: `${lat.toFixed(6)}, ${lon.toFixed(6)}`,
      category: "GPS location",
    });
  }

  return entries;
}

function extractCarvedBinaryStrings(
  slice: Uint8Array,
  sourceLabel: string,
): Array<{ key: string; value: string; category: string }> {
  if (slice.length < 6) return [];
  const text = new TextDecoder("latin1").decode(slice.subarray(0, Math.min(slice.length, 32_768)));
  const matches = text.match(/[\x20-\x7E]{6,}/g) ?? [];
  const interesting = matches
    .filter((m) =>
      /prompt|model|seed|sampler|steps|cfg|openai|dall-e|chatgpt|gemini|imagen|midjourney|firefly|flux|comfy|stable|adobe|photoshop|lightroom|canva|figma|c2pa|http|20[0-3]\d[-/:]\d{2}|creator|copyright|json/i.test(
        m,
      ),
    )
    .slice(0, 4);
  if (interesting.length === 0) return [];
  return [
    {
      key: `Carved Binary Clue (${sourceLabel})`,
      value: interesting.join(" | ").slice(0, 320),
      category: "Embedded Text",
    },
  ];
}

export function extractContainerDetails(bytes: Uint8Array, format: string): ContainerDetails {
  let dpi = "Not specified";
  let bitDepth = "Standard";
  let encoding = format || "Unknown";
  const textEntries: Array<{ key: string; value: string; category: string }> = [];
  let hasC2paBox = false;
  let chromaSubsampling = "Not applicable";
  let jpegQuality = "Not applicable";
  let trailingBytes = 0;

  if (format === "JPEG" && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const iccChunks: Array<{ seq: number; data: Uint8Array }> = [];
    let dhtTableCount = 0;
    let dhtHash = 0x811c9dc5;
    let offset = 2;
    while (offset + 1 < bytes.length) {
      while (offset < bytes.length && bytes[offset] !== 0xff) offset += 1;
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
      const marker = bytes[offset];
      if (marker === undefined || marker === 0xd9) break;
      offset += 1;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) break;
      const segmentLength = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
      if (segmentLength < 2 || offset + segmentLength > bytes.length) break;

      const payloadStart = offset + 2;
      const payload = bytes.subarray(payloadStart, offset + segmentLength);

      if (marker === 0xe0 && payload.length >= 12) {
        const isJfif =
          payload[0] === 0x4a &&
          payload[1] === 0x46 &&
          payload[2] === 0x49 &&
          payload[3] === 0x46 &&
          payload[4] === 0x00;
        if (isJfif) {
          const unit = payload[7] ?? 0;
          const xDensity = ((payload[8] ?? 0) << 8) | (payload[9] ?? 0);
          const yDensity = ((payload[10] ?? 0) << 8) | (payload[11] ?? 0);
          if (unit === 1 && xDensity > 0) {
            dpi = xDensity === yDensity ? `${xDensity} DPI` : `${xDensity} × ${yDensity} DPI`;
          } else if (unit === 2 && xDensity > 0) {
            const xDpi = Math.round(xDensity * 2.54);
            const yDpi = Math.round(yDensity * 2.54);
            dpi = xDpi === yDpi ? `${xDpi} DPI (from px/cm)` : `${xDpi} × ${yDpi} DPI`;
          }
          textEntries.push({
            key: "JFIF Version",
            value: `${payload[5] ?? 1}.${String(payload[6] ?? 0).padStart(2, "0")}`,
            category: "Container",
          });
        }
      } else if ((marker === 0xc0 || marker === 0xc2) && payload.length >= 6) {
        const precision = payload[0] ?? 8;
        const components = payload[5] ?? 3;
        encoding = marker === 0xc2 ? "JPEG Progressive DCT" : "JPEG Baseline DCT";
        bitDepth = `${precision}-bit per channel (${components} channels)`;
        if (components === 1) {
          chromaSubsampling = "Grayscale (1 channel)";
        } else if (components >= 3 && payload.length >= 9) {
          const ySampling = payload[7] ?? 0x11;
          const cbSampling = payload[10] ?? 0x11;
          const hY = (ySampling >> 4) & 0x0f;
          const vY = ySampling & 0x0f;
          const hC = (cbSampling >> 4) & 0x0f;
          const vC = cbSampling & 0x0f;
          if (hY === 2 && vY === 2 && hC === 1 && vC === 1) chromaSubsampling = "4:2:0";
          else if (hY === 2 && vY === 1 && hC === 1 && vC === 1) chromaSubsampling = "4:2:2";
          else if (hY === 1 && vY === 1 && hC === 1 && vC === 1) chromaSubsampling = "4:4:4";
          else chromaSubsampling = `${hY}x${vY} / ${hC}x${vC}`;
        }
      } else if (marker === 0xc4 && payload.length >= 17) {
        let p = 0;
        while (p + 17 <= payload.length) {
          dhtTableCount += 1;
          let countSum = 0;
          for (let k = 1; k <= 16; k += 1) countSum += payload[p + k] ?? 0;
          const endTbl = Math.min(payload.length, p + 17 + countSum);
          for (let j = p; j < endTbl; j += 1) {
            dhtHash ^= payload[j] ?? 0;
            dhtHash = Math.imul(dhtHash, 0x01000193) >>> 0;
          }
          p = endTbl;
        }
      } else if (marker === 0xdb && payload.length >= 65) {
        let p = 0;
        while (p + 65 <= payload.length) {
          const pqTq = payload[p] ?? 0;
          const tq = pqTq & 0x0f;
          const precisionBytes = pqTq >> 4 > 0 ? 2 : 1;
          const tblBytes = 64 * precisionBytes;
          if (p + 1 + tblBytes > payload.length) break;
          if (tq === 0 && precisionBytes === 1 && jpegQuality === "Not applicable") {
            const dqtSig = computeDqtFingerprint(payload.subarray(p + 1, p + 65));
            const est = estimateJpegQualityFromDqt(payload.subarray(p + 1, p + 65));
            const finalQ = est ?? dqtSig.estimatedQuality;
            if (finalQ !== null) jpegQuality = `~${finalQ}% (DQT Luminance)`;
            textEntries.push({
              key: "JPEG DQT Signature (Luma)",
              value: `${dqtSig.encoderHint} · Hash ${dqtSig.checksum}`,
              category: "Container",
            });
          } else if (tq === 1 && precisionBytes === 1) {
            const cSig = computeDqtFingerprint(payload.subarray(p + 1, p + 65));
            textEntries.push({
              key: "JPEG DQT Signature (Chroma)",
              value: `Chroma sum ${cSig.lumaSum} · Hash ${cSig.checksum}`,
              category: "Container",
            });
          }
          p += 1 + tblBytes;
        }
      } else if (marker === 0xdd && payload.length >= 2) {
        const restartInterval = ((payload[0] ?? 0) << 8) | (payload[1] ?? 0);
        if (restartInterval > 0) {
          textEntries.push({
            key: "JPEG Restart Interval (DRI)",
            value: `${restartInterval} MCUs`,
            category: "Container",
          });
        }
      } else if (marker === 0xec && payload.length >= 10) {
        const sig = new TextDecoder("latin1").decode(payload.subarray(0, 5));
        if (sig === "Ducky") {
          let pos = 5;
          while (pos + 4 <= payload.length) {
            const tagId = ((payload[pos] ?? 0) << 8) | (payload[pos + 1] ?? 0);
            const len = ((payload[pos + 2] ?? 0) << 8) | (payload[pos + 3] ?? 0);
            pos += 4;
            if (tagId === 0 || len === 0 || pos + len > payload.length) break;
            if (tagId === 1 && len >= 4) {
              const duckyQuality = readUint32BE(payload, pos);
              textEntries.push({
                key: "Photoshop Save-For-Web Quality",
                value: `${duckyQuality}% (APP12 Ducky)`,
                category: "Device & editing",
              });
            }
            pos += len;
          }
        }
      } else if (marker === 0xed && payload.length >= 14) {
        const sig = new TextDecoder("latin1").decode(payload.subarray(0, 14));
        if (sig.startsWith("Photoshop 3.0")) {
          const irbIds: string[] = [];
          const iptcLabels: Record<number, { label: string; category: string }> = {
            5: { label: "IPTC ObjectName", category: "General Metadata" },
            25: { label: "IPTC Keywords", category: "General Metadata" },
            55: { label: "IPTC DateCreated", category: "Dates & times" },
            60: { label: "IPTC TimeCreated", category: "Dates & times" },
            80: { label: "IPTC By-line (Author)", category: "Device & editing" },
            90: { label: "IPTC City", category: "GPS location" },
            101: { label: "IPTC Country", category: "GPS location" },
            105: { label: "IPTC Headline", category: "General Metadata" },
            110: { label: "IPTC Credit", category: "Device & editing" },
            115: { label: "IPTC Source", category: "Device & editing" },
            116: { label: "IPTC CopyrightNotice", category: "Device & editing" },
            120: { label: "IPTC Caption", category: "General Metadata" },
          };
          let pos = 14;
          while (pos + 12 <= payload.length) {
            if (new TextDecoder("latin1").decode(payload.subarray(pos, pos + 4)) !== "8BIM") break;
            const resId = ((payload[pos + 4] ?? 0) << 8) | (payload[pos + 5] ?? 0);
            irbIds.push(`0x${resId.toString(16).toUpperCase().padStart(4, "0")}`);
            const nameLen = payload[pos + 6] ?? 0;
            const paddedNameLen = 1 + nameLen + ((1 + nameLen) % 2 === 1 ? 1 : 0);
            const sizePos = pos + 6 + paddedNameLen;
            if (sizePos + 4 > payload.length) break;
            const resSize = readUint32BE(payload, sizePos);
            const dataStart = sizePos + 4;
            const dataEnd = Math.min(payload.length, dataStart + resSize);

            if (resId === 0x0404) {
              // Decode raw IPTC-NAA 0x1C 0x02 <dataset> <len> records
              let iPos = dataStart;
              while (iPos + 5 <= dataEnd) {
                if (payload[iPos] !== 0x1c || payload[iPos + 1] !== 0x02) {
                  iPos += 1;
                  continue;
                }
                const dataset = payload[iPos + 2] ?? 0;
                const dLen = ((payload[iPos + 3] ?? 0) << 8) | (payload[iPos + 4] ?? 0);
                if (iPos + 5 + dLen > dataEnd) break;
                const rawVal = new TextDecoder("utf-8", { fatal: false })
                  .decode(payload.subarray(iPos + 5, iPos + 5 + dLen))
                  .replace(/\0/g, "")
                  .trim();
                const spec = iptcLabels[dataset];
                if (spec && rawVal) {
                  textEntries.push({ key: spec.label, value: rawVal, category: spec.category });
                }
                iPos += 5 + dLen;
              }
            }
            const paddedRes = resSize + (resSize % 2);
            pos = dataStart + paddedRes;
          }
          textEntries.push({
            key: "JPEG APP13 · Photoshop IRB",
            value: `Photoshop 3.0 (${irbIds.length} 8BIM blocks: ${irbIds.slice(0, 8).join(", ")})`,
            category: "Device & editing",
          });
        }
      } else if (marker === 0xee && payload.length >= 12) {
        const sig = new TextDecoder("latin1").decode(payload.subarray(0, 5));
        if (sig === "Adobe") {
          const transform = payload[11] ?? 0;
          const modeName =
            transform === 0
              ? "RGB/CMYK"
              : transform === 1
                ? "YCbCr"
                : transform === 2
                  ? "YCCK"
                  : String(transform);
          textEntries.push({
            key: "JPEG APP14 · Adobe Transform",
            value: `Adobe DCT (${modeName})`,
            category: "Color profile",
          });
        }
      } else if (marker === 0xfe && payload.length > 0) {
        const commentText = new TextDecoder("utf-8", { fatal: false })
          .decode(payload)
          .replace(/\0/g, "")
          .trim();
        if (commentText) {
          textEntries.push({
            key: "JPEG Comment (COM)",
            value: commentText,
            category: "Embedded Text",
          });
        }
      } else if (marker === 0xe2 && payload.length > 14) {
        const iccHeader = new TextDecoder("latin1").decode(payload.subarray(0, 12));
        if (iccHeader === "ICC_PROFILE\0") {
          iccChunks.push({ seq: payload[12] ?? 1, data: payload.subarray(14) });
        }
      } else if (marker === 0xeb) {
        const sig = new TextDecoder("latin1").decode(
          payload.subarray(0, Math.min(32, payload.length)),
        );
        if (/jumb|c2pa/i.test(sig)) hasC2paBox = true;
      } else if ((marker >= 0xe3 && marker <= 0xea) || marker === 0xef) {
        textEntries.push(...extractCarvedBinaryStrings(payload, `APP${marker - 0xe0}`));
      } else if (marker === 0xda) {
        const scanStart = offset + segmentLength;
        for (let i = scanStart; i + 1 < bytes.length; i += 1) {
          if (bytes[i] === 0xff && bytes[i + 1] === 0xd9) {
            trailingBytes = Math.max(0, bytes.length - (i + 2));
            if (trailingBytes > 0) {
              textEntries.push(
                ...extractCarvedBinaryStrings(bytes.subarray(i + 2), "Post-EOF Trailer"),
              );
            }
            break;
          }
        }
        break;
      }
      offset += segmentLength;
    }
    if (iccChunks.length > 0) {
      iccChunks.sort((a, b) => a.seq - b.seq);
      const totalIcc = iccChunks.reduce((sum, c) => sum + c.data.byteLength, 0);
      const mergedIcc = new Uint8Array(totalIcc);
      let pos = 0;
      for (const c of iccChunks) {
        mergedIcc.set(c.data, pos);
        pos += c.data.byteLength;
      }
      textEntries.push(...parseIccProfileBytes(mergedIcc));
    }
    if (dhtTableCount > 0) {
      textEntries.push({
        key: "JPEG Huffman Tables (DHT)",
        value: `${dhtTableCount} table(s) · Hash ${dhtHash.toString(16).padStart(8, "0")}`,
        category: "Container",
      });
    }
  } else if (format === "PNG" && bytes.length >= 8) {
    let offset = 8;
    while (offset + 12 <= bytes.length) {
      const length = readUint32BE(bytes, offset);
      const type = String.fromCharCode(...bytes.slice(offset + 4, offset + 8));
      if (offset + 12 + length > bytes.length) break;
      const payload = bytes.subarray(offset + 8, offset + 8 + length);

      if (type === "IHDR" && payload.length >= 13) {
        const depth = payload[8] ?? 8;
        const colorType = payload[9] ?? 2;
        const interlace = payload[12] ?? 0;
        const colorName =
          colorType === 0
            ? "Grayscale"
            : colorType === 2
              ? "RGB"
              : colorType === 3
                ? "Indexed Palette"
                : colorType === 4
                  ? "Grayscale + Alpha"
                  : colorType === 6
                    ? "RGBA"
                    : `ColorType ${colorType}`;
        bitDepth = `${depth}-bit ${colorName}`;
        encoding = interlace === 1 ? "PNG (Adam7 Interlaced)" : "PNG (Non-interlaced)";
      } else if (type === "pHYs" && payload.length >= 9) {
        const ppuX = readUint32BE(payload, 0);
        const ppuY = readUint32BE(payload, 4);
        const unit = payload[8] ?? 0;
        if (unit === 1 && ppuX > 0) {
          const xDpi = Math.round(ppuX * 0.0254);
          const yDpi = Math.round(ppuY * 0.0254);
          dpi = xDpi === yDpi ? `${xDpi} DPI` : `${xDpi} × ${yDpi} DPI`;
        }
      } else if (type === "tEXt" && payload.length > 0) {
        const nullIdx = payload.indexOf(0);
        if (nullIdx > 0) {
          const key = new TextDecoder("latin1").decode(payload.subarray(0, nullIdx)).trim();
          const val = new TextDecoder("latin1").decode(payload.subarray(nullIdx + 1)).trim();
          if (key && val) {
            textEntries.push({ key: `PNG tEXt · ${key}`, value: val, category: "Embedded Text" });
          }
        }
      } else if (type === "iTXt" && payload.length > 0) {
        const nullIdx = payload.indexOf(0);
        if (nullIdx > 0 && nullIdx + 3 < payload.length) {
          const key = new TextDecoder("utf-8", { fatal: false })
            .decode(payload.subarray(0, nullIdx))
            .trim();
          const compFlag = payload[nullIdx + 1] ?? 0;
          if (compFlag === 0) {
            // Skip compression flag + method + languageTag\0 + translatedKeyword\0
            let pos = nullIdx + 3;
            const langEnd = payload.indexOf(0, pos);
            if (langEnd >= 0) pos = langEnd + 1;
            const transEnd = payload.indexOf(0, pos);
            if (transEnd >= 0) pos = transEnd + 1;
            const val = new TextDecoder("utf-8", { fatal: false })
              .decode(payload.subarray(pos))
              .trim();
            if (key && val) {
              textEntries.push({ key: `PNG iTXt · ${key}`, value: val, category: "Embedded Text" });
            }
          }
        }
      } else if (type === "tIME" && payload.length >= 7) {
        const year = ((payload[0] ?? 0) << 8) | (payload[1] ?? 0);
        const month = String(payload[2] ?? 1).padStart(2, "0");
        const day = String(payload[3] ?? 1).padStart(2, "0");
        const hour = String(payload[4] ?? 0).padStart(2, "0");
        const min = String(payload[5] ?? 0).padStart(2, "0");
        const sec = String(payload[6] ?? 0).padStart(2, "0");
        textEntries.push({
          key: "PNG tIME · Last Modified",
          value: `${year}-${month}-${day} ${hour}:${min}:${sec} UTC`,
          category: "Dates & times",
        });
      } else if (type === "sRGB" && payload.length >= 1) {
        const intents = [
          "Perceptual",
          "Relative colorimetric",
          "Saturation",
          "Absolute colorimetric",
        ];
        textEntries.push({
          key: "PNG sRGB Rendering Intent",
          value: intents[payload[0] ?? 0] ?? `Intent ${payload[0]}`,
          category: "Color profile",
        });
      } else if (type === "iCCP" && payload.length > 2) {
        const nullIdx = payload.indexOf(0);
        if (nullIdx > 0) {
          const profileName = new TextDecoder("latin1").decode(payload.subarray(0, nullIdx)).trim();
          if (profileName) {
            textEntries.push({
              key: "PNG iCCP · ICC Profile",
              value: profileName,
              category: "Color profile",
            });
          }
        }
      } else if (type === "gAMA" && payload.length >= 4) {
        const gamma = readUint32BE(payload, 0) / 100_000;
        textEntries.push({
          key: "PNG gAMA",
          value: `${gamma.toFixed(4)}`,
          category: "Color profile",
        });
      } else if (type === "cHRM" && payload.length >= 32) {
        const wx = readUint32BE(payload, 0) / 100_000;
        const wy = readUint32BE(payload, 4) / 100_000;
        const rx = readUint32BE(payload, 8) / 100_000;
        const gamutHint =
          Math.abs(rx - 0.68) < 0.015
            ? "Display P3 Wide Gamut"
            : Math.abs(rx - 0.64) < 0.015
              ? "sRGB / Rec.709 Primaries"
              : `Custom (R_x=${rx.toFixed(3)}, W=${wx.toFixed(3)},${wy.toFixed(3)})`;
        textEntries.push({
          key: "PNG cHRM Chromaticity",
          value: gamutHint,
          category: "Color profile",
        });
      } else if (type === "eXIf" && payload.length >= 8) {
        textEntries.push(...extractTiffExifEntries(payload));
      } else if (type === "caBX" || type === "c2pa") {
        hasC2paBox = true;
      } else if (type === "acTL" && payload.length >= 8) {
        const numFrames = readUint32BE(payload, 0);
        textEntries.push({
          key: "APNG Animation Frames",
          value: `${numFrames} frame(s)`,
          category: "Container",
        });
      } else if (type === "IEND") {
        trailingBytes = Math.max(0, bytes.length - (offset + 12 + length));
        if (trailingBytes > 0) {
          textEntries.push(
            ...extractCarvedBinaryStrings(bytes.subarray(offset + 12 + length), "PNG Post-IEND"),
          );
        }
        break;
      }
      offset += length + 12;
    }
  } else if (format === "WebP" && bytes.length >= 12) {
    let offset = 12;
    let anmfCount = 0;
    while (offset + 8 <= bytes.length) {
      const fourCC = String.fromCharCode(...bytes.slice(offset, offset + 4));
      const length = readUint32LE(bytes, offset + 4);
      if (offset + 8 + length > bytes.length) break;
      const payload = bytes.subarray(offset + 8, offset + 8 + length);

      if (fourCC === "VP8 ") {
        encoding = "WebP Lossy (VP8)";
        if (payload.length >= 3) {
          const frameTag = (payload[0] ?? 0) | ((payload[1] ?? 0) << 8) | ((payload[2] ?? 0) << 16);
          const vp8Ver = (frameTag >> 1) & 0x07;
          const part0 = frameTag >> 5;
          const filterProfile =
            vp8Ver === 0
              ? "Profile 0 (Bicubic + Normal LoopFilter)"
              : vp8Ver === 1
                ? "Profile 1 (Bilinear + Simple LoopFilter)"
                : `Profile ${vp8Ver}`;
          textEntries.push({
            key: "WebP VP8 Bitstream",
            value: `${filterProfile} · Partition0 ${part0} B`,
            category: "Container",
          });
        }
        if (
          payload.length >= 10 &&
          payload[3] === 0x9d &&
          payload[4] === 0x01 &&
          payload[5] === 0x2a
        ) {
          const frameW = ((payload[6] ?? 0) | ((payload[7] ?? 0) << 8)) & 0x3fff;
          const frameH = ((payload[8] ?? 0) | ((payload[9] ?? 0) << 8)) & 0x3fff;
          if (frameW > 0 && frameH > 0) {
            const bpp = ((bytes.length * 8) / (frameW * frameH)).toFixed(2);
            textEntries.push({
              key: "WebP VP8 Density",
              value: `${bpp} bits/pixel (${frameW} × ${frameH})`,
              category: "Container",
            });
          }
        }
      } else if (fourCC === "VP8L") {
        encoding = "WebP Lossless (VP8L)";
        bitDepth = "8-bit RGBA";
      } else if (fourCC === "VP8X" && length >= 1) {
        const flags = payload[0] ?? 0;
        const features: string[] = [];
        if (flags & 0x10) features.push("Alpha");
        if (flags & 0x02) features.push("Animation");
        if (flags & 0x20) features.push("ICC");
        if (flags & 0x08) features.push("EXIF");
        if (flags & 0x04) features.push("XMP");
        if (features.length > 0) {
          textEntries.push({
            key: "WebP VP8X Feature Flags",
            value: features.join(", "),
            category: "Container",
          });
        }
      } else if (fourCC === "ICCP") {
        textEntries.push(...parseIccProfileBytes(payload));
      } else if (fourCC === "ANMF") {
        anmfCount += 1;
      } else if (fourCC === "C2PA" || fourCC === "JUMB") {
        hasC2paBox = true;
      } else if (fourCC === "EXIF") {
        textEntries.push({
          key: "WebP EXIF Block",
          value: `${formatBytes(length)} raw EXIF block`,
          category: "Container",
        });
        textEntries.push(...extractTiffExifEntries(payload));
      } else if (fourCC === "XMP ") {
        textEntries.push({
          key: "WebP XMP Block",
          value: `${formatBytes(length)} embedded XMP packet`,
          category: "Container",
        });
      }
      offset += length + (length % 2) + 8;
    }
    if (anmfCount > 0) {
      textEntries.push({
        key: "WebP Animation Frames",
        value: `${anmfCount} frame(s)`,
        category: "Container",
      });
    }
  } else if (format === "GIF" && bytes.length >= 14) {
    const gifVer = String.fromCharCode(...bytes.slice(0, 6));
    const packed = bytes[10] ?? 0;
    const gctSize = packed & 0x80 ? 3 * (1 << ((packed & 0x07) + 1)) : 0;
    encoding = `${gifVer} (${(packed & 0x07) + 1}-bit color depth)`;
    let pos = 13 + gctSize;
    let frames = 0;
    while (pos < bytes.length) {
      const b = bytes[pos] ?? 0x3b;
      if (b === 0x3b) break;
      if (b === 0x2c && pos + 10 <= bytes.length) {
        frames += 1;
        const lPacked = bytes[pos + 9] ?? 0;
        const lctSize = lPacked & 0x80 ? 3 * (1 << ((lPacked & 0x07) + 1)) : 0;
        pos += 10 + lctSize + 1;
        while (pos < bytes.length) {
          const sbLen = bytes[pos] ?? 0;
          pos += 1 + sbLen;
          if (sbLen === 0) break;
        }
      } else if (b === 0x21 && pos + 2 < bytes.length) {
        const label = bytes[pos + 1] ?? 0;
        pos += 2;
        if (label === 0xfe) {
          const commentParts: string[] = [];
          while (pos < bytes.length) {
            const sbLen = bytes[pos] ?? 0;
            pos += 1;
            if (sbLen === 0) break;
            commentParts.push(
              new TextDecoder("utf-8", { fatal: false }).decode(
                bytes.subarray(pos, Math.min(bytes.length, pos + sbLen)),
              ),
            );
            pos += sbLen;
          }
          const cText = commentParts.join("").trim();
          if (cText) {
            textEntries.push({
              key: "GIF Comment (0xFE)",
              value: cText,
              category: "Embedded Text",
            });
          }
        } else {
          while (pos < bytes.length) {
            const sbLen = bytes[pos] ?? 0;
            pos += 1 + sbLen;
            if (sbLen === 0) break;
          }
        }
      } else {
        break;
      }
    }
    if (frames > 0) {
      textEntries.push({
        key: "GIF Animation Frames",
        value: `${frames} frame(s)`,
        category: "Container",
      });
    }
  } else if ((format === "HEIC" || format === "AVIF") && bytes.length >= 16) {
    encoding =
      format === "AVIF" ? "AV1 Image File Format (ISOBMFF)" : "HEVC / HEIF Container (ISOBMFF)";
    const readBoxRange = (from: number, to: number) => {
      const list: Array<{ type: string; bodyStart: number; end: number }> = [];
      let p = from;
      while (p + 8 <= to) {
        const sz = readUint32BE(bytes, p);
        const tp = String.fromCharCode(...bytes.slice(p + 4, p + 8));
        const realSz = sz === 0 ? to - p : sz;
        if (realSz < 8 || p + realSz > to) break;
        list.push({ type: tp, bodyStart: p + 8, end: p + realSz });
        p += realSz;
      }
      return list;
    };

    const topBoxes = readBoxRange(0, bytes.length);
    const ftyp = topBoxes.find((b) => b.type === "ftyp");
    if (ftyp && ftyp.end - ftyp.bodyStart >= 4) {
      textEntries.push({
        key: "HEIF/AVIF Major Brand",
        value: String.fromCharCode(...bytes.slice(ftyp.bodyStart, ftyp.bodyStart + 4)),
        category: "Container",
      });
    }

    const meta = topBoxes.find((b) => b.type === "meta");
    if (meta && meta.end - meta.bodyStart > 4) {
      const metaChildren = readBoxRange(meta.bodyStart + 4, meta.end);
      const iprp = metaChildren.find((b) => b.type === "iprp");
      if (iprp) {
        const ipco = readBoxRange(iprp.bodyStart, iprp.end).find((b) => b.type === "ipco");
        if (ipco) {
          for (const prop of readBoxRange(ipco.bodyStart, ipco.end)) {
            if (prop.type === "ispe" && prop.end - prop.bodyStart >= 12) {
              const pw = readUint32BE(bytes, prop.bodyStart + 4);
              const ph = readUint32BE(bytes, prop.bodyStart + 8);
              if (pw > 0 && ph > 0) {
                textEntries.push({
                  key: "HEIF Spatial Extent (ispe)",
                  value: `${pw} × ${ph} px`,
                  category: "Container",
                });
              }
            } else if (prop.type === "pixi" && prop.end - prop.bodyStart >= 6) {
              const ch = bytes[prop.bodyStart + 4] ?? 3;
              const bits = bytes[prop.bodyStart + 5] ?? 8;
              bitDepth = `${bits}-bit (${ch} channels)`;
            } else if (prop.type === "irot" && prop.end - prop.bodyStart >= 1) {
              const rot = (bytes[prop.bodyStart] ?? 0) & 0x03;
              if (rot > 0) {
                textEntries.push({
                  key: "Orientation",
                  value: `${rot * 90}° CCW`,
                  category: "EXIF & camera",
                });
              }
            } else if (prop.type === "colr" && prop.end - prop.bodyStart >= 4) {
              const colrType = String.fromCharCode(
                ...bytes.slice(prop.bodyStart, prop.bodyStart + 4),
              );
              if (colrType === "prof" || colrType === "rICC") {
                textEntries.push(
                  ...parseIccProfileBytes(bytes.subarray(prop.bodyStart + 4, prop.end)),
                );
              } else if (colrType === "nclx" && prop.end - prop.bodyStart >= 11) {
                const prim =
                  ((bytes[prop.bodyStart + 4] ?? 0) << 8) | (bytes[prop.bodyStart + 5] ?? 0);
                const trc =
                  ((bytes[prop.bodyStart + 6] ?? 0) << 8) | (bytes[prop.bodyStart + 7] ?? 0);
                const primName =
                  prim === 1
                    ? "BT.709 / sRGB"
                    : prim === 9
                      ? "BT.2020 HDR"
                      : prim === 12
                        ? "Display P3"
                        : `Primaries #${prim}`;
                const trcName =
                  trc === 16
                    ? "PQ (HDR10)"
                    : trc === 18
                      ? "HLG (HDR)"
                      : trc === 13
                        ? "sRGB"
                        : `Transfer #${trc}`;
                textEntries.push({
                  key: "Color Profile (nclx)",
                  value: `${primName} · ${trcName}`,
                  category: "Color profile",
                });
              }
            }
          }
        }
      }

      // Locate raw Exif box via iinf ('Exif' item_ID) -> iloc extents
      const iinf = metaChildren.find((b) => b.type === "iinf");
      const iloc = metaChildren.find((b) => b.type === "iloc");
      if (iinf && iloc) {
        const iinfVer = bytes[iinf.bodyStart] ?? 0;
        const p = iinf.bodyStart + 4 + (iinfVer === 0 ? 2 : 4);
        let exifItemId = -1;
        for (const infe of readBoxRange(p, iinf.end)) {
          if (infe.type === "infe" && infe.end - infe.bodyStart >= 12) {
            const iv = bytes[infe.bodyStart] ?? 0;
            const idOff = infe.bodyStart + 4;
            const itemId =
              iv === 3
                ? readUint32BE(bytes, idOff)
                : ((bytes[idOff] ?? 0) << 8) | (bytes[idOff + 1] ?? 0);
            const itemTypeOff = iv === 3 ? idOff + 6 : idOff + 4;
            const itemType = String.fromCharCode(...bytes.slice(itemTypeOff, itemTypeOff + 4));
            if (itemType === "Exif") {
              exifItemId = itemId;
              break;
            }
          }
        }
        if (exifItemId >= 0 && iloc.end - iloc.bodyStart >= 8) {
          const ilocVer = bytes[iloc.bodyStart] ?? 0;
          const szByte1 = bytes[iloc.bodyStart + 4] ?? 0x44;
          const szByte2 = bytes[iloc.bodyStart + 5] ?? 0x00;
          const offSize = (szByte1 >> 4) & 0x0f;
          const lenSize = szByte1 & 0x0f;
          const baseOffSize = (szByte2 >> 4) & 0x0f;
          const idxSize = ilocVer === 1 || ilocVer === 2 ? szByte2 & 0x0f : 0;
          let lp = iloc.bodyStart + 6;
          const itemCount =
            ilocVer < 2 ? ((bytes[lp] ?? 0) << 8) | (bytes[lp + 1] ?? 0) : readUint32BE(bytes, lp);
          lp += ilocVer < 2 ? 2 : 4;
          const readVar = (pos: number, len: number) => {
            let v = 0;
            for (let k = 0; k < len; k += 1) v = v * 256 + (bytes[pos + k] ?? 0);
            return v;
          };
          for (let idx = 0; idx < itemCount && lp < iloc.end; idx += 1) {
            const itemId = ilocVer < 2 ? readVar(lp, 2) : readVar(lp, 4);
            lp += ilocVer < 2 ? 2 : 4;
            if (ilocVer === 1 || ilocVer === 2) lp += 2;
            lp += 2 + baseOffSize;
            const extCount = readVar(lp, 2);
            lp += 2;
            for (let ex = 0; ex < extCount && lp < iloc.end; ex += 1) {
              lp += idxSize;
              const extOff = readVar(lp, offSize);
              lp += offSize;
              const extLen = readVar(lp, lenSize);
              lp += lenSize;
              if (itemId === exifItemId && extLen > 8 && extOff + extLen <= bytes.length) {
                textEntries.push(
                  ...extractTiffExifEntries(bytes.subarray(extOff, extOff + extLen)),
                );
              }
            }
          }
        }
      }
    }
  } else if (format === "TIFF" && bytes.length >= 16) {
    encoding = "TIFF (Tagged Image File Format)";
    textEntries.push(...extractTiffExifEntries(bytes));
  } else if (format === "BMP" && bytes.length >= 54) {
    const bpp = (bytes[28] ?? 0) | ((bytes[29] ?? 0) << 8);
    const comp = readUint32LE(bytes, 30);
    const xPpm = readUint32LE(bytes, 38);
    bitDepth = `${bpp}-bit BMP`;
    encoding = comp === 0 ? "BMP Uncompressed RGB" : `BMP Compression (${comp})`;
    if (xPpm > 0) dpi = `${Math.round(xPpm * 0.0254)} DPI`;
  }

  return {
    dpi,
    bitDepth,
    encoding,
    textEntries,
    hasC2paBox,
    chromaSubsampling,
    jpegQuality,
    trailingBytes,
  };
}

function classifyTagCategory(key: string): string {
  if (/gps|latitude|longitude|altitude|direction/i.test(key)) return "GPS location";
  if (
    /color.?space|icc|profile|gamma|chromaticity|white.?point|rendering.?intent|adobe transform/i.test(
      key,
    )
  ) {
    return "Color profile";
  }
  if (/date|time|subsec/i.test(key)) return "Dates & times";
  if (
    /history|software|firmware|creator|artist|modify|export|derived|document.?id|instance.?id|hostcomputer|processing/i.test(
      key,
    )
  ) {
    return "Device & editing";
  }
  if (
    /c2pa|jumbf|signature|certificate|credential|manifest|provenance|ai.?generated|digital.?source/i.test(
      key,
    )
  ) {
    return "Signatures & AI";
  }
  if (/color.?space|icc|profile|gamma|chromaticity|white.?point/i.test(key)) return "Color profile";
  if (
    /make|model|lens|aperture|fnumber|iso|exposure|shutter|focal|orientation|white.?balance|flash|metering/i.test(
      key,
    )
  ) {
    return "EXIF & camera";
  }
  if (/PNG |JPEG |WebP |JFIF/i.test(key)) return "Embedded Text & Container";
  return "General Metadata";
}

function formatAspectRatio(width: number, height: number): string {
  if (width <= 0 || height <= 0) return "Unavailable";
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const divisor = gcd(width, height);
  const w = Math.round(width / divisor);
  const h = Math.round(height / divisor);
  const ratio = (width / height).toFixed(2);
  if (w <= 40 && h <= 40) return `${w}:${h} (${ratio}:1)`;
  return `${ratio}:1`;
}

export function computeDHashDistance(hashA: string, hashB: string): number | null {
  if (!/^[0-9a-f]{16}$/i.test(hashA) || !/^[0-9a-f]{16}$/i.test(hashB)) return null;
  let distance = 0;
  for (let index = 0; index < 16; index += 1) {
    const a = Number.parseInt(hashA[index] ?? "0", 16);
    const b = Number.parseInt(hashB[index] ?? "0", 16);
    let diff = a ^ b;
    while (diff > 0) {
      distance += diff & 1;
      diff >>= 1;
    }
  }
  return distance;
}

function makeSections(
  metadata: Record<string, unknown> | null,
  xmp: XmpForensics,
  container: ContainerDetails,
  structure: Array<{ name: string; size: number }>,
  hash: string,
  ocrText: string,
) {
  const seenKeys = new Set<string>();
  const combinedEntries: Array<{ label: string; value: string; category: string }> = [];

  for (const entry of exifEntries(metadata)) {
    seenKeys.add(entry.label.toLowerCase());
    combinedEntries.push({
      label: entry.label,
      value: entry.value,
      category: classifyTagCategory(entry.label),
    });
  }
  for (const field of xmp.fields) {
    const shortName = field.key.split(":")[1] ?? field.key;
    if (!seenKeys.has(field.key.toLowerCase()) && !seenKeys.has(shortName.toLowerCase())) {
      seenKeys.add(field.key.toLowerCase());
      combinedEntries.push({
        label: field.key,
        value: field.value,
        category: classifyTagCategory(field.key),
      });
    }
  }
  for (const textItem of container.textEntries) {
    if (!seenKeys.has(textItem.key.toLowerCase())) {
      seenKeys.add(textItem.key.toLowerCase());
      combinedEntries.push({
        label: textItem.key,
        value: textItem.value,
        category: textItem.category,
      });
    }
  }

  const allTags: ImageTagEntry[] = [...combinedEntries]
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }))
    .map((item) => ({ key: item.label, value: item.value, category: item.category }));

  const has = (pattern: RegExp) =>
    combinedEntries
      .filter(({ label }) => pattern.test(label))
      .map(({ label, value }) => ({ label, value }));

  const historyValues: Array<{ label: string; value: string }> = [];
  if (xmp.historyTimeline.length > 0) {
    for (const evt of xmp.historyTimeline) {
      const parts = [evt.when, evt.software, evt.details].filter(Boolean).join(" · ");
      historyValues.push({
        label: `Step ${evt.step} · ${evt.action}`,
        value: parts || evt.action,
      });
    }
  }
  for (const item of has(
    /history|software|creator|creatortool|modify|export|derived|document.?id|instance.?id/i,
  )) {
    if (!historyValues.some((v) => v.label === item.label && v.value === item.value)) {
      historyValues.push(item);
    }
  }

  const embeddedTextValues = container.textEntries.map((item) => ({
    label: item.key,
    value: item.value,
  }));

  const provenanceValues = has(/signature|certificate|credential|c2pa|jumbf|manifest|provenance/i);
  if (container.hasC2paBox && !provenanceValues.some((v) => /c2pa|jumbf/i.test(v.label))) {
    provenanceValues.push({
      label: "JPEG APP11 (JUMBF/C2PA)",
      value: "JUMBF / C2PA provenance box detected in container",
    });
  }

  const sections: ImageDataSection[] = [
    {
      title: "Basic metadata",
      note: "File, pixel, density and container properties",
      values: [] as Array<{ label: string; value: string }>,
    },
    {
      title: "EXIF & camera",
      note: "Camera, lens, metering and exposure tags",
      values: has(
        /make|model|lens|aperture|fnumber|iso|exposure|shutter|focal|artist|orientation|white.?balance|flash|metering|scene|lightsource|contrast|saturation|sharpness|serial/i,
      ),
    },
    {
      title: "Dates & times",
      note: "Embedded photo capture, creation and modification dates (excluding ICC profile dates)",
      values: combinedEntries
        .filter(({ label }) => /date|time|subsec/i.test(label) && !/profile/i.test(label))
        .map(({ label, value }) => ({ label, value })),
    },
    {
      title: "GPS location",
      note: "Coordinates, altitude and GPS metadata, if recorded",
      values: has(/gps|latitude|longitude|altitude|direction|timestamp/i),
    },
    {
      title: "Device & editing",
      note: "Device, software, creator and export tags, if retained",
      values: has(
        /software|firmware|hostcomputer|processing|creator|artist|credit|source|copyright|rights|derived|document.?id|instance.?id|claim.?generator/i,
      ),
    },
    {
      title: "Image fingerprints",
      note: "SHA-256 is exact; visual dHash measures perceptual similarity",
      values: [
        { label: "SHA-256", value: hash },
        { label: "Visual difference hash (dHash)", value: "Calculating…" },
      ],
    },
    {
      title: "Signatures & provenance",
      note: "Presence checks only; embedded credentials are not cryptographically verified",
      values: provenanceValues,
    },
    {
      title: "Editing history",
      note: "Chronological XMP/Photoshop history & retained edit tags (A–Z)",
      values: historyValues,
    },
    {
      title: "Embedded thumbnail",
      note: "Preview extracted from the original file, if available",
      values: [] as Array<{ label: string; value: string }>,
    },
    {
      title: "Color profile",
      note: "Color-space tags, ICC profile dates/creators and rendering intent",
      values: has(
        /color.?space|icc|profile|gamma|chromaticity|white.?point|rendering.?intent|adobe transform/i,
      ),
    },
    {
      title: "Image forensics",
      note: "Container compression, quantization, subsampling & EOF structural facts",
      values: [
        { label: "Encoding", value: container.encoding },
        { label: "Bit depth", value: container.bitDepth },
        ...(container.chromaSubsampling !== "Not applicable"
          ? [{ label: "Chroma subsampling", value: container.chromaSubsampling }]
          : []),
        ...(container.jpegQuality !== "Not applicable"
          ? [{ label: "Estimated JPEG quality", value: container.jpegQuality }]
          : []),
        {
          label: "Trailing bytes after EOF",
          value:
            container.trailingBytes > 0
              ? `${container.trailingBytes} extra byte(s) after end marker`
              : "0 bytes (clean container ending)",
        },
        {
          label: "Assessment",
          value: "File facts extracted locally; no automated manipulation verdict is assumed.",
        },
      ],
    },
    {
      title: "AI & C2PA indicators",
      note: "Searches XMP, PNG text prompts, and JUMBF/C2PA caBX/APP11 manifests",
      values: [
        ...has(
          /c2pa|jumbf|ai.?generated|trainedalgorithmicmedia|digital.?source|digital source|claim generator|manifest|parameters|prompt|workflow/i,
        ),
        ...embeddedTextValues.filter((item) =>
          /prompt|parameters|workflow|negative|seed|sampler|model|midjourney|comfy|stable|dream|openai|chatgpt|gpt-4|dall-e|firefly|c2pa/i.test(
            `${item.label} ${item.value}`,
          ),
        ),
      ],
    },
    {
      title: "File structure",
      note: "Recognized binary segments, chunks and text blocks",
      values: [
        ...structure.map((segment, index) => ({
          label: `Part ${index + 1} · ${segment.name}`,
          value: formatBytes(segment.size),
        })),
        ...embeddedTextValues,
      ],
    },
    {
      title: "Visible content",
      note: "OCR runs locally only when the browser offers built-in text recognition",
      values: ocrText
        ? [{ label: "Recognized text", value: ocrText }]
        : [
            {
              label: "OCR",
              value: "No text recognized, or built-in browser OCR is not available.",
            },
            { label: "Objects & landmarks", value: "Not analyzed." },
          ],
    },
    {
      title: "Biometric information",
      note: "Biometric identification and face/pattern analysis are not performed",
      values: [
        { label: "Privacy", value: "Faces and biometric traits are not identified or extracted." },
      ],
    },
  ];

  return { sections, allTags };
}

function hsvString(r: number, g: number, b: number): string {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;
  let hue = 0;
  if (delta) {
    if (max === red) hue = 60 * (((green - blue) / delta) % 6);
    else if (max === green) hue = 60 * ((blue - red) / delta + 2);
    else hue = 60 * ((red - green) / delta + 4);
  }
  if (hue < 0) hue += 360;
  const saturation = max === 0 ? 0 : (delta / max) * 100;
  return `${Math.round(hue)}°, ${Math.round(saturation)}%, ${Math.round(max * 100)}%`;
}

export function summarizeRgbaPixels(pixels: Uint8ClampedArray) {
  let redTotal = 0;
  let greenTotal = 0;
  let blueTotal = 0;
  let opaquePixelsCount = 0;
  const bins = new Map<string, { red: number; green: number; blue: number; count: number }>();
  const histogram = Array.from({ length: 8 }, () => 0);

  for (let index = 0; index < pixels.length; index += 4) {
    const red = pixels[index] ?? 0;
    const green = pixels[index + 1] ?? 0;
    const blue = pixels[index + 2] ?? 0;
    const alpha = pixels[index + 3] ?? 0;
    if (alpha === 0) continue;

    opaquePixelsCount += 1;
    redTotal += red;
    greenTotal += green;
    blueTotal += blue;

    const key = `${Math.round(red / 32)},${Math.round(green / 32)},${Math.round(blue / 32)}`;
    const bucket = bins.get(key) ?? { red: 0, green: 0, blue: 0, count: 0 };
    bucket.red += red;
    bucket.green += green;
    bucket.blue += blue;
    bucket.count += 1;
    bins.set(key, bucket);

    const luminance = Math.floor((0.2126 * red + 0.7152 * green + 0.0722 * blue) / 32);
    const binIndex = Math.min(7, Math.max(0, luminance));
    histogram[binIndex] = (histogram[binIndex] ?? 0) + 1;
  }

  if (opaquePixelsCount === 0) {
    return {
      averageRgb: "Transparent",
      palette: [] as ImagePaletteColor[],
      histogram: histogram.map((value) => `${value}`),
    };
  }

  const averageRed = Math.round(redTotal / opaquePixelsCount);
  const averageGreen = Math.round(greenTotal / opaquePixelsCount);
  const averageBlue = Math.round(blueTotal / opaquePixelsCount);

  const palette: ImagePaletteColor[] = [...bins.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 6)
    .map((color) => {
      const r = Math.round(color.red / color.count);
      const g = Math.round(color.green / color.count);
      const b = Math.round(color.blue / color.count);
      return {
        hex: `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`,
        rgb: `${r}, ${g}, ${b}`,
        hsv: hsvString(r, g, b),
        share: Math.round((color.count / opaquePixelsCount) * 100),
      };
    });

  return {
    averageRgb: `${averageRed}, ${averageGreen}, ${averageBlue}`,
    palette,
    histogram: histogram.map((value) => `${value}`),
  };
}

function analyzePixels(image: ImageBitmap) {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This browser cannot read image pixels.");
  context.drawImage(image, 0, 0, 64, 64);
  const pixels = context.getImageData(0, 0, 64, 64).data;
  const colorSummary = summarizeRgbaPixels(pixels);

  let differenceHash = "";
  const hashCanvas = document.createElement("canvas");
  hashCanvas.width = 9;
  hashCanvas.height = 8;
  const hashContext = hashCanvas.getContext("2d", { willReadFrequently: true });
  if (hashContext) {
    hashContext.drawImage(image, 0, 0, 9, 8);
    const data = hashContext.getImageData(0, 0, 9, 8).data;
    let bits = "";
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const left = (y * 9 + x) * 4;
        const right = left + 4;
        const leftGray =
          0.299 * (data[left] ?? 0) + 0.587 * (data[left + 1] ?? 0) + 0.114 * (data[left + 2] ?? 0);
        const rightGray =
          0.299 * (data[right] ?? 0) +
          0.587 * (data[right + 1] ?? 0) +
          0.114 * (data[right + 2] ?? 0);
        bits += leftGray > rightGray ? "1" : "0";
      }
    }
    differenceHash =
      bits
        .match(/.{1,4}/g)
        ?.map((group) => parseInt(group, 2).toString(16))
        .join("") ?? "";
  }

  return {
    ...colorSummary,
    differenceHash: differenceHash || "Unavailable",
  };
}

function metadataDateValue(metadata: Record<string, unknown> | null, keys: string[]) {
  const entry = Object.entries(metadata ?? {}).find(
    ([key, value]) => keys.includes(key) && value !== undefined && value !== null,
  );
  return entry ? displayValue(entry[1]) : "Not recorded";
}

async function readBlobBytes(file: Blob): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof file.arrayBuffer === "function") {
    return new Uint8Array(await file.arrayBuffer());
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error("Could not read image bytes."));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("Could not read image bytes."));
    reader.readAsArrayBuffer(file);
  });
}

export type HttpMediaProvenance = {
  lastModified?: string;
  server?: string;
  cdn?: string;
  etag?: string;
  unwrappedFrom?: string;
};

export type AnalyzeImageSource = {
  sourceLabel?: string;
  sourceUrl?: string;
  httpProvenance?: HttpMediaProvenance;
};

function unwrapCdnImageUrl(originalUrl: URL): { target: URL; unwrappedFrom?: string } {
  const clone = new URL(originalUrl.toString());
  // 1. Shopify CDN resize/format parameters
  if (clone.hostname.includes("shopify") || clone.pathname.includes("/cdn/shop/")) {
    const before = clone.toString();
    clone.searchParams.delete("format");
    clone.searchParams.delete("width");
    clone.searchParams.delete("height");
    clone.searchParams.delete("crop");
    clone.pathname = clone.pathname.replace(
      /_(?:pico|icon|thumb|small|compact|medium|large|grande|1024x1024|2048x2048|master)(?=\.(?:jpe?g|png|webp|gif)(?:\?|$))/i,
      "",
    );
    return {
      target: clone,
      ...(clone.toString() !== before ? { unwrappedFrom: originalUrl.hostname } : {}),
    };
  }
  // 2. Next.js / Vercel Image Optimization (/_next/image?url=...)
  if (clone.pathname === "/_next/image" && clone.searchParams.get("url")) {
    const inner = clone.searchParams.get("url") ?? "";
    try {
      const innerUrl = new URL(inner, originalUrl.origin);
      if (innerUrl.protocol === "https:") {
        return { target: innerUrl, unwrappedFrom: "Next.js Image Proxy" };
      }
    } catch {
      // Keep original URL if invalid inner parameter.
    }
  }
  // 3. Cloudflare Image Resizing (/cdn-cgi/image/<opts>/<src>)
  const cfMatch = clone.pathname.match(/^\/cdn-cgi\/image\/[^/]+\/(.+)$/);
  if (cfMatch?.[1]) {
    try {
      const innerUrl = cfMatch[1].startsWith("https://")
        ? new URL(cfMatch[1])
        : new URL(`/${cfMatch[1].replace(/^\/+/, "")}`, originalUrl.origin);
      if (innerUrl.protocol === "https:") {
        return { target: innerUrl, unwrappedFrom: "Cloudflare Image Resize" };
      }
    } catch {
      // Keep original URL on parse failure.
    }
  }
  return { target: clone };
}

export async function fetchImageForInspection(
  rawUrl: string,
  signal?: AbortSignal,
): Promise<{
  blob: Blob;
  filename: string;
  resolvedUrl: string;
  fetchedViaProxy: boolean;
  httpProvenance?: HttpMediaProvenance;
}> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("Enter an image URL to fetch its details.");
  }
  const normalized = trimmed.startsWith("//")
    ? `https:${trimmed}`
    : trimmed.includes("://")
      ? trimmed
      : `https://${trimmed}`;

  let originalParsed: URL;
  try {
    originalParsed = new URL(normalized);
  } catch {
    throw new Error("Enter a valid public HTTPS image URL.");
  }
  if (originalParsed.protocol !== "https:") {
    throw new Error("Only public HTTPS image or video URLs can be fetched.");
  }

  const unwrapped = unwrapCdnImageUrl(originalParsed);
  let parsed = unwrapped.target;

  const tryFetchTarget = async (urlObj: URL) => {
    let res: Response | null = null;
    let viaProxy = false;
    try {
      const direct = await fetch(urlObj.toString(), {
        ...(signal ? { signal } : {}),
        headers: {
          Accept: "image/jpeg,image/png,image/heic,image/tiff,video/mp4,video/quicktime,*/*;q=0.5",
        },
      });
      if (direct.ok) res = direct;
    } catch (cause) {
      if (signal?.aborted || (cause instanceof Error && cause.name === "AbortError")) {
        throw cause;
      }
    }
    if (!res) {
      viaProxy = true;
      const proxied = await fetch(
        `/api/media?url=${encodeURIComponent(urlObj.toString())}`,
        signal ? { signal } : undefined,
      );
      if (proxied.ok) res = proxied;
      else return { res: proxied, viaProxy };
    }
    return { res, viaProxy };
  };

  let attempt = await tryFetchTarget(parsed);
  if (!attempt.res.ok && parsed.toString() !== originalParsed.toString()) {
    // Fall back cleanly if the CDN blocks direct origin access to the unwrapped asset
    parsed = originalParsed;
    attempt = await tryFetchTarget(parsed);
  }

  const response = attempt.res;
  const fetchedViaProxy = attempt.viaProxy;
  if (!response.ok) {
    let message = `Could not fetch image (${response.status}).`;
    try {
      const payload = (await response.json()) as { error?: unknown };
      if (typeof payload.error === "string" && payload.error.trim()) {
        message = payload.error;
      }
    } catch {
      // Keep status message when proxy response is not JSON.
    }
    throw new Error(message);
  }

  const lastModified =
    response.headers.get("x-media-last-modified") ??
    response.headers.get("last-modified") ??
    undefined;
  const server =
    response.headers.get("x-media-server") ?? response.headers.get("server") ?? undefined;
  const cdn = response.headers.get("x-media-cdn") ?? response.headers.get("via") ?? undefined;
  const etag = response.headers.get("x-media-etag") ?? response.headers.get("etag") ?? undefined;
  const httpProvenance: HttpMediaProvenance | undefined =
    lastModified || server || cdn || etag || unwrapped.unwrappedFrom
      ? {
          ...(lastModified ? { lastModified } : {}),
          ...(server ? { server } : {}),
          ...(cdn ? { cdn } : {}),
          ...(etag ? { etag } : {}),
          ...(unwrapped.unwrappedFrom && parsed.toString() !== originalParsed.toString()
            ? { unwrappedFrom: unwrapped.unwrappedFrom }
            : {}),
        }
      : undefined;

  const contentType = (response.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const videoFmt = detectVideoFormat(bytes, contentType);
  const detected = detectImageFormat(bytes, contentType);
  if (
    !videoFmt &&
    !contentType.startsWith("video/") &&
    detected === "Unknown" &&
    !contentType.startsWith("image/")
  ) {
    throw new Error("The URL did not return a supported image or video file.");
  }

  const resolvedMime = videoFmt
    ? videoMimeTypeFromFormat(videoFmt, contentType)
    : mimeTypeFromFormat(detected, contentType || "image/jpeg");
  const pathPart = parsed.pathname.split("/").filter(Boolean).pop() ?? "fetched-media";
  const filename = /\.[a-z0-9]{2,5}$/i.test(pathPart)
    ? decodeURIComponent(pathPart)
    : `${decodeURIComponent(pathPart)}.${resolvedMime.split("/")[1] ?? "jpg"}`;

  return {
    blob: new Blob([bytes], { type: resolvedMime }),
    filename,
    resolvedUrl: parsed.toString(),
    fetchedViaProxy,
    ...(httpProvenance ? { httpProvenance } : {}),
  };
}

export const fetchMediaForInspection = fetchImageForInspection;

async function extractCompressedPngTextChunks(
  bytes: Uint8Array,
): Promise<Array<{ key: string; value: string; category: string }>> {
  const results: Array<{ key: string; value: string; category: string }> = [];
  if (
    bytes.length < 8 ||
    String.fromCharCode(...bytes.slice(1, 4)) !== "PNG" ||
    typeof DecompressionStream === "undefined"
  ) {
    return results;
  }

  const inflateRaw = async (compressed: Uint8Array): Promise<Uint8Array | null> => {
    try {
      const ds = new DecompressionStream("deflate");
      const writer = ds.writable.getWriter();
      await writer.write(new Uint8Array(compressed));
      await writer.close();
      const outBuf = await new Response(ds.readable).arrayBuffer();
      return new Uint8Array(outBuf);
    } catch {
      return null;
    }
  };

  const inflateZlib = async (compressed: Uint8Array): Promise<string> => {
    const raw = await inflateRaw(compressed);
    return raw ? new TextDecoder("utf-8", { fatal: false }).decode(raw).trim() : "";
  };

  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const type = String.fromCharCode(...bytes.slice(offset + 4, offset + 8));
    if (offset + 12 + length > bytes.length) break;
    const payload = bytes.subarray(offset + 8, offset + 8 + length);

    if (type === "zTXt" && payload.length > 2) {
      const nullIdx = payload.indexOf(0);
      if (nullIdx > 0 && (payload[nullIdx + 1] ?? 1) === 0) {
        const key = new TextDecoder("latin1").decode(payload.subarray(0, nullIdx)).trim();
        const val = await inflateZlib(payload.subarray(nullIdx + 2));
        if (key && val) {
          results.push({ key: `PNG zTXt · ${key}`, value: val, category: "Embedded Text" });
        }
      }
    } else if (type === "iTXt" && payload.length > 4) {
      const nullIdx = payload.indexOf(0);
      if (nullIdx > 0 && nullIdx + 3 < payload.length && (payload[nullIdx + 1] ?? 0) === 1) {
        const key = new TextDecoder("utf-8", { fatal: false })
          .decode(payload.subarray(0, nullIdx))
          .trim();
        let pos = nullIdx + 3;
        const langEnd = payload.indexOf(0, pos);
        if (langEnd >= 0) pos = langEnd + 1;
        const transEnd = payload.indexOf(0, pos);
        if (transEnd >= 0) pos = transEnd + 1;
        const val = await inflateZlib(payload.subarray(pos));
        if (key && val) {
          results.push({ key: `PNG iTXt · ${key}`, value: val, category: "Embedded Text" });
        }
      }
    } else if (type === "iCCP" && payload.length > 2) {
      const nullIdx = payload.indexOf(0);
      if (nullIdx > 0 && (payload[nullIdx + 1] ?? 1) === 0) {
        const iccBytes = await inflateRaw(payload.subarray(nullIdx + 2));
        if (iccBytes) {
          results.push(...parseIccProfileBytes(iccBytes));
        }
      }
    } else if (type === "IEND") {
      break;
    }
    offset += length + 12;
  }
  return results;
}

export function classifyMediaOriginUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    const h = u.hostname.toLowerCase();
    const p = u.pathname.toLowerCase();
    if (h.includes("oaidalleapiprod") || h.includes("openai") || h.includes("chatgpt")) {
      return "OpenAI / ChatGPT DALL-E Media CDN";
    }
    if (h.includes("googleusercontent") || h.includes("gstatic") || h.includes("gemini")) {
      return "Google / Gemini Content CDN";
    }
    if (h.includes("fbcdn") || h.includes("cdninstagram") || h.includes("whatsapp")) {
      return "Meta (Instagram / Facebook / WhatsApp) Re-encoding CDN";
    }
    if (h.includes("twimg.com")) return "X / Twitter Media CDN";
    if (h.includes("tiktokcdn") || h.includes("muscdn")) return "TikTok Video CDN";
    if (h.includes("shopify") || p.includes("/cdn/shop/")) return "Shopify Storefront CDN";
    if (h.includes("cloudinary")) return "Cloudinary Transform CDN";
    if (h.includes("imgix")) return "Imgix Optimization CDN";
    if (h.includes("cloudflare") || p.includes("/cdn-cgi/image/")) return "Cloudflare Images CDN";
    if (h.includes("amazonaws") || h.includes("cloudfront")) return "AWS S3 / CloudFront";
    if (h.includes("midjourney")) return "Midjourney CDN";
    if (h.includes("adobe") || h.includes("behance")) return "Adobe / Behance CDN";
    return `${u.hostname} (${u.protocol.replace(":", "").toUpperCase()})`;
  } catch {
    return null;
  }
}

export async function analyzeImage(
  file: Blob,
  filename: string,
  modifiedAt?: number,
  source?: AnalyzeImageSource,
): Promise<ImageAuditReport> {
  const bytes = await readBlobBytes(file);
  const videoFormat = detectVideoFormat(bytes, file.type);
  if (videoFormat) {
    return analyzeVideoFile(
      file,
      filename,
      bytes,
      videoFormat,
      extractXmpForensics,
      modifiedAt,
      source,
    );
  }
  const format = detectImageFormat(bytes, file.type);
  const { default: exifr } = await import("exifr");
  let metadata: Record<string, unknown> | null = null;
  let exifrFailed = false;
  try {
    metadata = (await exifr.parse(bytes, {
      tiff: true,
      ifd1: true,
      exif: true,
      gps: true,
      interop: true,
      userComment: true,
      iptc: true,
      xmp: { parse: true, multiSegment: true },
      icc: { multiSegment: true },
      ihdr: true,
      jfif: true,
      multiSegment: true,
      translateKeys: true,
      translateValues: true,
      reviveValues: true,
      sanitize: true,
    })) as Record<string, unknown> | null;
  } catch {
    try {
      // Fallback: isolate TIFF/EXIF/GPS/IPTC if ICC/ExtendedXMP triggers a parser exception
      metadata = (await exifr.parse(bytes, {
        tiff: true,
        exif: true,
        gps: true,
        iptc: true,
        xmp: false,
        icc: false,
        translateKeys: true,
        translateValues: true,
        reviveValues: true,
      })) as Record<string, unknown> | null;
      exifrFailed = !metadata;
    } catch {
      exifrFailed = true;
    }
  }

  const xmpForensics = extractXmpForensics(bytes);
  const containerDetails = extractContainerDetails(bytes, format);

  if (format === "PNG") {
    const zChunks = await extractCompressedPngTextChunks(bytes);
    for (const item of zChunks) {
      containerDetails.textEntries.push(item);
      if (/xml:com\.adobe\.xmp|<rdf:RDF/i.test(`${item.key} ${item.value}`)) {
        const innerXmp = extractXmpForensics(new TextEncoder().encode(item.value));
        xmpForensics.fields.push(...innerXmp.fields);
        xmpForensics.historyTimeline.push(...innerXmp.historyTimeline);
      }
    }
  }

  // Merge any XMP History steps parsed by exifr when omitted or formatted as JS objects
  const rawHistory = metadata?.["History"];
  if (Array.isArray(rawHistory) && rawHistory.length > xmpForensics.historyTimeline.length) {
    xmpForensics.historyTimeline.length = 0;
    rawHistory.forEach((rawItem, idx) => {
      if (rawItem && typeof rawItem === "object") {
        const rec = rawItem as Record<string, unknown>;
        const action = typeof rec["action"] === "string" ? rec["action"] : "modified";
        const when = typeof rec["when"] === "string" ? rec["when"] : undefined;
        const software =
          typeof rec["softwareAgent"] === "string" ? rec["softwareAgent"] : undefined;
        const changed = typeof rec["changed"] === "string" ? rec["changed"] : undefined;
        const parameters = typeof rec["parameters"] === "string" ? rec["parameters"] : undefined;
        const instanceId = typeof rec["instanceID"] === "string" ? rec["instanceID"] : undefined;
        const detailParts = [
          changed ? `Changed: ${changed}` : "",
          parameters ? `Params: ${parameters}` : "",
          instanceId ? `Instance: ${instanceId}` : "",
        ].filter(Boolean);
        xmpForensics.historyTimeline.push({
          step: idx + 1,
          action,
          ...(when ? { when } : {}),
          ...(software ? { software } : {}),
          ...(detailParts.length > 0 ? { details: detailParts.join(" · ") } : {}),
        });
      }
    });
  }

  // Parse C2PA / JUMBF Content Credentials (PNG caBX / JPEG APP11)
  const jumbfBytes = extractC2paJumbfBytes(bytes, format);
  let c2pa: C2paForensicsResult | null = null;
  if (jumbfBytes) {
    c2pa = parseC2paManifest(jumbfBytes);
    if (c2pa.detected) {
      containerDetails.hasC2paBox = true;
      for (const tag of c2pa.tags) {
        containerDetails.textEntries.push({
          key: tag.key,
          value: tag.value,
          category: tag.category,
        });
      }
      for (const evt of c2pa.historyEvents) {
        xmpForensics.historyTimeline.push({
          ...evt,
          step: xmpForensics.historyTimeline.length + 1,
        });
      }
    }
  }

  if (source?.httpProvenance) {
    const hp = source.httpProvenance;
    if (hp.lastModified) {
      containerDetails.textEntries.push({
        key: "HTTP Origin Last-Modified",
        value: hp.lastModified,
        category: "Dates & times",
      });
    }
    if (hp.server) {
      containerDetails.textEntries.push({
        key: "HTTP Origin Server",
        value: hp.server,
        category: "Device & editing",
      });
    }
    if (hp.cdn) {
      containerDetails.textEntries.push({
        key: "HTTP Edge / CDN",
        value: hp.cdn,
        category: "Container",
      });
    }
    if (hp.etag) {
      containerDetails.textEntries.push({
        key: "HTTP Origin ETag",
        value: hp.etag,
        category: "Container",
      });
    }
    if (hp.unwrappedFrom) {
      containerDetails.textEntries.push({
        key: "CDN Transform Unwrapped",
        value: `Bypassed ${hp.unwrappedFrom} to fetch origin asset`,
        category: "Container",
      });
    }
  }

  if (source?.sourceUrl) {
    const platformOrigin = classifyMediaOriginUrl(source.sourceUrl);
    if (platformOrigin) {
      containerDetails.textEntries.push({
        key: "Platform / CDN Origin",
        value: platformOrigin,
        category: "Device & editing",
      });
    }
  }

  const structure = extractImageStructure(bytes, format);
  const hasEmbeddedMetadataSegments = structure.some((seg) =>
    /EXIF|XMP|IPTC|ICC|JUMBF|C2PA|Text/i.test(seg.name),
  );
  const metadataError =
    exifrFailed &&
    hasEmbeddedMetadataSegments &&
    containerDetails.textEntries.length === 0 &&
    xmpForensics.fields.length === 0;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
  const modifiedDate = modifiedAt
    ? new Date(modifiedAt).toLocaleString()
    : source?.sourceUrl
      ? "Fetched from public URL"
      : "Remote file · date not supplied";
  const analyzedAt = new Date().toLocaleString();
  const dateCaptured = metadataDateValue(metadata, [
    "DateTimeOriginal",
    "CreateDate",
    "Date Created",
    "DateTimeDigitized",
  ]);
  const metadataWidth = Number(
    metadata?.["ImageWidth"] ?? metadata?.["ExifImageWidth"] ?? metadata?.["width"] ?? 0,
  );
  const metadataHeight = Number(
    metadata?.["ImageHeight"] ?? metadata?.["ExifImageHeight"] ?? metadata?.["height"] ?? 0,
  );

  let resolvedDpi = containerDetails.dpi;
  if (resolvedDpi === "Not specified") {
    const xRes = Number(metadata?.["XResolution"] ?? 0);
    const yRes = Number(metadata?.["YResolution"] ?? xRes);
    const resUnit = String(metadata?.["ResolutionUnit"] ?? "");
    if (Number.isFinite(xRes) && xRes > 0) {
      const unitLabel = /cm/i.test(resUnit) ? "px/cm" : "DPI";
      resolvedDpi =
        xRes === yRes
          ? `${Math.round(xRes)} ${unitLabel}`
          : `${Math.round(xRes)} × ${Math.round(yRes)} ${unitLabel}`;
    }
  }

  let bitmap: ImageBitmap | null = null;
  let decodedWidth = 0;
  let decodedHeight = 0;
  let colors = {
    averageRgb: "Unavailable",
    palette: [] as ImagePaletteColor[],
    histogram: [] as string[],
    differenceHash: "Unavailable",
  };

  try {
    if (typeof createImageBitmap === "function") {
      bitmap = await createImageBitmap(file);
      decodedWidth = bitmap.width;
      decodedHeight = bitmap.height;
      colors = analyzePixels(bitmap);
    }
  } catch {
    // Metadata and file information remain available for browser-unsupported formats.
  }

  let signalForensics: SignalForensicsResult | undefined;
  try {
    if (bitmap && decodedWidth > 0 && decodedHeight > 0) {
      const sig = await analyzeCanvasSignalForensics(
        bitmap,
        decodedWidth,
        decodedHeight,
        bytes.byteLength,
      );
      if (sig) signalForensics = sig;
    }
  } catch {
    // Visual signal forensics degrades cleanly in headless environments.
  }

  let thumbnail: string | null = null;
  try {
    const thumb = await exifr.thumbnail(bytes);
    if (thumb) {
      const thumbnailBlob = new Blob([new Uint8Array(thumb)], { type: "image/jpeg" });
      thumbnail = URL.createObjectURL(thumbnailBlob);
    }
  } catch {
    // Embedded previews are optional and may not exist in the source image.
  }

  let ocrText = "";
  let ocrAvailable = false;
  if (bitmap && typeof window !== "undefined") {
    type TextRecognizer = {
      detect: (source: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
    };
    type RecognizerWindow = Window & { TextDetector?: new () => TextRecognizer };
    const TextDetector = (window as RecognizerWindow).TextDetector;
    if (TextDetector) {
      ocrAvailable = true;
      try {
        const detections = await new TextDetector().detect(bitmap);
        ocrText = detections
          .map((item) => item.rawValue)
          .filter(Boolean)
          .join(" · ");
      } catch {
        ocrText = "Recognition is not available for this image.";
      }
    }
  }
  bitmap?.close();

  const finalWidth = decodedWidth > 0 ? decodedWidth : metadataWidth;
  const finalHeight = decodedHeight > 0 ? decodedHeight : metadataHeight;
  const hasDimensions = finalWidth > 0 && finalHeight > 0;
  const aspectRatio = formatAspectRatio(finalWidth, finalHeight);
  const sourceLabel =
    source?.sourceLabel ?? (source?.sourceUrl ? "Fetched via URL" : "Local file on device");

  const { sections, allTags } = makeSections(
    metadata,
    xmpForensics,
    containerDetails,
    structure,
    hash,
    ocrText,
  );
  const basic = sections.find((section) => section.title === "Basic metadata");
  if (basic) {
    basic.values.push(
      { label: "Filename", value: filename },
      {
        label: "Source",
        value: source?.sourceUrl ? `${sourceLabel} (${source.sourceUrl})` : sourceLabel,
      },
      { label: "Format", value: format },
      { label: "Encoding", value: containerDetails.encoding },
      {
        label: "File size",
        value: `${formatBytes(file.size)} (${file.size.toLocaleString()} bytes)`,
      },
      {
        label: "Dimensions",
        value: hasDimensions ? `${finalWidth} × ${finalHeight} px` : "Unavailable",
      },
      { label: "Aspect ratio", value: aspectRatio },
      {
        label: "Resolution & DPI",
        value: `${hasDimensions ? `${finalWidth} × ${finalHeight} pixels` : "Not recorded"} · ${resolvedDpi}`,
      },
      { label: "Bit depth", value: containerDetails.bitDepth },
      { label: "MIME type", value: file.type || "Not declared" },
      { label: "Date modified", value: modifiedDate },
      { label: "EXIF capture date", value: dateCaptured },
      {
        label: "Embedded tags found",
        value: `${allTags.length} tag${allTags.length === 1 ? "" : "s"} (A–Z)`,
      },
      {
        label: "Container parse",
        value: metadataError
          ? "Some embedded tags could not be read"
          : !hasEmbeddedMetadataSegments
            ? "Clean container (0 EXIF/XMP/IPTC segments embedded)"
            : "Complete for supported embedded tags",
      },
    );
  }
  const exifSection = sections.find((section) => section.title === "EXIF & camera");
  if (exifSection && exifSection.values.length === 0) {
    exifSection.values.push({
      label: "Camera EXIF",
      value: "No camera, lens, or exposure tags embedded (or stripped prior to export)",
    });
  }
  const datesSection = sections.find((section) => section.title === "Dates & times");
  if (datesSection && datesSection.values.length === 0) {
    datesSection.values.push({
      label: "Capture / edit dates",
      value: "No capture or modification timestamp embedded in file",
    });
  }
  const gpsSection = sections.find((section) => section.title === "GPS location");
  if (gpsSection && gpsSection.values.length === 0) {
    gpsSection.values.push({
      label: "Coordinates",
      value: "No GPS coordinates or location metadata embedded",
    });
  }
  const deviceSection = sections.find((section) => section.title === "Device & editing");
  if (deviceSection && deviceSection.values.length === 0) {
    deviceSection.values.push({
      label: "Device & software",
      value: "No device, software, creator, or document ID tags retained",
    });
  }
  const fingerprint = sections.find((section) => section.title === "Image fingerprints");
  if (fingerprint?.values[1]) fingerprint.values[1].value = colors.differenceHash;
  const signature = sections.find((section) => section.title === "Signatures & provenance");
  if (signature && signature.values.length === 0) {
    signature.values.push({
      label: "C2PA / signatures",
      value: "No recognized signature tags found · embedded certificates are not verified",
    });
  }
  const profile = sections.find((section) => section.title === "Color profile");
  if (profile && profile.values.length === 0) {
    profile.values.push({ label: "Embedded profile", value: "No profile tag was found" });
  }
  const history = sections.find((section) => section.title === "Editing history");
  if (history && history.values.length === 0) {
    history.values.push({ label: "History", value: "No retained editing-history tags found" });
  }
  const ai = sections.find((section) => section.title === "AI & C2PA indicators");
  if (ai && ai.values.length === 0) {
    ai.values.push({
      label: "Embedded indicators",
      value:
        "No XMP/C2PA/PNG prompt tags embedded · stripped web downloads & invisible pixel watermarks (e.g. SynthID) cannot reveal deleted generator tags",
    });
  }
  const visible = sections.find((section) => section.title === "Visible content");
  if (visible && !ocrAvailable) {
    visible.values[0] = {
      label: "OCR",
      value: "Built-in browser OCR is not available; no text scan was run.",
    };
  }
  const thumbnailSection = sections.find((section) => section.title === "Embedded thumbnail");
  if (thumbnailSection) {
    thumbnailSection.values.push({
      label: "Preview",
      value: thumbnail ? "Embedded preview found" : "No embedded thumbnail found",
    });
  }

  const forensicsSection = sections.find((section) => section.title === "Image forensics");
  if (forensicsSection) {
    if (signalForensics) {
      forensicsSection.values.push(
        {
          label: "Pixel density (bitrate)",
          value: `${signalForensics.bitsPerPixel} (${signalForensics.compressionRatio})`,
        },
        {
          label: "Q90 ELA mean / peak",
          value: `${signalForensics.elaMeanDelta} / ${signalForensics.elaMaxDelta} (${signalForensics.elaHighRegionPercent}% high-error area)`,
        },
        {
          label: "8x8 JPEG block grid",
          value: `${signalForensics.jpegBlockGridRatio}x boundary ratio`,
        },
        {
          label: "Noise floor (Laplacian)",
          value: `${signalForensics.noiseFloorSigma} sigma · Edge energy ${signalForensics.edgeSharpness}`,
        },
        { label: "LSB bit-plane entropy", value: `${signalForensics.lsbEntropyBits} bits/bit` },
        {
          label: "Dynamic range & clipping",
          value: `${signalForensics.dynamicRange} · Dark ${signalForensics.clippedShadowPercent}% / Bright ${signalForensics.clippedHighlightPercent}%`,
        },
        {
          label: "Smooth / grainless area",
          value: `${signalForensics.flatSmoothBlockPercent}% low-noise regions`,
        },
        {
          label: "Dimension geometry",
          value: signalForensics.dimensionGeometryHint,
        },
        {
          label: "Spatial ELA anomaly (4x4)",
          value: signalForensics.elaSpatialAnomaly,
        },
        {
          label: "Resampling periodicity",
          value: signalForensics.resamplingHint,
        },
      );
    } else if (hasDimensions && file.size > 0) {
      const bpp = (file.size * 8) / (finalWidth * finalHeight);
      forensicsSection.values.push({
        label: "Pixel density (bitrate)",
        value: `${bpp.toFixed(2)} bpp (${((finalWidth * finalHeight * 3) / file.size).toFixed(1)}:1 vs 24-bit raw)`,
      });
    }
  }

  const hasMetadataProvenanceTags = allTags.some((t) =>
    /\b(EXIF|GPS|Dates|Device|Signatures|AI|General|Embedded Text)\b/i.test(t.category),
  );
  const zeroHeaderDiagnosis = !hasMetadataProvenanceTags
    ? buildZeroHeaderDiagnosis({
        format,
        ...(signalForensics ? { signal: signalForensics } : {}),
        trailingBytes: containerDetails.trailingBytes,
      })
    : undefined;

  return {
    mediaKind: "image",
    filename,
    format,
    mimeType: file.type || "Unknown",
    fileSize: formatBytes(file.size),
    rawBytesSize: file.size,
    modifiedDate,
    analyzedAt,
    dimensions: hasDimensions ? `${finalWidth} × ${finalHeight} px` : "Unavailable",
    megapixels: hasDimensions
      ? `${((finalWidth * finalHeight) / 1_000_000).toFixed(2)} MP`
      : "Unavailable",
    aspectRatio,
    resolution: hasDimensions ? `${finalWidth} × ${finalHeight} px` : "Unavailable",
    dpi: resolvedDpi,
    bitDepth: containerDetails.bitDepth,
    encoding: containerDetails.encoding,
    sourceLabel,
    ...(source?.sourceUrl ? { sourceUrl: source.sourceUrl } : {}),
    cryptographicHash: hash,
    perceptualHash: colors.differenceHash,
    totalTagsCount: allTags.length,
    historyTimeline: xmpForensics.historyTimeline,
    allTags,
    sections,
    colors: {
      averageRgb: colors.averageRgb,
      palette: colors.palette,
      histogram: colors.histogram,
    },
    ...(signalForensics ? { signalForensics } : {}),
    ...(zeroHeaderDiagnosis ? { zeroHeaderDiagnosis } : {}),
    thumbnail,
    thumbnailType: "image/jpeg",
    clearCopyNote:
      "A new full-size image copy is re-encoded locally. Embedded metadata is discarded; visible pixels are not changed intentionally.",
  };
}

const NEUTRAL_JFIF_SEGMENT = new Uint8Array([
  0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01,
  0x00, 0x00,
]);

const ALLOWED_PNG_CHUNKS = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);
const STRIPPED_WEBP_CHUNKS = new Set(["EXIF", "XMP ", "ICCP", "C2PA", "JUMB"]);

function concatByteArrays(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const output = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

function writeUint32LE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
  target[offset + 3] = (value >>> 24) & 0xff;
}

export function stripJpegMetadata(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return concatByteArrays([bytes]);
  }

  const parts: Uint8Array[] = [new Uint8Array([0xff, 0xd8])];
  let offset = 2;
  let emittedJfif = false;

  while (offset < bytes.length) {
    while (offset < bytes.length && bytes[offset] !== 0xff) offset += 1;
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) break;

    const marker = bytes[offset];
    if (marker === undefined) break;
    offset += 1;

    if (marker === 0xd9) {
      parts.push(new Uint8Array([0xff, 0xd9]));
      break;
    }

    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(new Uint8Array([0xff, marker]));
      continue;
    }

    if (offset + 2 > bytes.length) {
      return concatByteArrays([bytes]);
    }

    const segmentLength = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) {
      return concatByteArrays([bytes]);
    }

    if (marker === 0xe0) {
      const isJfif =
        segmentLength >= 7 &&
        bytes[offset + 2] === 0x4a &&
        bytes[offset + 3] === 0x46 &&
        bytes[offset + 4] === 0x49 &&
        bytes[offset + 5] === 0x46 &&
        bytes[offset + 6] === 0x00;
      if (isJfif && !emittedJfif) {
        parts.push(NEUTRAL_JFIF_SEGMENT);
        emittedJfif = true;
      }
      offset += segmentLength;
      continue;
    }

    if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) {
      offset += segmentLength;
      continue;
    }

    if (marker === 0xda) {
      parts.push(new Uint8Array([0xff, marker]));
      parts.push(bytes.subarray(offset, offset + segmentLength));
      const scanStart = offset + segmentLength;
      let pos = scanStart;
      let foundNextMarker = false;

      while (pos < bytes.length) {
        if (bytes[pos] === 0xff) {
          let nextPos = pos + 1;
          while (nextPos < bytes.length && bytes[nextPos] === 0xff) nextPos += 1;
          if (nextPos >= bytes.length) {
            pos = bytes.length;
            break;
          }
          const nextByte = bytes[nextPos];
          if (
            nextByte === 0x00 ||
            (nextByte !== undefined && nextByte >= 0xd0 && nextByte <= 0xd7)
          ) {
            pos = nextPos + 1;
            continue;
          }
          parts.push(bytes.subarray(scanStart, pos));
          offset = pos;
          foundNextMarker = true;
          break;
        }
        pos += 1;
      }

      if (!foundNextMarker) {
        parts.push(bytes.subarray(scanStart, bytes.length));
        offset = bytes.length;
      }
      continue;
    }

    parts.push(new Uint8Array([0xff, marker]));
    parts.push(bytes.subarray(offset, offset + segmentLength));
    offset += segmentLength;
  }

  return concatByteArrays(parts);
}

export function stripPngMetadata(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    bytes.length < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return concatByteArrays([bytes]);
  }

  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let offset = 8;
  let sawIhdr = false;
  let sawIend = false;

  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    if (offset + 12 + length > bytes.length) {
      return concatByteArrays([bytes]);
    }
    const type = String.fromCharCode(
      bytes[offset + 4] ?? 0,
      bytes[offset + 5] ?? 0,
      bytes[offset + 6] ?? 0,
      bytes[offset + 7] ?? 0,
    );
    if (type === "IHDR") sawIhdr = true;
    if (ALLOWED_PNG_CHUNKS.has(type)) {
      parts.push(bytes.subarray(offset, offset + 12 + length));
    }
    offset += 12 + length;
    if (type === "IEND") {
      sawIend = true;
      break;
    }
  }

  if (!sawIhdr || !sawIend) {
    return concatByteArrays([bytes]);
  }
  return concatByteArrays(parts);
}

export function stripWebpMetadata(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    bytes.length < 12 ||
    String.fromCharCode(...bytes.slice(0, 4)) !== "RIFF" ||
    String.fromCharCode(...bytes.slice(8, 12)) !== "WEBP"
  ) {
    return concatByteArrays([bytes]);
  }

  const declaredEnd = Math.min(bytes.length, 8 + readUint32LE(bytes, 4));
  const keptChunks: Uint8Array[] = [];
  let offset = 12;

  while (offset + 8 <= declaredEnd) {
    const fourCC = String.fromCharCode(
      bytes[offset] ?? 0,
      bytes[offset + 1] ?? 0,
      bytes[offset + 2] ?? 0,
      bytes[offset + 3] ?? 0,
    );
    const chunkSize = readUint32LE(bytes, offset + 4);
    const paddedSize = chunkSize + (chunkSize % 2);
    if (offset + 8 + chunkSize > bytes.length) {
      return concatByteArrays([bytes]);
    }

    if (!STRIPPED_WEBP_CHUNKS.has(fourCC)) {
      const chunkBuffer = new Uint8Array(8 + paddedSize);
      chunkBuffer.set(bytes.subarray(offset, offset + 8 + chunkSize), 0);
      if (fourCC === "VP8X" && chunkSize >= 10) {
        // Clear ICC (0x20), EXIF (0x08), and XMP (0x04) feature flags while preserving alpha & animation.
        chunkBuffer[8] = (chunkBuffer[8] ?? 0) & ~(0x20 | 0x08 | 0x04);
      }
      keptChunks.push(chunkBuffer);
    }

    offset += 8 + paddedSize;
  }

  let chunksPayloadSize = 0;
  for (const chunk of keptChunks) chunksPayloadSize += chunk.byteLength;

  const header = new Uint8Array(12);
  header.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  writeUint32LE(header, 4, 4 + chunksPayloadSize);
  header.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP

  return concatByteArrays([header, ...keptChunks]);
}

export function stripSvgMetadata(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const text = new TextDecoder().decode(bytes);
  const cleaned = text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<metadata\b[^>]*>[\s\S]*?<\/metadata>/gi, "")
    .replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, "")
    .replace(/<desc\b[^>]*>[\s\S]*?<\/desc>/gi, "")
    .replace(/\s+(?:inkscape|sodipodi|sketch):[a-zA-Z0-9_-]+="[^"]*"/g, "")
    .trim();
  const encoded = new TextEncoder().encode(cleaned);
  return concatByteArrays([encoded]);
}

export function stripGifMetadata(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.length < 14 || String.fromCharCode(...bytes.slice(0, 3)) !== "GIF") {
    return concatByteArrays([bytes]);
  }
  const packed = bytes[10] ?? 0;
  const gctSize = packed & 0x80 ? 3 * (1 << ((packed & 0x07) + 1)) : 0;
  const headerEnd = 13 + gctSize;
  if (headerEnd > bytes.length) return concatByteArrays([bytes]);

  const parts: Uint8Array[] = [bytes.subarray(0, headerEnd)];
  let pos = headerEnd;

  while (pos < bytes.length) {
    const b = bytes[pos] ?? 0x3b;
    if (b === 0x3b) {
      parts.push(new Uint8Array([0x3b]));
      break;
    }
    if (b === 0x2c && pos + 10 <= bytes.length) {
      const start = pos;
      const lPacked = bytes[pos + 9] ?? 0;
      const lctSize = lPacked & 0x80 ? 3 * (1 << ((lPacked & 0x07) + 1)) : 0;
      pos += 10 + lctSize + 1;
      while (pos < bytes.length) {
        const sbLen = bytes[pos] ?? 0;
        pos += 1 + sbLen;
        if (sbLen === 0) break;
      }
      parts.push(bytes.subarray(start, Math.min(bytes.length, pos)));
    } else if (b === 0x21 && pos + 2 < bytes.length) {
      const start = pos;
      const label = bytes[pos + 1] ?? 0;
      const isAppExt = label === 0xff && pos + 14 <= bytes.length;
      const appId = isAppExt ? String.fromCharCode(...bytes.slice(pos + 3, pos + 14)) : "";
      pos += 2;
      while (pos < bytes.length) {
        const sbLen = bytes[pos] ?? 0;
        pos += 1 + sbLen;
        if (sbLen === 0) break;
      }
      // Strip GIF Comments (0xFE) and XMP DataXMP blocks while keeping animations intact
      if (label !== 0xfe && appId !== "XMP DataXMP") {
        parts.push(bytes.subarray(start, Math.min(bytes.length, pos)));
      }
    } else {
      parts.push(bytes.subarray(pos));
      break;
    }
  }
  return concatByteArrays(parts);
}

export function stripImageContainerMetadata(
  bytes: Uint8Array,
  mimeType = "",
): Uint8Array<ArrayBuffer> {
  const format = detectImageFormat(bytes, mimeType);
  if (format === "JPEG") return stripJpegMetadata(bytes);
  if (format === "PNG") return stripPngMetadata(bytes);
  if (format === "WebP") return stripWebpMetadata(bytes);
  if (format === "GIF") return stripGifMetadata(bytes);
  if (mimeType.toLowerCase().includes("image/svg")) return stripSvgMetadata(bytes);
  return concatByteArrays([bytes]);
}

function mimeTypeFromFormat(format: string, fallback: string): string {
  if (format === "JPEG") return "image/jpeg";
  if (format === "PNG") return "image/png";
  if (format === "WebP") return "image/webp";
  if (format === "GIF") return "image/gif";
  if (format === "AVIF") return "image/avif";
  if (format === "HEIC") return "image/heic";
  return fallback || "image/png";
}

async function decodeBlobToCanvas(file: Blob): Promise<HTMLCanvasElement> {
  if (typeof document === "undefined") {
    throw new Error("This environment cannot render an image canvas.");
  }

  const probeCanvas = document.createElement("canvas");
  const probeContext = probeCanvas.getContext("2d");
  if (!probeContext || typeof probeCanvas.toBlob !== "function") {
    throw new Error("This browser cannot create a clean image copy.");
  }

  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      probeCanvas.width = bitmap.width;
      probeCanvas.height = bitmap.height;
      probeContext.drawImage(bitmap, 0, 0);
      bitmap.close();
      return probeCanvas;
    } catch {
      // Fall back to HTMLImageElement decoding below when createImageBitmap rejects a valid format.
    }
  }

  if (typeof Image === "undefined" || typeof URL.createObjectURL !== "function") {
    throw new Error("This browser cannot decode the image locally.");
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      const timeoutId = setTimeout(() => {
        element.onload = null;
        element.onerror = null;
        reject(new Error("Image decoding timed out."));
      }, 10_000);
      element.onload = () => {
        clearTimeout(timeoutId);
        resolve(element);
      };
      element.onerror = () => {
        clearTimeout(timeoutId);
        reject(new Error("This image could not be decoded locally."));
      };
      element.src = objectUrl;
    });
    probeCanvas.width = img.naturalWidth || img.width;
    probeCanvas.height = img.naturalHeight || img.height;
    if (probeCanvas.width <= 0 || probeCanvas.height <= 0) {
      throw new Error("This browser cannot create a clean image copy.");
    }
    probeContext.drawImage(img, 0, 0);
    return probeCanvas;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export type ImageOutputFormat = "original" | "webp" | "jpeg" | "png";
export type ImageFrameMode = "original" | "square" | "portrait";

export type ImageTransformOptions = {
  outputFormat?: ImageOutputFormat | undefined;
  maxDimension?: number | undefined;
  frameMode?: ImageFrameMode | undefined;
};

function sampleStudioBackground(source: HTMLCanvasElement): string {
  const ctx = source.getContext("2d", { willReadFrequently: true });
  if (!ctx || source.width < 2 || source.height < 2) return "#ffffff";
  const coords: Array<[number, number]> = [
    [1, 1],
    [source.width - 2, 1],
    [1, source.height - 2],
    [source.width - 2, source.height - 2],
  ];
  let red = 0;
  let green = 0;
  let blue = 0;
  let opaqueCount = 0;
  for (const [x, y] of coords) {
    try {
      const pixel = ctx.getImageData(x, y, 1, 1).data;
      const alpha = pixel[3] ?? 0;
      if (alpha >= 200) {
        red += pixel[0] ?? 255;
        green += pixel[1] ?? 255;
        blue += pixel[2] ?? 255;
        opaqueCount += 1;
      }
    } catch {
      return "#ffffff";
    }
  }
  if (opaqueCount === 0) return "#ffffff";
  return `rgb(${Math.round(red / opaqueCount)}, ${Math.round(green / opaqueCount)}, ${Math.round(blue / opaqueCount)})`;
}

function renderTransformedCanvas(
  source: HTMLCanvasElement,
  targetMime: string,
  options?: ImageTransformOptions,
): HTMLCanvasElement {
  const srcW = source.width;
  const srcH = source.height;
  const frameMode = options?.frameMode ?? "original";
  const maxDim =
    typeof options?.maxDimension === "number" && options.maxDimension > 0
      ? options.maxDimension
      : 0;

  let targetW = srcW;
  let targetH = srcH;
  let drawX = 0;
  let drawY = 0;
  let drawW = srcW;
  let drawH = srcH;
  let needsFill = targetMime === "image/jpeg";

  if (frameMode === "square" || frameMode === "portrait") {
    const cap = maxDim > 0 ? maxDim : Math.min(2000, Math.max(srcW, srcH));
    targetH = cap;
    targetW = frameMode === "square" ? cap : Math.round(cap * 0.8);
    // Keep clean 4% studio breathing room while ensuring the entire jewelry piece stays uncropped.
    const innerW = Math.round(targetW * 0.92);
    const innerH = Math.round(targetH * 0.92);
    const scale = Math.min(innerW / srcW, innerH / srcH);
    drawW = Math.max(1, Math.round(srcW * scale));
    drawH = Math.max(1, Math.round(srcH * scale));
    drawX = Math.round((targetW - drawW) / 2);
    drawY = Math.round((targetH - drawH) / 2);
    needsFill = true;
  } else if (maxDim > 0 && Math.max(srcW, srcH) > maxDim) {
    const scale = maxDim / Math.max(srcW, srcH);
    targetW = Math.max(1, Math.round(srcW * scale));
    targetH = Math.max(1, Math.round(srcH * scale));
    drawW = targetW;
    drawH = targetH;
  }

  if (targetW === srcW && targetH === srcH && drawX === 0 && drawY === 0 && !needsFill) {
    return source;
  }

  const output = document.createElement("canvas");
  output.width = targetW;
  output.height = targetH;
  const ctx = output.getContext("2d");
  if (!ctx) {
    return source;
  }

  if (needsFill) {
    ctx.fillStyle = sampleStudioBackground(source);
    ctx.fillRect(0, 0, targetW, targetH);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, srcW, srcH, drawX, drawY, drawW, drawH);
  return output;
}

function resolveTargetOutputMime(inputMime: string, outputFormat?: ImageOutputFormat): string {
  if (outputFormat === "webp") return "image/webp";
  if (outputFormat === "jpeg") return "image/jpeg";
  if (outputFormat === "png") return "image/png";
  if (inputMime === "image/jpeg" || inputMime === "image/jpg") return "image/jpeg";
  if (inputMime === "image/webp") return "image/webp";
  return "image/png";
}

export async function createMetadataFreeCopy(
  file: Blob,
  mimeType: string,
  options?: ImageTransformOptions,
): Promise<Blob> {
  const normalizedInputType =
    (mimeType || file.type || "").split(";")[0]?.trim().toLowerCase() ?? "";
  const rawBytes = await readBlobBytes(file);
  const videoFmt = detectVideoFormat(rawBytes, normalizedInputType);
  if (videoFmt || normalizedInputType.startsWith("video/")) {
    const cleanVideoBytes = stripVideoContainerMetadata(rawBytes, normalizedInputType);
    const outMime = videoFmt
      ? videoMimeTypeFromFormat(videoFmt, normalizedInputType)
      : normalizedInputType || "video/mp4";
    return new Blob([cleanVideoBytes], { type: outMime });
  }

  const targetType = resolveTargetOutputMime(normalizedInputType, options?.outputFormat);
  const quality = targetType === "image/png" ? 1 : targetType === "image/webp" ? 0.9 : 0.94;

  const sourceCanvas = await decodeBlobToCanvas(file);
  const finalCanvas = renderTransformedCanvas(sourceCanvas, targetType, options);
  let encodedBlob: Blob;
  try {
    encodedBlob = await new Promise<Blob>((resolve, reject) => {
      finalCanvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error("The clean image copy could not be created."));
        },
        targetType,
        quality,
      );
    });
  } finally {
    if (finalCanvas !== sourceCanvas) {
      finalCanvas.width = 0;
      finalCanvas.height = 0;
    }
    sourceCanvas.width = 0;
    sourceCanvas.height = 0;
  }

  const encodedBytes = await readBlobBytes(encodedBlob);
  const actualFormat = detectImageFormat(encodedBytes, encodedBlob.type || targetType);
  const actualMime = mimeTypeFromFormat(actualFormat, encodedBlob.type || targetType);
  const strippedBytes = stripImageContainerMetadata(encodedBytes, actualMime);
  return new Blob([strippedBytes], { type: actualMime });
}

export async function sanitizeImageBytes(
  bytes: Uint8Array,
  contentType = "",
  options?: ImageTransformOptions,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; mimeType: string; reencoded: boolean }> {
  const normalizedType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const detectedFormat = detectImageFormat(bytes, normalizedType);
  const resolvedMime = mimeTypeFromFormat(detectedFormat, normalizedType);

  if (normalizedType.includes("image/svg")) {
    return {
      bytes: stripSvgMetadata(bytes),
      mimeType: "image/svg+xml",
      reencoded: false,
    };
  }

  try {
    const sourceBlob = new Blob([concatByteArrays([bytes])], { type: resolvedMime });
    const cleanBlob = await createMetadataFreeCopy(sourceBlob, resolvedMime, options);
    const cleanBytes = await readBlobBytes(cleanBlob);
    const finalFormat = detectImageFormat(cleanBytes, cleanBlob.type || resolvedMime);
    return {
      bytes: cleanBytes,
      mimeType: mimeTypeFromFormat(finalFormat, cleanBlob.type || resolvedMime),
      reencoded: true,
    };
  } catch {
    const stripped = stripImageContainerMetadata(bytes, resolvedMime);
    const finalFormat = detectImageFormat(stripped, resolvedMime);
    return {
      bytes: stripped,
      mimeType: mimeTypeFromFormat(finalFormat, resolvedMime),
      reencoded: false,
    };
  }
}

export type LuxuryAdCreativeVariant =
  | "meta-feed-4x5"
  | "story-whatsapp-9x16"
  | "pinterest-2x3"
  | "shopping-1x1"
  | "discover-16x9"
  | "og-1200x630";

export type LuxuryAdCreativeSpec = {
  variant: LuxuryAdCreativeVariant;
  brandName: string;
  brandDomain: string;
  productTitle: string;
  subline: string;
  outputFormat?: ImageOutputFormat | undefined;
};

function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth || !current) {
      current = candidate;
    } else {
      lines.push(current);
      if (lines.length === maxLines - 1) {
        current = word;
        break;
      }
      current = word;
    }
  }
  if (current) lines.push(current);

  if (lines.length > maxLines) {
    lines.length = maxLines;
  }
  const lastIndex = lines.length - 1;
  const lastLine = lines[lastIndex];
  if (lastLine && ctx.measureText(lastLine).width > maxWidth) {
    let trimmed = lastLine;
    while (trimmed.length > 3 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
      trimmed = trimmed.slice(0, -1);
    }
    lines[lastIndex] = `${trimmed.trimEnd()}…`;
  }
  return lines;
}

export async function renderLuxuryAdCreative(
  bytes: Uint8Array,
  contentType: string,
  spec: LuxuryAdCreativeSpec,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; mimeType: string } | null> {
  if (typeof document === "undefined") return null;

  const normalizedType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalizedType.includes("image/svg")) return null;

  const detectedFormat = detectImageFormat(bytes, normalizedType);
  const resolvedMime = mimeTypeFromFormat(detectedFormat, normalizedType);
  const targetMime =
    spec.outputFormat === "jpeg"
      ? "image/jpeg"
      : spec.outputFormat === "png"
        ? "image/png"
        : "image/webp";

  let sourceCanvas: HTMLCanvasElement;
  try {
    const blob = new Blob([concatByteArrays([bytes])], { type: resolvedMime });
    sourceCanvas = await decodeBlobToCanvas(blob);
  } catch {
    return null;
  }

  const isStory = spec.variant === "story-whatsapp-9x16";
  const isPinterest = spec.variant === "pinterest-2x3";
  const isShopping = spec.variant === "shopping-1x1";
  const isDiscover = spec.variant === "discover-16x9";
  const isOg = spec.variant === "og-1200x630";
  const width = isShopping ? 1500 : isDiscover ? 1280 : isOg ? 1200 : isPinterest ? 1000 : 1080;
  const height = isShopping
    ? 1500
    : isDiscover
      ? 720
      : isOg
        ? 630
        : isStory
          ? 1920
          : isPinterest
            ? 1500
            : 1350;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx || typeof canvas.toBlob !== "function") {
    sourceCanvas.width = 0;
    sourceCanvas.height = 0;
    return null;
  }

  try {
    const studioBg = sampleStudioBackground(sourceCanvas);

    if (isShopping || isDiscover || isOg) {
      // Clean studio framing with zero overlaid text for Google Shopping (1500x1500),
      // Google Discover (1280x720 16:9), and OpenGraph link previews (1200x630).
      ctx.fillStyle = studioBg;
      ctx.fillRect(0, 0, width, height);
      const pad = isShopping ? 75 : 36;
      const availW = width - pad * 2;
      const availH = height - pad * 2;
      const scale = Math.min(availW / sourceCanvas.width, availH / sourceCanvas.height);
      const drawW = Math.max(1, Math.round(sourceCanvas.width * scale));
      const drawH = Math.max(1, Math.round(sourceCanvas.height * scale));
      const drawX = Math.round((width - drawW) / 2);
      const drawY = Math.round((height - drawH) / 2);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(
        sourceCanvas,
        0,
        0,
        sourceCanvas.width,
        sourceCanvas.height,
        drawX,
        drawY,
        drawW,
        drawH,
      );
    } else {
      // Warm museum alabaster backdrop — calm, quiet-luxury editorial tone (zero visual fatigue).
      ctx.fillStyle = "#FAF8F4";
      ctx.fillRect(0, 0, width, height);

      // Subtle champagne outer hairline frame.
      const margin = isStory ? 56 : 44;
      ctx.strokeStyle = "#DDD4C6";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(margin, margin, width - margin * 2, height - margin * 2);

      // Respect Instagram/WhatsApp top & bottom safe zones on 9:16 stories.
      const topSafe = isStory ? 230 : isPinterest ? 112 : 108;
      const brandText = spec.brandName.trim().toUpperCase() || "STUDIO VAULT";

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#1E3A2F";
      ctx.font = '600 22px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
      ctx.fillText(brandText.split("").join(" "), width / 2, topSafe);

      // Subtle diamond divider ornament.
      ctx.fillStyle = "#A9926E";
      ctx.font = "400 16px Georgia, serif";
      ctx.fillText("✦", width / 2, topSafe + 34);

      // Recessed studio image window matched seamlessly to source background tone.
      const frameX = isStory ? 96 : isPinterest ? 82 : 86;
      const frameY = isStory ? topSafe + 82 : topSafe + 64;
      const frameW = width - frameX * 2;
      const frameH = isStory ? 960 : isPinterest ? 930 : 810;

      ctx.fillStyle = studioBg;
      ctx.fillRect(frameX, frameY, frameW, frameH);

      // Draw jewelry centered with crisp breathing room — never cropped.
      const pad = 34;
      const availW = frameW - pad * 2;
      const availH = frameH - pad * 2;
      const scale = Math.min(availW / sourceCanvas.width, availH / sourceCanvas.height);
      const drawW = Math.max(1, Math.round(sourceCanvas.width * scale));
      const drawH = Math.max(1, Math.round(sourceCanvas.height * scale));
      const drawX = Math.round(frameX + (frameW - drawW) / 2);
      const drawY = Math.round(frameY + (frameH - drawH) / 2);

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(
        sourceCanvas,
        0,
        0,
        sourceCanvas.width,
        sourceCanvas.height,
        drawX,
        drawY,
        drawW,
        drawH,
      );

      // Delicate inner frame around studio window.
      ctx.strokeStyle = "#E5DDD0";
      ctx.lineWidth = 1;
      ctx.strokeRect(frameX, frameY, frameW, frameH);

      // Refined Georgia serif product title below image.
      const titleStartY = frameY + frameH + (isStory ? 92 : isPinterest ? 72 : 66);
      ctx.fillStyle = "#1C2420";
      ctx.font = '400 38px Georgia, "Times New Roman", serif';
      const titleLines = wrapCanvasLines(ctx, spec.productTitle, width - 170, 2);
      titleLines.forEach((line, idx) => {
        ctx.fillText(line, width / 2, titleStartY + idx * 48);
      });

      const afterTitleY = titleStartY + titleLines.length * 48 + 16;

      // Quiet attribute subline (Carat · Shape · Metal / Certification).
      ctx.fillStyle = "#6B655D";
      ctx.font = '600 16px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
      ctx.fillText(spec.subline, width / 2, afterTitleY);

      // Subtle hairline separator above trust pillars.
      const dividerY = afterTitleY + (isStory ? 54 : 36);
      ctx.strokeStyle = "#DDD4C6";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(width / 2 - 120, dividerY);
      ctx.lineTo(width / 2 + 120, dividerY);
      ctx.stroke();

      // Silent risk-reversal trust footer (non-pushy luxury reassurance).
      const trustY = dividerY + (isStory ? 46 : 34);
      ctx.fillStyle = "#3E4A44";
      ctx.font = '500 15px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
      ctx.fillText(
        "FREE RESIZING   ·   INSURED DELIVERY   ·   30-DAY RETURNS   ·   LIFETIME WARRANTY",
        width / 2,
        trustY,
      );

      // Quiet domain signature (kept inside Story safe zone).
      const domainY = isStory ? trustY + 62 : height - margin - 34;
      ctx.fillStyle = "#1E3A2F";
      ctx.font = '600 16px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
      const domainText = spec.brandDomain.trim().toUpperCase() || "TIMESJEWELS.COM";
      ctx.fillText(
        isStory
          ? `PRIVATE CONSULTATION  ·  ${domainText}`
          : isPinterest
            ? `SAVE FOR INSPIRATION  ·  ${domainText}`
            : domainText,
        width / 2,
        domainY,
      );
    }

    const encodedBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error("Could not encode luxury ad creative."));
        },
        targetMime,
        targetMime === "image/png" ? 1 : 0.9,
      );
    });

    const encodedBytes = await readBlobBytes(encodedBlob);
    const actualFormat = detectImageFormat(encodedBytes, encodedBlob.type || targetMime);
    const actualMime = mimeTypeFromFormat(actualFormat, encodedBlob.type || targetMime);
    const strippedBytes = stripImageContainerMetadata(encodedBytes, actualMime);
    return { bytes: strippedBytes, mimeType: actualMime };
  } catch {
    return null;
  } finally {
    sourceCanvas.width = 0;
    sourceCanvas.height = 0;
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function downloadImage(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export type CleanBrandOwnership = {
  title: string;
  description: string;
  brandName: string;
  copyright: string;
  url: string;
};

function escapeXmpValue(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function pngCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i] ?? 0;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngTextChunk(keyword: string, value: string): Uint8Array {
  const enc = new TextEncoder();
  const keyBytes = enc.encode(keyword.slice(0, 79));
  const valBytes = enc.encode(value.replace(/\0/g, ""));
  const dataLen = keyBytes.length + 1 + valBytes.length;
  const chunk = new Uint8Array(12 + dataLen);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, dataLen, false);
  chunk.set([0x74, 0x45, 0x58, 0x74], 4); // tEXt
  chunk.set(keyBytes, 8);
  chunk[8 + keyBytes.length] = 0;
  chunk.set(valBytes, 9 + keyBytes.length);
  const crc = pngCrc32(chunk.subarray(4, 8 + dataLen));
  view.setUint32(8 + dataLen, crc, false);
  return chunk;
}

function buildCleanBrandXmpXml(meta: CleanBrandOwnership): string {
  return (
    `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>` +
    `<x:xmpmeta xmlns:x="adobe:ns:meta/">` +
    `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
    `<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmpRights="http://ns.adobe.com/xap/1.0/rights/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/">` +
    `<dc:title>${escapeXmpValue(meta.title)}</dc:title>` +
    `<dc:description>${escapeXmpValue(meta.description)}</dc:description>` +
    `<dc:creator>${escapeXmpValue(meta.brandName)}</dc:creator>` +
    `<photoshop:Credit>${escapeXmpValue(meta.brandName)}</photoshop:Credit>` +
    `<dc:rights>${escapeXmpValue(meta.copyright)}</dc:rights>` +
    `<xmpRights:WebStatement>${escapeXmpValue(meta.url)}</xmpRights:WebStatement>` +
    `</rdf:Description></rdf:RDF></x:xmpmeta>` +
    `<?xpacket end="w"?>`
  );
}

function makeWebpChunk(fourCC: string, payload: Uint8Array): Uint8Array {
  const paddedLen = payload.byteLength + (payload.byteLength % 2);
  const out = new Uint8Array(8 + paddedLen);
  out.set(new TextEncoder().encode(fourCC.slice(0, 4)), 0);
  writeUint32LE(out, 4, payload.byteLength);
  out.set(payload, 8);
  return out;
}

/**
 * Injects clean brand-only SEO ownership metadata (Title, Description, Creator, Copyright)
 * into JPEG, PNG, and WebP outputs AFTER all source/camera/editing history has been stripped.
 * Zero GPS, zero camera, zero history.
 */
export function injectCleanBrandOwnership(
  bytes: Uint8Array,
  mimeType: string,
  meta: CleanBrandOwnership,
): Uint8Array<ArrayBuffer> {
  const format = detectImageFormat(bytes, mimeType);
  if (format === "JPEG" && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const header = new TextEncoder().encode("http://ns.adobe.com/xap/1.0/\0");
    const body = new TextEncoder().encode(buildCleanBrandXmpXml(meta));
    const segmentLen = 2 + header.length + body.length;
    if (segmentLen <= 65535) {
      const app1 = new Uint8Array(2 + segmentLen);
      app1[0] = 0xff;
      app1[1] = 0xe1;
      app1[2] = (segmentLen >>> 8) & 0xff;
      app1[3] = segmentLen & 0xff;
      app1.set(header, 4);
      app1.set(body, 4 + header.length);
      return concatByteArrays([bytes.subarray(0, 2), app1, bytes.subarray(2)]);
    }
  }

  if (format === "PNG" && bytes.length >= 33) {
    const ihdrLen = readUint32BE(bytes, 8);
    const afterIhdr = 8 + 12 + ihdrLen;
    if (afterIhdr <= bytes.length) {
      const textChunks = [
        makePngTextChunk("Title", meta.title),
        makePngTextChunk("Description", meta.description),
        makePngTextChunk("Author", meta.brandName),
        makePngTextChunk("Copyright", meta.copyright),
        makePngTextChunk("Source", meta.url),
      ];
      return concatByteArrays([
        bytes.subarray(0, afterIhdr),
        ...textChunks,
        bytes.subarray(afterIhdr),
      ]);
    }
  }

  if (format === "WebP" && bytes.length >= 20) {
    const xmpBytes = new TextEncoder().encode(buildCleanBrandXmpXml(meta));
    const xmpChunk = makeWebpChunk("XMP ", xmpBytes);
    const bodyChunks: Uint8Array[] = [];
    let hasVp8x = false;
    let width = 0;
    let height = 0;
    let hasAlpha = false;
    let offset = 12;

    while (offset + 8 <= bytes.length) {
      const fourCC = String.fromCharCode(...bytes.slice(offset, offset + 4));
      const len = readUint32LE(bytes, offset + 4);
      const chunkTotal = 8 + len + (len % 2);
      if (offset + 8 + len > bytes.length) break;
      const chunkEnd = Math.min(bytes.length, offset + chunkTotal);
      const payload = bytes.subarray(offset + 8, offset + 8 + len);

      if (fourCC === "XMP ") {
        offset = chunkEnd;
        continue;
      }
      if (fourCC === "VP8X" && len >= 10) {
        hasVp8x = true;
        const copy = bytes.slice(offset, chunkEnd);
        copy[8] = (copy[8] ?? 0) | 0x04; // Set XMP flag
        bodyChunks.push(copy);
      } else {
        if (
          fourCC === "VP8 " &&
          payload.length >= 10 &&
          payload[3] === 0x9d &&
          payload[4] === 0x01 &&
          payload[5] === 0x2a
        ) {
          width = ((payload[6] ?? 0) | ((payload[7] ?? 0) << 8)) & 0x3fff;
          height = ((payload[8] ?? 0) | ((payload[9] ?? 0) << 8)) & 0x3fff;
        } else if (fourCC === "VP8L" && payload.length >= 5 && payload[0] === 0x2f) {
          const bits =
            ((payload[1] ?? 0) |
              ((payload[2] ?? 0) << 8) |
              ((payload[3] ?? 0) << 16) |
              ((payload[4] ?? 0) << 24)) >>>
            0;
          width = (bits & 0x3fff) + 1;
          height = ((bits >>> 14) & 0x3fff) + 1;
          hasAlpha = ((bits >>> 28) & 1) === 1;
        } else if (fourCC === "ALPH") {
          hasAlpha = true;
        }
        bodyChunks.push(bytes.subarray(offset, chunkEnd));
      }
      offset = chunkEnd;
    }

    if (!hasVp8x && width > 0 && height > 0) {
      const vp8xPayload = new Uint8Array(10);
      vp8xPayload[0] = 0x04 | (hasAlpha ? 0x10 : 0x00);
      const wM1 = width - 1;
      const hM1 = height - 1;
      vp8xPayload[4] = wM1 & 0xff;
      vp8xPayload[5] = (wM1 >>> 8) & 0xff;
      vp8xPayload[6] = (wM1 >>> 16) & 0xff;
      vp8xPayload[7] = hM1 & 0xff;
      vp8xPayload[8] = (hM1 >>> 8) & 0xff;
      vp8xPayload[9] = (hM1 >>> 16) & 0xff;
      bodyChunks.unshift(makeWebpChunk("VP8X", vp8xPayload));
    }

    const header = new Uint8Array(12);
    header.set(new TextEncoder().encode("RIFF"), 0);
    header.set(new TextEncoder().encode("WEBP"), 8);
    const merged = concatByteArrays([header, ...bodyChunks, xmpChunk]);
    writeUint32LE(merged, 4, merged.byteLength - 8);
    return merged;
  }

  return concatByteArrays([bytes]);
}

export function metadataFreeFilename(
  filename: string,
  mimeType: string,
  startingPrefix?: string,
): string {
  const lowerMime = mimeType.toLowerCase();
  const extension =
    lowerMime === "video/quicktime"
      ? "mov"
      : lowerMime === "video/webm"
        ? "webm"
        : lowerMime === "video/x-matroska"
          ? "mkv"
          : lowerMime === "video/x-msvideo"
            ? "avi"
            : lowerMime.startsWith("video/")
              ? "mp4"
              : lowerMime === "image/jpeg"
                ? "jpg"
                : lowerMime === "image/webp"
                  ? "webp"
                  : "png";
  const stem = filename.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]+/g, "-") || "media";
  const cleanPrefix = (startingPrefix ?? "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleanPrefix ? `${cleanPrefix}-${stem}-clean.${extension}` : `${stem}-clean.${extension}`;
}
