import {
  extractC2paJumbfBytes,
  parseC2paManifest,
  type C2paForensicsResult,
} from "@/lib/c2pa-forensics";
import {
  type AnalyzeImageSource,
  type ImageAuditReport,
  type ImageDataSection,
  type ImageHistoryEvent,
  type ImagePaletteColor,
  type ImageTagEntry,
  type XmpForensics,
  classifyMediaOriginUrl,
  computeDHashDistance,
  formatBytes,
  summarizeRgbaPixels,
} from "@/lib/image-forensics";
import {
  analyzeCanvasSignalForensics,
  buildZeroHeaderDiagnosis,
  type SignalForensicsResult,
} from "@/lib/signal-forensics";

const MAC_EPOCH_OFFSET_MS = Date.UTC(1904, 0, 1, 0, 0, 0);

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)) >>> 0;
}

function readUint64BE(bytes: Uint8Array, offset: number): number {
  const high = readUint32BE(bytes, offset);
  const low = readUint32BE(bytes, offset + 4);
  return high * 4294967296 + low;
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "Unavailable";
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${secs.toFixed(1).padStart(4, "0")}`;
  }
  return `${mins}:${secs.toFixed(2).padStart(5, "0")} (${seconds.toFixed(2)}s)`;
}

function formatMacTimestamp(macSeconds: number): string | null {
  if (!Number.isFinite(macSeconds) || macSeconds <= 0) return null;
  const ms = MAC_EPOCH_OFFSET_MS + macSeconds * 1000;
  const date = new Date(ms);
  const year = date.getUTCFullYear();
  if (year < 1970 || year > 2100) return null;
  return date.toISOString();
}

function decodeIso639Packed(packed: number): string {
  const c1 = ((packed >> 10) & 0x1f) + 0x60;
  const c2 = ((packed >> 5) & 0x1f) + 0x60;
  const c3 = (packed & 0x1f) + 0x60;
  const code = String.fromCharCode(c1, c2, c3);
  return /^[a-z]{3}$/.test(code) ? code : "und";
}

function computeMatrixRotation(bytes: Uint8Array, matrixOffset: number): number {
  // tkhd 3x3 fixed-point 16.16 matrix: [a, b, u, c, d, v, x, y, w]
  if (matrixOffset + 36 > bytes.length) return 0;
  const a = (readUint32BE(bytes, matrixOffset) | 0) / 65536;
  const b = (readUint32BE(bytes, matrixOffset + 4) | 0) / 65536;
  const angle = Math.round((Math.atan2(b, a) * 180) / Math.PI);
  return ((angle % 360) + 360) % 360;
}

export function detectVideoFormat(bytes: Uint8Array, mimeType = ""): string {
  if (bytes.length >= 12 && readFourCC(bytes, 4) === "ftyp") {
    const brand = readFourCC(bytes, 8);
    if (brand === "avif" || brand === "avis" || brand === "heic" || brand === "mif1") {
      return "";
    }
    if (brand === "qt  ") return "MOV";
    if (brand === "M4V ") return "M4V";
    return "MP4";
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(256, bytes.length)));
    if (/matroska/i.test(head)) return "MKV";
    return "WebM";
  }
  if (bytes.length >= 12 && readFourCC(bytes, 0) === "RIFF" && readFourCC(bytes, 8) === "AVI ") {
    return "AVI";
  }
  const lowerMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (lowerMime === "video/quicktime") return "MOV";
  if (lowerMime === "video/webm") return "WebM";
  if (lowerMime === "video/x-matroska") return "MKV";
  if (lowerMime === "video/x-msvideo") return "AVI";
  if (lowerMime.startsWith("video/")) return lowerMime.slice(6).toUpperCase();
  return "";
}

export function videoMimeTypeFromFormat(format: string, fallback = "video/mp4"): string {
  if (format === "MOV") return "video/quicktime";
  if (format === "M4V") return "video/x-m4v";
  if (format === "MP4") return "video/mp4";
  if (format === "WebM") return "video/webm";
  if (format === "MKV") return "video/x-matroska";
  if (format === "AVI") return "video/x-msvideo";
  return fallback || "video/mp4";
}

type IsoBox = {
  type: string;
  start: number;
  headerSize: number;
  size: number;
  end: number;
};

function readIsoBoxes(bytes: Uint8Array, from: number, to: number): IsoBox[] {
  const boxes: IsoBox[] = [];
  let offset = from;
  while (offset + 8 <= to) {
    const rawSize = readUint32BE(bytes, offset);
    const type = readFourCC(bytes, offset + 4);
    let headerSize = 8;
    let size = rawSize;
    if (rawSize === 1) {
      if (offset + 16 > to) break;
      size = readUint64BE(bytes, offset + 8);
      headerSize = 16;
    } else if (rawSize === 0) {
      size = to - offset;
    }
    if (size < headerSize || offset + size > to) break;
    boxes.push({ type, start: offset, headerSize, size, end: offset + size });
    offset += size;
  }
  return boxes;
}

const ITUNES_TAG_LABELS: Record<string, { label: string; category: string }> = {
  "\u00a9nam": { label: "Title (©nam)", category: "General Metadata" },
  "\u00a9ART": { label: "Artist / Creator (©ART)", category: "Device & editing" },
  "\u00a9alb": { label: "Album (©alb)", category: "General Metadata" },
  "\u00a9day": { label: "Content Date (©day)", category: "Dates & times" },
  "\u00a9too": { label: "Encoder / Software (©too)", category: "Device & editing" },
  "\u00a9cmt": { label: "Comment (©cmt)", category: "Embedded Text" },
  "\u00a9cpy": { label: "Copyright (©cpy)", category: "Device & editing" },
  "\u00a9xyz": { label: "GPS Coordinates (©xyz)", category: "GPS location" },
  "\u00a9mak": { label: "Device Make (©mak)", category: "Camera & Codec" },
  "\u00a9mod": { label: "Device Model (©mod)", category: "Camera & Codec" },
  "\u00a9swr": { label: "Camera Software (©swr)", category: "Device & editing" },
  aART: { label: "Album Artist", category: "Device & editing" },
  desc: { label: "Description", category: "General Metadata" },
};

const CODEC_FRIENDLY_NAMES: Record<string, string> = {
  avc1: "H.264 / AVC (avc1)",
  avc3: "H.264 / AVC (avc3)",
  hvc1: "H.265 / HEVC (hvc1)",
  hev1: "H.265 / HEVC (hev1)",
  vp08: "VP8 (vp08)",
  vp09: "VP9 (vp09)",
  av01: "AV1 (av01)",
  mp4v: "MPEG-4 Visual",
  mp4a: "AAC Audio (mp4a)",
  Opus: "Opus Audio",
  "ac-3": "Dolby AC-3",
  "ec-3": "Dolby E-AC-3",
  lpcm: "Linear PCM Audio",
  sowt: "16-bit PCM Audio",
  tmcd: "QuickTime Timecode",
};

function parseMetaIlst(
  bytes: Uint8Array,
  metaBox: IsoBox,
  tags: ImageTagEntry[],
  keysMap: string[],
) {
  // QuickTime 'meta' box can either have a 4-byte FullBox version/flags OR start directly with children
  const probeFirst = readFourCC(bytes, metaBox.start + metaBox.headerSize + 4);
  const hasFullBoxHeader = !/^(hdlr|keys|ilst|uuid|free)$/.test(probeFirst);
  const childrenStart = metaBox.start + metaBox.headerSize + (hasFullBoxHeader ? 4 : 0);
  const children = readIsoBoxes(bytes, childrenStart, metaBox.end);

  const keysBox = children.find((b) => b.type === "keys");
  if (keysBox) {
    let kOff = keysBox.start + keysBox.headerSize + 4; // skip version+flags
    if (kOff + 4 <= keysBox.end) {
      const entryCount = readUint32BE(bytes, kOff);
      kOff += 4;
      for (let i = 0; i < Math.min(entryCount, 256) && kOff + 8 <= keysBox.end; i += 1) {
        const keySize = readUint32BE(bytes, kOff);
        if (keySize < 8 || kOff + keySize > keysBox.end) break;
        const val = new TextDecoder("utf-8", { fatal: false })
          .decode(bytes.subarray(kOff + 8, kOff + keySize))
          .replace(/\0/g, "")
          .trim();
        keysMap.push(val);
        kOff += keySize;
      }
    }
  }

  const ilstBox = children.find((b) => b.type === "ilst");
  if (!ilstBox) return;

  for (const item of readIsoBoxes(bytes, ilstBox.start + ilstBox.headerSize, ilstBox.end)) {
    const itemChildren = readIsoBoxes(bytes, item.start + item.headerSize, item.end);
    const dataBox = itemChildren.find((b) => b.type === "data");
    let rawValue = "";
    if (dataBox && dataBox.size >= dataBox.headerSize + 8) {
      const valBytes = bytes.subarray(dataBox.start + dataBox.headerSize + 8, dataBox.end);
      rawValue = new TextDecoder("utf-8", { fatal: false })
        .decode(valBytes)
        .replace(/\0/g, "")
        .trim();
    } else if (!dataBox) {
      rawValue = new TextDecoder("utf-8", { fatal: false })
        .decode(bytes.subarray(item.start + item.headerSize, item.end))
        .replace(/[^\x20-\x7E]/g, " ")
        .trim();
    }
    if (!rawValue) continue;

    // Numeric key index into `keys` box (QuickTime MDTA) or FourCC key
    const idxNum = readUint32BE(
      new Uint8Array([
        item.type.charCodeAt(0) & 0xff,
        item.type.charCodeAt(1) & 0xff,
        item.type.charCodeAt(2) & 0xff,
        item.type.charCodeAt(3) & 0xff,
      ]),
      0,
    );
    const mdtaKey = idxNum >= 1 && idxNum <= keysMap.length ? keysMap[idxNum - 1] : undefined;
    const mapped = ITUNES_TAG_LABELS[item.type];
    const keyLabel = mdtaKey ?? mapped?.label ?? `Atom · ${item.type}`;
    const category = mdtaKey
      ? /location|gps/i.test(mdtaKey)
        ? "GPS location"
        : /date|time/i.test(mdtaKey)
          ? "Dates & times"
          : /make|model|lens/i.test(mdtaKey)
            ? "Camera & Codec"
            : "Device & editing"
      : (mapped?.category ?? "Embedded Text");
    tags.push({ key: keyLabel, value: rawValue, category });
  }
}

function parseIsoBmffVideo(bytes: Uint8Array, extractXmpFn: (b: Uint8Array) => XmpForensics) {
  const topBoxes = readIsoBoxes(bytes, 0, bytes.length);
  const structure: Array<{ name: string; size: number }> = [];
  const tags: ImageTagEntry[] = [];
  let majorBrand = "";
  let durationSeconds = 0;
  let width = 0;
  let height = 0;
  let rotation = 0;
  let creationIso: string | null = null;
  let modifyIso: string | null = null;
  let videoCodec = "";
  let audioCodec = "";
  let frameRateEstimate = "";
  let gopEstimate = "";
  let colorInfo = "";
  let fastStartStatus = "";
  let editListSummary = "";
  let trackCount = 0;
  let hasEmbeddedXmp = false;
  let xmpResult: XmpForensics = { fields: [], historyTimeline: [] };
  const keysMap: string[] = [];

  const moovIdx = topBoxes.findIndex((b) => b.type === "moov");
  const mdatIdx = topBoxes.findIndex((b) => b.type === "mdat");
  if (moovIdx >= 0 && mdatIdx >= 0) {
    fastStartStatus =
      moovIdx < mdatIdx
        ? "Fast-Start enabled (moov before mdat — web/CDN optimized)"
        : "Sequential capture (mdat before moov — raw camera/recorder layout)";
    tags.push({ key: "Container Stream Order", value: fastStartStatus, category: "Container" });
  }

  for (const box of topBoxes) {
    const labelMap: Record<string, string> = {
      ftyp: "ftyp · File Type Header",
      moov: "moov · Movie & Track Metadata",
      mdat: "mdat · Compressed Media Stream",
      free: "free · Padding / Scrubbed Container Space",
      skip: "skip · Padding",
      meta: "meta · Top-Level Metadata",
      udta: "udta · User Data Metadata",
      uuid: "uuid · Extended / XMP Metadata",
    };
    structure.push({ name: labelMap[box.type] ?? box.type, size: box.size });

    if (box.type === "ftyp" && box.size >= 16) {
      majorBrand = readFourCC(bytes, box.start + box.headerSize);
      const brands: string[] = [];
      for (let off = box.start + box.headerSize + 8; off + 4 <= box.end; off += 4) {
        const b = readFourCC(bytes, off).trim();
        if (b) brands.push(b);
      }
      tags.push({ key: "Major Brand", value: majorBrand, category: "Container" });
      if (brands.length > 0) {
        tags.push({
          key: "Compatible Brands",
          value: Array.from(new Set(brands)).join(", "),
          category: "Container",
        });
      }
    } else if (box.type === "meta") {
      parseMetaIlst(bytes, box, tags, keysMap);
    } else if (box.type === "udta") {
      for (const child of readIsoBoxes(bytes, box.start + box.headerSize, box.end)) {
        if (child.type === "meta") parseMetaIlst(bytes, child, tags, keysMap);
      }
    } else if (box.type === "uuid") {
      const xmp = extractXmpFn(bytes.subarray(box.start, box.end));
      if (xmp.fields.length > 0 || xmp.historyTimeline.length > 0) {
        hasEmbeddedXmp = true;
        xmpResult = xmp;
      }
    } else if (box.type === "moov") {
      for (const moovChild of readIsoBoxes(bytes, box.start + box.headerSize, box.end)) {
        if (moovChild.type === "mvhd" && moovChild.size >= moovChild.headerSize + 24) {
          const p = moovChild.start + moovChild.headerSize;
          const version = bytes[p] ?? 0;
          if (version === 1 && moovChild.size >= moovChild.headerSize + 36) {
            creationIso = formatMacTimestamp(readUint64BE(bytes, p + 4));
            modifyIso = formatMacTimestamp(readUint64BE(bytes, p + 12));
            const ts = readUint32BE(bytes, p + 20);
            const dur = readUint64BE(bytes, p + 24);
            if (ts > 0 && dur > 0) durationSeconds = dur / ts;
          } else {
            creationIso = formatMacTimestamp(readUint32BE(bytes, p + 4));
            modifyIso = formatMacTimestamp(readUint32BE(bytes, p + 8));
            const ts = readUint32BE(bytes, p + 12);
            const dur = readUint32BE(bytes, p + 16);
            if (ts > 0 && dur > 0) durationSeconds = dur / ts;
          }
          if (creationIso) {
            tags.push({ key: "Movie CreationDate", value: creationIso, category: "Dates & times" });
          }
          if (modifyIso) {
            tags.push({ key: "Movie ModifyDate", value: modifyIso, category: "Dates & times" });
          }
        } else if (moovChild.type === "meta") {
          parseMetaIlst(bytes, moovChild, tags, keysMap);
        } else if (moovChild.type === "udta") {
          for (const udtaChild of readIsoBoxes(
            bytes,
            moovChild.start + moovChild.headerSize,
            moovChild.end,
          )) {
            if (udtaChild.type === "meta") {
              parseMetaIlst(bytes, udtaChild, tags, keysMap);
            } else if (udtaChild.type === "XMP_") {
              const xmp = extractXmpFn(bytes.subarray(udtaChild.start, udtaChild.end));
              if (xmp.fields.length > 0 || xmp.historyTimeline.length > 0) {
                hasEmbeddedXmp = true;
                xmpResult = xmp;
              }
            } else if (
              udtaChild.type.startsWith("\u00a9") &&
              udtaChild.size > udtaChild.headerSize + 4
            ) {
              const strLen = readUint16BE(bytes, udtaChild.start + udtaChild.headerSize);
              const val = new TextDecoder("utf-8", { fatal: false })
                .decode(
                  bytes.subarray(
                    udtaChild.start + udtaChild.headerSize + 4,
                    Math.min(udtaChild.end, udtaChild.start + udtaChild.headerSize + 4 + strLen),
                  ),
                )
                .replace(/\0/g, "")
                .trim();
              if (val) {
                const info = ITUNES_TAG_LABELS[udtaChild.type];
                tags.push({
                  key: info?.label ?? `UDTA ${udtaChild.type}`,
                  value: val,
                  category: info?.category ?? "Embedded Text",
                });
              }
            }
          }
        } else if (moovChild.type === "trak") {
          trackCount += 1;
          let handlerType = "";
          let trackTimescale = 0;
          let trackDuration = 0;
          let trackSamplesCount = 0;
          let trackKeyframesCount = 0;

          for (const trakChild of readIsoBoxes(
            bytes,
            moovChild.start + moovChild.headerSize,
            moovChild.end,
          )) {
            if (trakChild.type === "tkhd" && trakChild.size >= trakChild.headerSize + 84) {
              const p = trakChild.start + trakChild.headerSize;
              const version = bytes[p] ?? 0;
              const tkCreated =
                version === 1
                  ? formatMacTimestamp(readUint64BE(bytes, p + 4))
                  : formatMacTimestamp(readUint32BE(bytes, p + 4));
              if (tkCreated && !creationIso) {
                tags.push({
                  key: `Track ${trackCount} CreationDate`,
                  value: tkCreated,
                  category: "Dates & times",
                });
              }
              const matrixOffset = version === 1 ? p + 52 : p + 40;
              const dimsOffset = version === 1 ? p + 88 : p + 76;
              if (dimsOffset + 8 <= trakChild.end) {
                const tkW = Math.round(readUint32BE(bytes, dimsOffset) / 65536);
                const tkH = Math.round(readUint32BE(bytes, dimsOffset + 4) / 65536);
                if (tkW > 0 && tkH > 0) {
                  width = tkW;
                  height = tkH;
                  rotation = computeMatrixRotation(bytes, matrixOffset);
                }
              }
            } else if (trakChild.type === "edts") {
              const elst = readIsoBoxes(
                bytes,
                trakChild.start + trakChild.headerSize,
                trakChild.end,
              ).find((b) => b.type === "elst");
              if (elst && elst.size >= elst.headerSize + 8) {
                const ep = elst.start + elst.headerSize;
                const entryCount = readUint32BE(bytes, ep + 4);
                if (entryCount > 0 && !editListSummary) {
                  editListSummary = `${entryCount} edit segment(s) in timeline (elst)`;
                  tags.push({
                    key: "Timeline Edit List (elst)",
                    value: editListSummary,
                    category: "Device & editing",
                  });
                }
              }
            } else if (trakChild.type === "mdia") {
              for (const mdiaChild of readIsoBoxes(
                bytes,
                trakChild.start + trakChild.headerSize,
                trakChild.end,
              )) {
                if (mdiaChild.type === "mdhd" && mdiaChild.size >= mdiaChild.headerSize + 24) {
                  const p = mdiaChild.start + mdiaChild.headerSize;
                  const version = bytes[p] ?? 0;
                  if (version === 1 && mdiaChild.size >= mdiaChild.headerSize + 34) {
                    trackTimescale = readUint32BE(bytes, p + 20);
                    trackDuration = readUint64BE(bytes, p + 24);
                    const langPacked = readUint16BE(bytes, p + 32);
                    const lang = decodeIso639Packed(langPacked);
                    if (lang !== "und") {
                      tags.push({
                        key: `Track ${trackCount} Language`,
                        value: lang,
                        category: "Container",
                      });
                    }
                  } else {
                    trackTimescale = readUint32BE(bytes, p + 12);
                    trackDuration = readUint32BE(bytes, p + 16);
                    const langPacked = readUint16BE(bytes, p + 20);
                    const lang = decodeIso639Packed(langPacked);
                    if (lang !== "und") {
                      tags.push({
                        key: `Track ${trackCount} Language`,
                        value: lang,
                        category: "Container",
                      });
                    }
                  }
                } else if (
                  mdiaChild.type === "hdlr" &&
                  mdiaChild.size >= mdiaChild.headerSize + 12
                ) {
                  handlerType = readFourCC(bytes, mdiaChild.start + mdiaChild.headerSize + 8);
                } else if (mdiaChild.type === "minf") {
                  for (const minfChild of readIsoBoxes(
                    bytes,
                    mdiaChild.start + mdiaChild.headerSize,
                    mdiaChild.end,
                  )) {
                    if (minfChild.type === "stbl") {
                      for (const stblChild of readIsoBoxes(
                        bytes,
                        minfChild.start + minfChild.headerSize,
                        minfChild.end,
                      )) {
                        if (
                          stblChild.type === "stsd" &&
                          stblChild.size >= stblChild.headerSize + 16
                        ) {
                          const codecFourCC = readFourCC(
                            bytes,
                            stblChild.start + stblChild.headerSize + 12,
                          );
                          const friendly = CODEC_FRIENDLY_NAMES[codecFourCC] ?? codecFourCC;
                          if (handlerType === "vide") {
                            videoCodec = friendly;
                            tags.push({
                              key: "Video Codec",
                              value: friendly,
                              category: "Camera & Codec",
                            });
                            if (stblChild.end - (stblChild.start + stblChild.headerSize) > 94) {
                              const sampleChildren = readIsoBoxes(
                                bytes,
                                stblChild.start + stblChild.headerSize + 94,
                                stblChild.end,
                              );
                              const avccIdx = sampleChildren.find((b) => b.type === "avcC");
                              if (avccIdx && avccIdx.size >= avccIdx.headerSize + 4) {
                                const ap = avccIdx.start + avccIdx.headerSize;
                                const profileIdc = bytes[ap + 1] ?? 0;
                                const levelIdc = bytes[ap + 3] ?? 0;
                                const profName =
                                  profileIdc === 66
                                    ? "Baseline"
                                    : profileIdc === 77
                                      ? "Main"
                                      : profileIdc === 100
                                        ? "High"
                                        : profileIdc === 110
                                          ? "High 10"
                                          : `Profile ${profileIdc}`;
                                if (profileIdc > 0 && levelIdc > 0) {
                                  tags.push({
                                    key: "H.264 Profile & Level",
                                    value: `${profName} @ L${(levelIdc / 10).toFixed(1)}`,
                                    category: "Camera & Codec",
                                  });
                                }
                              }
                              const hvccBox = sampleChildren.find((b) => b.type === "hvcC");
                              if (hvccBox && hvccBox.size >= hvccBox.headerSize + 18) {
                                const hp = hvccBox.start + hvccBox.headerSize;
                                const profileIdc = (bytes[hp + 1] ?? 0) & 0x1f;
                                const levelIdc = bytes[hp + 12] ?? 0;
                                const lumaBitDepth = 8 + ((bytes[hp + 17] ?? 0) & 0x07);
                                tags.push({
                                  key: "HEVC / H.265 Stream",
                                  value: `Profile ${profileIdc} · L${(levelIdc / 30).toFixed(1)} · ${lumaBitDepth}-bit`,
                                  category: "Camera & Codec",
                                });
                              }
                              const av1cBox = sampleChildren.find((b) => b.type === "av1C");
                              if (av1cBox && av1cBox.size >= av1cBox.headerSize + 3) {
                                const ap = av1cBox.start + av1cBox.headerSize;
                                const seqProfile = ((bytes[ap + 1] ?? 0) >> 5) & 0x07;
                                const highBd = ((bytes[ap + 2] ?? 0) >> 6) & 0x01;
                                tags.push({
                                  key: "AV1 Stream Config",
                                  value: `Profile ${seqProfile} · ${highBd ? "10-bit" : "8-bit"}`,
                                  category: "Camera & Codec",
                                });
                              }
                              const colrBox = sampleChildren.find((b) => b.type === "colr");
                              if (colrBox && colrBox.size >= colrBox.headerSize + 11) {
                                const cp = colrBox.start + colrBox.headerSize;
                                const colrType = readFourCC(bytes, cp);
                                if (colrType === "nclx") {
                                  const prim = readUint16BE(bytes, cp + 4);
                                  const trc = readUint16BE(bytes, cp + 6);
                                  const primName =
                                    prim === 1
                                      ? "BT.709 / sRGB"
                                      : prim === 9
                                        ? "BT.2020 (UHD HDR)"
                                        : prim === 12
                                          ? "Display P3"
                                          : `Primaries #${prim}`;
                                  const trcName =
                                    trc === 16
                                      ? "SMPTE 2084 PQ (HDR10)"
                                      : trc === 18
                                        ? "ARIB STD-B67 HLG (HDR)"
                                        : trc === 1
                                          ? "BT.709 SDR"
                                          : `Transfer #${trc}`;
                                  colorInfo = `${primName} · ${trcName}`;
                                  tags.push({
                                    key: "Video Color Primaries",
                                    value: colorInfo,
                                    category: "Color profile",
                                  });
                                }
                              }
                            }
                          } else if (handlerType === "soun") {
                            audioCodec = friendly;
                            let audioDesc = friendly;
                            const seStart = stblChild.start + stblChild.headerSize + 8;
                            if (seStart + 36 <= stblChild.end) {
                              const channels = readUint16BE(bytes, seStart + 24);
                              const sampleRate = readUint32BE(bytes, seStart + 32) >>> 16;
                              if (channels > 0 && sampleRate > 0) {
                                const chLabel =
                                  channels === 1
                                    ? "Mono"
                                    : channels === 2
                                      ? "Stereo (2ch)"
                                      : `${channels}ch`;
                                audioDesc = `${friendly} · ${sampleRate} Hz · ${chLabel}`;
                              }
                            }
                            tags.push({
                              key: "Audio Codec",
                              value: audioDesc,
                              category: "Camera & Codec",
                            });
                          }
                        } else if (
                          stblChild.type === "stts" &&
                          handlerType === "vide" &&
                          stblChild.size >= stblChild.headerSize + 16 &&
                          trackTimescale > 0 &&
                          trackDuration > 0
                        ) {
                          const entryCount = readUint32BE(
                            bytes,
                            stblChild.start + stblChild.headerSize + 4,
                          );
                          let totalSamples = 0;
                          let pos = stblChild.start + stblChild.headerSize + 8;
                          for (
                            let i = 0;
                            i < Math.min(entryCount, 1024) && pos + 8 <= stblChild.end;
                            i += 1
                          ) {
                            totalSamples += readUint32BE(bytes, pos);
                            pos += 8;
                          }
                          trackSamplesCount = totalSamples;
                          const durSec = trackDuration / trackTimescale;
                          if (totalSamples > 0 && durSec > 0) {
                            frameRateEstimate = `${(totalSamples / durSec).toFixed(2)} fps (${totalSamples} frames)`;
                          }
                        } else if (
                          stblChild.type === "stss" &&
                          handlerType === "vide" &&
                          stblChild.size >= stblChild.headerSize + 8
                        ) {
                          trackKeyframesCount = readUint32BE(
                            bytes,
                            stblChild.start + stblChild.headerSize + 4,
                          );
                        }
                      }
                    }
                  }
                }
              }
            }
          }

          if (handlerType === "vide" && trackKeyframesCount > 0 && trackSamplesCount > 0) {
            const avgGop = Math.max(1, Math.round(trackSamplesCount / trackKeyframesCount));
            gopEstimate = `${trackKeyframesCount} keyframes (~${avgGop} frames/GOP)`;
            tags.push({
              key: "Keyframe / GOP Cadence",
              value: gopEstimate,
              category: "Camera & Codec",
            });
          }
        }
      }
    }
  }

  if (!hasEmbeddedXmp) {
    const xmp = extractXmpFn(bytes);
    if (xmp.fields.length > 0 || xmp.historyTimeline.length > 0) {
      xmpResult = xmp;
    }
  }

  for (const field of xmpResult.fields) {
    if (!tags.some((t) => t.key.toLowerCase() === field.key.toLowerCase())) {
      tags.push({
        key: field.key,
        value: field.value,
        category: /date|time/i.test(field.key) ? "Dates & times" : "Device & editing",
      });
    }
  }

  if (rotation > 0) {
    tags.push({ key: "Display Rotation", value: `${rotation}°`, category: "Camera & Codec" });
  }
  if (frameRateEstimate) {
    tags.push({ key: "Video Frame Rate", value: frameRateEstimate, category: "Camera & Codec" });
  }

  return {
    structure,
    tags,
    historyTimeline: xmpResult.historyTimeline,
    majorBrand,
    durationSeconds,
    width,
    height,
    rotation,
    creationIso,
    modifyIso,
    videoCodec,
    audioCodec,
    frameRateEstimate,
    gopEstimate,
    colorInfo,
    fastStartStatus,
    editListSummary,
    trackCount,
  };
}

async function seekVideoTo(video: HTMLVideoElement, seconds: number): Promise<void> {
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  await new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, 900);
    const done = () => {
      window.clearTimeout(timer);
      video.removeEventListener("seeked", done);
      resolve();
    };
    video.addEventListener("seeked", done);
    try {
      video.currentTime = seconds;
    } catch {
      done();
    }
  });
}

function captureVideoFrameDHash(video: HTMLVideoElement): string {
  const hc = document.createElement("canvas");
  hc.width = 9;
  hc.height = 8;
  const hCtx = hc.getContext("2d", { willReadFrequently: true });
  let dHash = "Unavailable";
  if (hCtx) {
    hCtx.drawImage(video, 0, 0, 9, 8);
    const data = hCtx.getImageData(0, 0, 9, 8).data;
    let bits = "";
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const l = (y * 9 + x) * 4;
        const r = l + 4;
        const lg = 0.299 * (data[l] ?? 0) + 0.587 * (data[l + 1] ?? 0) + 0.114 * (data[l + 2] ?? 0);
        const rg = 0.299 * (data[r] ?? 0) + 0.587 * (data[r + 1] ?? 0) + 0.114 * (data[r + 2] ?? 0);
        bits += lg > rg ? "1" : "0";
      }
    }
    dHash =
      bits
        .match(/.{1,4}/g)
        ?.map((g) => parseInt(g, 2).toString(16))
        .join("") ?? "Unavailable";
  }
  hc.width = 0;
  return dHash;
}

async function probeVideoVisuals(
  file: Blob,
  rawBytesSize: number,
): Promise<{
  width: number;
  height: number;
  duration: number;
  averageRgb: string;
  palette: ImagePaletteColor[];
  histogram: string[];
  dHash: string;
  thumbnail: string | null;
  filmstripFrames: string[];
  temporalDriftNote?: string;
  signalForensics?: SignalForensicsResult;
}> {
  if (
    typeof document === "undefined" ||
    typeof HTMLVideoElement === "undefined" ||
    typeof navigator === "undefined"
  ) {
    return {
      width: 0,
      height: 0,
      duration: 0,
      averageRgb: "Unavailable",
      palette: [],
      histogram: [],
      dHash: "Unavailable",
      thumbnail: null,
      filmstripFrames: [],
    };
  }

  const probe = document.createElement("canvas");
  if (!probe.getContext("2d")) {
    return {
      width: 0,
      height: 0,
      duration: 0,
      averageRgb: "Unavailable",
      palette: [],
      histogram: [],
      dHash: "Unavailable",
      thumbnail: null,
      filmstripFrames: [],
    };
  }

  const videoUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = videoUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("Video timeout")), 4000);
      video.onloadeddata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.onloadedmetadata = () => {
        if (video.readyState >= 2) {
          window.clearTimeout(timer);
          resolve();
        }
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error("Video load failed"));
      };
    });

    const vw = video.videoWidth || 0;
    const vh = video.videoHeight || 0;
    const dur = Number.isFinite(video.duration) ? video.duration : 0;

    if (vw > 0 && vh > 0) {
      const c = document.createElement("canvas");
      c.width = 64;
      c.height = 64;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      let colorSummary = {
        averageRgb: "Unavailable",
        palette: [] as ImagePaletteColor[],
        histogram: [] as string[],
      };
      if (ctx) {
        ctx.drawImage(video, 0, 0, 64, 64);
        colorSummary = summarizeRgbaPixels(ctx.getImageData(0, 0, 64, 64).data);
      }

      const dHash = captureVideoFrameDHash(video);

      // Capture opening-frame signal forensics (ELA, noise residual, 8x8 block grid, LSB entropy)
      let signalForensics: SignalForensicsResult | undefined;
      try {
        const sig = await analyzeCanvasSignalForensics(video, vw, vh, rawBytesSize);
        if (sig) signalForensics = sig;
      } catch {
        // Optional pixel forensics gracefully skipped if video surface is protected.
      }

      // Capture poster thumbnail + 3-frame timeline filmstrip (start, middle, end) + temporal dHash drift
      let thumbnail: string | null = null;
      const filmstripFrames: string[] = [];
      const frameHashes: string[] = [];
      let temporalDriftNote: string | undefined;
      const tc = document.createElement("canvas");
      const scale = Math.min(1, 320 / Math.max(vw, vh));
      tc.width = Math.max(1, Math.round(vw * scale));
      tc.height = Math.max(1, Math.round(vh * scale));
      const tCtx = tc.getContext("2d");
      if (tCtx && typeof tc.toBlob === "function") {
        tCtx.drawImage(video, 0, 0, tc.width, tc.height);
        const blob = await new Promise<Blob | null>((res) => tc.toBlob(res, "image/jpeg", 0.84));
        if (blob) thumbnail = URL.createObjectURL(blob);

        if (dur >= 0.4 && typeof tc.toDataURL === "function") {
          for (const ratio of [0.05, 0.5, 0.9]) {
            await seekVideoTo(video, Math.max(0.05, dur * ratio));
            tCtx.drawImage(video, 0, 0, tc.width, tc.height);
            frameHashes.push(captureVideoFrameDHash(video));
            try {
              const frameUrl = tc.toDataURL("image/jpeg", 0.72);
              if (frameUrl.startsWith("data:image/jpeg")) {
                filmstripFrames.push(frameUrl);
              }
            } catch {
              // Skip unreadable frame.
            }
          }
          if (frameHashes.length >= 2) {
            const d1 = computeDHashDistance(frameHashes[0] ?? "", frameHashes[1] ?? "");
            const d2 =
              frameHashes.length >= 3
                ? computeDHashDistance(frameHashes[1] ?? "", frameHashes[2] ?? "")
                : null;
            const diffs = [d1, d2].filter((n): n is number => n !== null);
            if (diffs.length > 0) {
              const maxD = Math.max(...diffs);
              temporalDriftNote =
                maxD >= 18
                  ? `Scene cut / high frame delta (max ${maxD}/64 dHash bits across timeline)`
                  : `Continuous shot / low temporal drift (max ${maxD}/64 dHash bits)`;
            }
          }
        }
      }
      c.width = 0;
      tc.width = 0;

      return {
        width: vw,
        height: vh,
        duration: dur,
        ...colorSummary,
        dHash,
        thumbnail,
        filmstripFrames,
        ...(temporalDriftNote ? { temporalDriftNote } : {}),
        ...(signalForensics ? { signalForensics } : {}),
      };
    }

    return {
      width: vw,
      height: vh,
      duration: dur,
      averageRgb: "Unavailable",
      palette: [],
      histogram: [],
      dHash: "Unavailable",
      thumbnail: null,
      filmstripFrames: [],
    };
  } catch {
    return {
      width: 0,
      height: 0,
      duration: 0,
      averageRgb: "Unavailable",
      palette: [],
      histogram: [],
      dHash: "Unavailable",
      thumbnail: null,
      filmstripFrames: [],
    };
  } finally {
    URL.revokeObjectURL(videoUrl);
    video.removeAttribute("src");
  }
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

const AVI_INFO_LABELS: Record<string, { label: string; category: string }> = {
  ISFT: { label: "AVI Software / Encoder (ISFT)", category: "Device & editing" },
  ICRD: { label: "AVI Creation Date (ICRD)", category: "Dates & times" },
  IART: { label: "AVI Artist (IART)", category: "Device & editing" },
  ICOP: { label: "AVI Copyright (ICOP)", category: "Device & editing" },
  INAM: { label: "AVI Title (INAM)", category: "General Metadata" },
  ICMT: { label: "AVI Comment (ICMT)", category: "Embedded Text" },
};

function parseAviVideo(bytes: Uint8Array) {
  const tags: ImageTagEntry[] = [];
  const structure: Array<{ name: string; size: number }> = [];
  let width = 0;
  let height = 0;
  let durationSeconds = 0;
  let videoCodec = "";
  let frameRateEstimate = "";

  if (bytes.length < 12) {
    return { tags, structure, width, height, durationSeconds, videoCodec, frameRateEstimate };
  }

  let offset = 12;
  const limit = Math.min(bytes.length, 512_000);
  while (offset + 8 <= limit) {
    const id = readFourCC(bytes, offset);
    const sz = readUint32LE(bytes, offset + 4);
    if (offset + 8 + sz > bytes.length) break;
    if (id === "LIST" && sz >= 4) {
      const listType = readFourCC(bytes, offset + 8);
      structure.push({ name: `LIST · ${listType}`, size: sz });
      let pos = offset + 12;
      const listEnd = offset + 8 + sz;
      while (pos + 8 <= listEnd) {
        const subId = readFourCC(bytes, pos);
        const subSz = readUint32LE(bytes, pos + 4);
        if (pos + 8 + subSz > listEnd) break;
        if (subId === "avih" && subSz >= 36) {
          const microSecPerFrame = readUint32LE(bytes, pos + 8);
          const totalFrames = readUint32LE(bytes, pos + 24);
          width = readUint32LE(bytes, pos + 40);
          height = readUint32LE(bytes, pos + 44);
          if (microSecPerFrame > 0) {
            const fps = 1_000_000 / microSecPerFrame;
            if (totalFrames > 0) durationSeconds = totalFrames / fps;
            frameRateEstimate = `${fps.toFixed(2)} fps${totalFrames > 0 ? ` (${totalFrames} frames)` : ""}`;
            tags.push({
              key: "Video Frame Rate",
              value: frameRateEstimate,
              category: "Camera & Codec",
            });
          }
        } else if (subId === "strh" && subSz >= 8) {
          const stype = readFourCC(bytes, pos + 8);
          const handler = readFourCC(bytes, pos + 12).trim();
          if (stype === "vids" && handler) {
            videoCodec = handler;
            tags.push({ key: "Video Codec", value: handler, category: "Camera & Codec" });
          }
        } else if (listType === "INFO" && AVI_INFO_LABELS[subId] && subSz > 0) {
          const spec = AVI_INFO_LABELS[subId];
          const val = new TextDecoder("utf-8", { fatal: false })
            .decode(bytes.subarray(pos + 8, pos + 8 + subSz))
            .replace(/\0/g, "")
            .trim();
          if (val) tags.push({ key: spec.label, value: val, category: spec.category });
        }
        pos += 8 + subSz + (subSz % 2);
      }
    } else {
      structure.push({ name: id, size: sz });
    }
    offset += 8 + sz + (sz % 2);
  }
  return { tags, structure, width, height, durationSeconds, videoCodec, frameRateEstimate };
}

function parseEbmlTags(bytes: Uint8Array): ImageTagEntry[] {
  const tags: ImageTagEntry[] = [];
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 64_000)));
  if (/\bwebm\b/i.test(head))
    tags.push({ key: "EBML DocType", value: "webm", category: "Container" });
  else if (/\bmatroska\b/i.test(head))
    tags.push({ key: "EBML DocType", value: "matroska", category: "Container" });

  // Scan EBML Info/Track element IDs: MuxingApp (4D 80), WritingApp (57 41), CodecID (86)
  for (let i = 0; i + 4 < Math.min(bytes.length, 64_000); i += 1) {
    if (bytes[i] === 0x4d && bytes[i + 1] === 0x80) {
      const vLen = (bytes[i + 2] ?? 0) & 0x7f;
      if (vLen > 1 && vLen < 80 && i + 3 + vLen <= bytes.length) {
        const val = new TextDecoder("utf-8", { fatal: false })
          .decode(bytes.subarray(i + 3, i + 3 + vLen))
          .replace(/[^\x20-\x7E]/g, "")
          .trim();
        if (val) tags.push({ key: "Muxing App", value: val, category: "Device & editing" });
      }
    } else if (bytes[i] === 0x57 && bytes[i + 1] === 0x41) {
      const vLen = (bytes[i + 2] ?? 0) & 0x7f;
      if (vLen > 1 && vLen < 80 && i + 3 + vLen <= bytes.length) {
        const val = new TextDecoder("utf-8", { fatal: false })
          .decode(bytes.subarray(i + 3, i + 3 + vLen))
          .replace(/[^\x20-\x7E]/g, "")
          .trim();
        if (val) tags.push({ key: "Writing App", value: val, category: "Device & editing" });
      }
    } else if (bytes[i] === 0x86 && i > 0) {
      const vLen = (bytes[i + 1] ?? 0) & 0x7f;
      if (vLen >= 3 && vLen < 24 && i + 2 + vLen <= bytes.length) {
        const val = new TextDecoder("latin1").decode(bytes.subarray(i + 2, i + 2 + vLen));
        if (/^[VA]_[A-Z0-9_/]+$/.test(val)) {
          tags.push({
            key: val.startsWith("V_") ? "Video Codec" : "Audio Codec",
            value: val,
            category: "Camera & Codec",
          });
        }
      }
    }
  }
  return tags;
}

export async function analyzeVideoFile(
  file: Blob,
  filename: string,
  bytes: Uint8Array,
  format: string,
  extractXmpFn: (b: Uint8Array) => XmpForensics,
  modifiedAt?: number,
  source?: AnalyzeImageSource,
): Promise<ImageAuditReport> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  const hash = [...new Uint8Array(digest)].map((v) => v.toString(16).padStart(2, "0")).join("");

  const isIso = format === "MP4" || format === "MOV" || format === "M4V";
  const parsedIso = isIso ? parseIsoBmffVideo(bytes, extractXmpFn) : null;
  const parsedAvi = format === "AVI" ? parseAviVideo(bytes) : null;
  const ebmlTags = format === "WebM" || format === "MKV" ? parseEbmlTags(bytes) : [];
  const visuals = await probeVideoVisuals(file, bytes.byteLength);

  // Parse C2PA / JUMBF Content Credentials inside MP4 / MOV / M4V (Sora / Veo / Premiere)
  const c2paBytes = extractC2paJumbfBytes(bytes, format);
  let c2pa: C2paForensicsResult | null = null;
  if (c2paBytes) {
    c2pa = parseC2paManifest(c2paBytes);
  }

  const finalWidth =
    visuals.width > 0 ? visuals.width : (parsedIso?.width ?? parsedAvi?.width ?? 0);
  const finalHeight =
    visuals.height > 0 ? visuals.height : (parsedIso?.height ?? parsedAvi?.height ?? 0);
  const durationSec =
    visuals.duration > 0
      ? visuals.duration
      : (parsedIso?.durationSeconds ?? parsedAvi?.durationSeconds ?? 0);
  const hasDims = finalWidth > 0 && finalHeight > 0;
  const bitrateBps = durationSec > 0 ? (bytes.byteLength * 8) / durationSec : 0;
  const bitrateLabel =
    bitrateBps >= 1_000_000
      ? `${(bitrateBps / 1_000_000).toFixed(2)} Mbps`
      : bitrateBps > 0
        ? `${Math.round(bitrateBps / 1000)} kbps`
        : "Unavailable";

  const tags: ImageTagEntry[] = [
    ...(parsedIso?.tags ?? []),
    ...(parsedAvi?.tags ?? []),
    ...ebmlTags,
    ...(c2pa?.detected ? c2pa.tags : []),
  ];
  if (durationSec > 0 && !tags.some((t) => t.key === "Duration")) {
    tags.push({ key: "Duration", value: formatDuration(durationSec), category: "Camera & Codec" });
  }
  if (bitrateBps > 0) {
    tags.push({ key: "Estimated Bitrate", value: bitrateLabel, category: "Camera & Codec" });
  }
  if (parsedIso && parsedIso.trackCount > 0) {
    tags.push({
      key: "Track Count",
      value: `${parsedIso.trackCount} tracks`,
      category: "Container",
    });
  }
  if (source?.sourceUrl) {
    const originHost = classifyMediaOriginUrl(source.sourceUrl);
    if (originHost) {
      tags.push({ key: "Platform / CDN Origin", value: originHost, category: "Device & editing" });
    }
  }
  if (source?.httpProvenance?.lastModified) {
    tags.push({
      key: "HTTP Origin Last-Modified",
      value: source.httpProvenance.lastModified,
      category: "Dates & times",
    });
  }
  if (source?.httpProvenance?.server) {
    tags.push({
      key: "HTTP Origin Server",
      value: source.httpProvenance.server,
      category: "Device & editing",
    });
  }

  const allTags = tags.sort((a, b) =>
    a.key.localeCompare(b.key, undefined, { sensitivity: "base" }),
  );
  const byCategory = (pat: RegExp) =>
    allTags
      .filter((t) => pat.test(t.key) || pat.test(t.category))
      .map((t) => ({ label: t.key, value: t.value }));

  const sourceLabel =
    source?.sourceLabel ?? (source?.sourceUrl ? "Fetched via URL" : "Local file on device");
  const modifiedDate = modifiedAt
    ? new Date(modifiedAt).toLocaleString()
    : source?.sourceUrl
      ? "Fetched from public URL"
      : "Remote file · date not supplied";

  const historyTimeline: ImageHistoryEvent[] = [
    ...(parsedIso?.historyTimeline ?? []),
    ...(c2pa?.detected
      ? c2pa.historyEvents.map((e, idx) => ({
          ...e,
          step: (parsedIso?.historyTimeline.length ?? 0) + idx + 1,
        }))
      : []),
  ];

  const provenanceValues = byCategory(
    /c2pa|jumbf|signature|certificate|credential|manifest|provenance/i,
  );
  const colorValues = byCategory(/color|primaries|transfer|hdr|nclx|bt\.709|bt\.2020/i);
  const aiValues = byCategory(/c2pa|jumbf|ai|digital.?source|claim generator|sora|veo|firefly/i);
  const historyValues = [
    ...historyTimeline.map((evt) => ({
      label: `Step ${evt.step} · ${evt.action}`,
      value: [evt.when, evt.software, evt.details].filter(Boolean).join(" · ") || evt.action,
    })),
    ...byCategory(/elst|edit list|software|creator|writing app|muxing app/i),
  ];

  const videoForensicsValues: Array<{ label: string; value: string }> = [
    {
      label: "Video codec",
      value: parsedIso?.videoCodec || parsedAvi?.videoCodec || format,
    },
    ...(parsedIso?.fastStartStatus
      ? [{ label: "Stream fast-start layout", value: parsedIso.fastStartStatus }]
      : []),
    ...(parsedIso?.gopEstimate
      ? [{ label: "Keyframe / GOP cadence", value: parsedIso.gopEstimate }]
      : []),
    ...(parsedIso?.editListSummary
      ? [{ label: "Timeline edit list (elst)", value: parsedIso.editListSummary }]
      : []),
    ...(visuals.temporalDriftNote
      ? [{ label: "Timeline visual drift", value: visuals.temporalDriftNote }]
      : []),
    ...(visuals.signalForensics
      ? [
          {
            label: "Opening-frame Q90 ELA",
            value: `${visuals.signalForensics.elaMeanDelta} mean / ${visuals.signalForensics.elaMaxDelta} peak`,
          },
          {
            label: "8x8 block grid ratio",
            value: `${visuals.signalForensics.jpegBlockGridRatio}x`,
          },
          {
            label: "Opening-frame noise floor",
            value: `${visuals.signalForensics.noiseFloorSigma} sigma · Edge ${visuals.signalForensics.edgeSharpness}`,
          },
          {
            label: "LSB entropy",
            value: `${visuals.signalForensics.lsbEntropyBits} bits/bit`,
          },
        ]
      : []),
    {
      label: "Assessment",
      value: "Video atoms, bitrate, GOP cadence & frame signals extracted locally.",
    },
  ];

  const sections: ImageDataSection[] = [
    {
      title: "Basic metadata",
      note: "Video container, duration, codec & frame dimensions",
      values: [
        { label: "Filename", value: filename },
        { label: "Media type", value: "Video" },
        {
          label: "Source",
          value: source?.sourceUrl ? `${sourceLabel} (${source.sourceUrl})` : sourceLabel,
        },
        { label: "Format", value: format },
        { label: "Duration", value: formatDuration(durationSec) },
        {
          label: "File size",
          value: `${formatBytes(file.size)} (${file.size.toLocaleString()} bytes)`,
        },
        {
          label: "Dimensions",
          value: hasDims ? `${finalWidth} × ${finalHeight} px` : "Unavailable",
        },
        { label: "Estimated bitrate", value: bitrateLabel },
        { label: "MIME type", value: file.type || videoMimeTypeFromFormat(format) },
        { label: "Date modified", value: modifiedDate },
        { label: "Embedded tags found", value: `${allTags.length} tags (A–Z)` },
      ],
    },
    {
      title: "Camera & codec",
      note: "Video/audio codecs, frame rate, GOP cadence, rotation & camera hardware",
      values: byCategory(/codec|frame rate|gop|rotation|make|model|bitrate|hevc|av1|h\.264/i),
    },
    {
      title: "Dates & times",
      note: "Container creation & modification dates",
      values: byCategory(/date|time/i),
    },
    {
      title: "GPS location",
      note: "ISO 6709 coordinates or location atoms if recorded",
      values: byCategory(/gps|location|©xyz/i),
    },
    {
      title: "Device & editing",
      note: "Encoder, QuickTime software, XMP & editing provenance",
      values: byCategory(/device & editing|encoder|software|creator|artist|copyright|app/i),
    },
    {
      title: "Video fingerprints",
      note: "SHA-256 is exact; visual dHash is captured from opening frame",
      values: [
        { label: "SHA-256", value: hash },
        { label: "Visual difference hash (dHash)", value: visuals.dHash },
      ],
    },
    {
      title: "Signatures & provenance",
      note: "C2PA JUMBF / MP4 uuid content credentials presence check",
      values:
        provenanceValues.length > 0
          ? provenanceValues
          : [
              {
                label: "C2PA / signatures",
                value: "No C2PA / JUMBF provenance manifest found inside container",
              },
            ],
    },
    {
      title: "Editing history",
      note: "Timeline edit lists (elst), XMP history, and muxer/encoder trail",
      values:
        historyValues.length > 0
          ? historyValues
          : [{ label: "History", value: "No editing timeline or muxing history tags retained" }],
    },
    {
      title: "Color profile",
      note: "Bitstream nclx primaries, SDR/HDR transfer characteristics",
      values:
        colorValues.length > 0
          ? colorValues
          : [
              {
                label: "Color primaries",
                value: "No explicit nclx/colr atom declared (default BT.709/sRGB)",
              },
            ],
    },
    {
      title: "Video forensics",
      note: "Stream fast-start layout, GOP intervals & opening-frame signal analysis",
      values: videoForensicsValues,
    },
    {
      title: "AI & C2PA indicators",
      note: "Checks MP4/MOV uuid JUMBF Content Credentials and XMP creator declarations",
      values:
        aiValues.length > 0
          ? aiValues
          : [
              {
                label: "Embedded indicators",
                value:
                  "No C2PA or XMP AI generator assertions embedded · social platforms often strip container manifests on re-upload",
              },
            ],
    },
    {
      title: "File structure",
      note: "Top-level video container atoms / boxes",
      values: (
        parsedIso?.structure ??
        parsedAvi?.structure ?? [{ name: `${format} stream`, size: bytes.byteLength }]
      ).map((item, idx) => ({
        label: `Part ${idx + 1} · ${item.name}`,
        value: formatBytes(item.size),
      })),
    },
  ];

  // Fill factual messages for empty sections so video matches image clarity
  for (const s of sections) {
    if (s.values.length === 0) {
      s.values.push({
        label: s.title,
        value: `No ${s.title.toLowerCase()} atoms retained in this container (may have been stripped on export/re-upload)`,
      });
    }
  }

  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const aspect =
    hasDims && gcd(finalWidth, finalHeight) > 0
      ? `${Math.round(finalWidth / gcd(finalWidth, finalHeight))}:${Math.round(finalHeight / gcd(finalWidth, finalHeight))} (${(finalWidth / finalHeight).toFixed(2)}:1)`
      : "Unavailable";

  const hasProvenanceTags = allTags.some((t) =>
    /\b(Dates|GPS|Device|Signatures|AI|General|Embedded Text)\b/i.test(t.category),
  );
  const zeroHeaderDiagnosis = !hasProvenanceTags
    ? buildZeroHeaderDiagnosis({
        format,
        ...(visuals.signalForensics ? { signal: visuals.signalForensics } : {}),
      })
    : undefined;

  return {
    mediaKind: "video",
    filename,
    format,
    mimeType: file.type || videoMimeTypeFromFormat(format),
    fileSize: formatBytes(file.size),
    rawBytesSize: file.size,
    modifiedDate,
    analyzedAt: new Date().toLocaleString(),
    dimensions: hasDims ? `${finalWidth} × ${finalHeight} px` : "Unavailable",
    megapixels: hasDims
      ? `${((finalWidth * finalHeight) / 1_000_000).toFixed(2)} MP`
      : "Unavailable",
    aspectRatio: aspect,
    resolution: hasDims ? `${finalWidth} × ${finalHeight} px` : "Unavailable",
    dpi: parsedIso?.frameRateEstimate || parsedAvi?.frameRateEstimate || "Video stream",
    bitDepth: parsedIso?.videoCodec || parsedAvi?.videoCodec || format,
    encoding:
      [parsedIso?.videoCodec || parsedAvi?.videoCodec, parsedIso?.audioCodec]
        .filter(Boolean)
        .join(" + ") || format,
    sourceLabel,
    ...(source?.sourceUrl ? { sourceUrl: source.sourceUrl } : {}),
    cryptographicHash: hash,
    perceptualHash: visuals.dHash,
    totalTagsCount: allTags.length,
    historyTimeline,
    allTags,
    sections,
    colors: {
      averageRgb: visuals.averageRgb,
      palette: visuals.palette,
      histogram: visuals.histogram,
    },
    ...(visuals.signalForensics ? { signalForensics: visuals.signalForensics } : {}),
    ...(visuals.filmstripFrames.length > 0 ? { filmstripFrames: visuals.filmstripFrames } : {}),
    ...(zeroHeaderDiagnosis ? { zeroHeaderDiagnosis } : {}),
    thumbnail: visuals.thumbnail,
    thumbnailType: "image/jpeg",
    clearCopyNote:
      "Losslessly replaces QuickTime udta, meta, XMP/C2PA uuid, WebM app tags, and AVI INFO metadata with neutral padding while preserving exact media offsets and quality.",
  };
}

function scrubBoxToFree(output: Uint8Array, box: IsoBox): void {
  // Preserve box size & chunk offsets (`stco`/`co64`) by rewriting header type to `free` and zeroing payload.
  output[box.start + box.headerSize - 4] = 0x66; // f
  output[box.start + box.headerSize - 3] = 0x72; // r
  output[box.start + box.headerSize - 2] = 0x65; // e
  output[box.start + box.headerSize - 1] = 0x65; // e
  output.fill(0, box.start + box.headerSize, box.end);
}

function zeroFullBoxTimestamps(output: Uint8Array, box: IsoBox): void {
  // Inside mvhd / tkhd / mdhd FullBox: version (1B) + flags (3B), then creationTime + modificationTime
  const p = box.start + box.headerSize;
  if (p + 12 > box.end) return;
  const version = output[p] ?? 0;
  if (version === 1 && p + 20 <= box.end) {
    output.fill(0, p + 4, p + 20);
  } else {
    output.fill(0, p + 4, p + 12);
  }
}

/**
 * Strips metadata atoms (`udta`, `meta`, Adobe XMP / C2PA `uuid`), timestamps (`mvhd`, `tkhd`, `mdhd`),
 * WebM/MKV `MuxingApp`/`WritingApp`, and AVI `LIST INFO` chunks losslessly without breaking media offsets.
 */
export function stripVideoContainerMetadata(
  bytes: Uint8Array,
  mimeType = "",
): Uint8Array<ArrayBuffer> {
  const format = detectVideoFormat(bytes, mimeType);
  const output = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  output.set(bytes);

  if (format === "MP4" || format === "MOV" || format === "M4V") {
    for (const topBox of readIsoBoxes(output, 0, output.length)) {
      if (
        topBox.type === "udta" ||
        topBox.type === "meta" ||
        topBox.type === "uuid" ||
        topBox.type === "c2pa" ||
        topBox.type === "jumb"
      ) {
        scrubBoxToFree(output, topBox);
      } else if (topBox.type === "moov") {
        for (const moovChild of readIsoBoxes(
          output,
          topBox.start + topBox.headerSize,
          topBox.end,
        )) {
          if (
            moovChild.type === "udta" ||
            moovChild.type === "meta" ||
            moovChild.type === "uuid" ||
            moovChild.type === "c2pa" ||
            moovChild.type === "jumb"
          ) {
            scrubBoxToFree(output, moovChild);
          } else if (moovChild.type === "mvhd") {
            zeroFullBoxTimestamps(output, moovChild);
          } else if (moovChild.type === "trak") {
            for (const trakChild of readIsoBoxes(
              output,
              moovChild.start + moovChild.headerSize,
              moovChild.end,
            )) {
              if (trakChild.type === "udta" || trakChild.type === "meta") {
                scrubBoxToFree(output, trakChild);
              } else if (trakChild.type === "tkhd") {
                zeroFullBoxTimestamps(output, trakChild);
              } else if (trakChild.type === "mdia") {
                for (const mdiaChild of readIsoBoxes(
                  output,
                  trakChild.start + trakChild.headerSize,
                  trakChild.end,
                )) {
                  if (mdiaChild.type === "mdhd") {
                    zeroFullBoxTimestamps(output, mdiaChild);
                  }
                }
              }
            }
          }
        }
      }
    }
  } else if (format === "WebM" || format === "MKV") {
    // Scrub MuxingApp (4D 80) & WritingApp (57 41) EBML strings with ASCII spaces to preserve offsets
    const limit = Math.min(output.length, 64_000);
    for (let i = 0; i + 4 < limit; i += 1) {
      if (
        (output[i] === 0x4d && output[i + 1] === 0x80) ||
        (output[i] === 0x57 && output[i + 1] === 0x41)
      ) {
        const vLen = (output[i + 2] ?? 0) & 0x7f;
        if (vLen > 1 && vLen < 80 && i + 3 + vLen <= output.length) {
          output.fill(0x20, i + 3, i + 3 + vLen);
        }
      }
    }
  } else if (format === "AVI" && output.length >= 12) {
    // Rewrite LIST INFO to JUNK + zeroes to preserve exact RIFF chunk offsets
    let offset = 12;
    const limit = Math.min(output.length, 512_000);
    while (offset + 8 <= limit) {
      const id = readFourCC(output, offset);
      const sz = readUint32LE(output, offset + 4);
      if (offset + 8 + sz > output.length) break;
      if (id === "LIST" && sz >= 4 && readFourCC(output, offset + 8) === "INFO") {
        output[offset] = 0x4a; // J
        output[offset + 1] = 0x55; // U
        output[offset + 2] = 0x4e; // N
        output[offset + 3] = 0x4b; // K
        output.fill(0, offset + 8, offset + 8 + sz);
      }
      offset += 8 + sz + (sz % 2);
    }
  }
  return output;
}
