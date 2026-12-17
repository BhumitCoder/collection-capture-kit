import { afterEach, describe, expect, it, vi } from "vitest";

import {
  analyzeImage,
  classifyMediaOriginUrl,
  computeDHashDistance,
  detectImageFormat,
  extractContainerDetails,
  extractImageStructure,
  extractTiffExifEntries,
  extractXmpForensics,
  fetchImageForInspection,
  formatBytes,
  injectCleanBrandOwnership,
  metadataFreeFilename,
  sanitizeImageBytes,
  stripGifMetadata,
  stripJpegMetadata,
  stripPngMetadata,
  stripSvgMetadata,
  stripWebpMetadata,
  summarizeRgbaPixels,
} from "@/lib/image-forensics";
import { computeDqtFingerprint, computeSignalMetricsFromRgba } from "@/lib/signal-forensics";

describe("image file inspection helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("recognizes JPEG, PNG, and WebP signatures", () => {
    expect(detectImageFormat(new Uint8Array([0xff, 0xd8, 0xff]))).toBe("JPEG");
    expect(detectImageFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe("PNG");
    expect(
      detectImageFormat(
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
      ),
    ).toBe("WebP");
  });

  it("reports JPEG structure in order and omits EOI on truncated files", () => {
    const complete = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x06, 1, 2, 3, 4, 0xff, 0xd9]);
    expect(extractImageStructure(complete, "JPEG")).toEqual([
      { name: "SOI · Start of image", size: 2 },
      { name: "APP1 · EXIF / XMP", size: 4 },
      { name: "EOI · End of image", size: 2 },
    ]);

    const truncated = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x06, 1, 2, 3, 4]);
    expect(extractImageStructure(truncated, "JPEG")).toEqual([
      { name: "SOI · Start of image", size: 2 },
      { name: "APP1 · EXIF / XMP", size: 4 },
    ]);
  });

  it("excludes transparent pixels from average RGB and palette percentages", () => {
    // 2 opaque emerald pixels + 2 fully transparent pixels
    const pixels = new Uint8ClampedArray([
      20, 80, 60, 255, 20, 80, 60, 255, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    const summary = summarizeRgbaPixels(pixels);
    expect(summary.averageRgb).toBe("20, 80, 60");
    expect(summary.palette[0]?.share).toBe(100);
  });

  it("preserves decoded dimensions even after ImageBitmap.close() detaches the bitmap", async () => {
    const fakeBitmap = {
      width: 2400,
      height: 1600,
      close() {
        this.width = 0;
        this.height = 0;
      },
    };

    const originalCreateBitmap = globalThis.createImageBitmap;
    Object.defineProperty(globalThis, "createImageBitmap", {
      configurable: true,
      writable: true,
      value: vi.fn().mockResolvedValue(fakeBitmap),
    });

    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => {
      return {
        drawImage: vi.fn(),
        getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(64 * 64 * 4) })),
      } as unknown as CanvasRenderingContext2D;
    });

    try {
      const sampleBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      const file = new Blob([sampleBytes], { type: "image/jpeg" });
      const report = await analyzeImage(file, "diamond-ring.jpg", Date.now());

      expect(report.dimensions).toBe("2400 × 1600 px");
      expect(report.megapixels).toBe("3.84 MP");
      expect(report.resolution).toBe("2400 × 1600 px");
      const basic = report.sections.find((s) => s.title === "Basic metadata");
      expect(basic?.values.find((v) => v.label === "Dimensions")?.value).toBe("2400 × 1600 px");
    } finally {
      Object.defineProperty(globalThis, "createImageBitmap", {
        configurable: true,
        writable: true,
        value: originalCreateBitmap,
      });
      HTMLCanvasElement.prototype.getContext = originalGetContext;
    }
  });

  it("formats image sizes with readable units", () => {
    expect(formatBytes(120)).toBe("120 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
  });

  it("creates a clear-copy filename with the matching output extension", () => {
    expect(metadataFreeFilename("Diamond ring.jpg", "image/jpeg")).toBe("Diamond-ring-clean.jpg");
    expect(metadataFreeFilename("icon.svg", "image/png")).toBe("icon-clean.png");
  });

  it("strips EXIF, ICC, C2PA, Photoshop, Adobe, comments and trailing bytes from JPEG", () => {
    const jpegWithMetadata = new Uint8Array([
      0xff,
      0xd8, // SOI
      // APP0 JFIF with custom DPI (300x300) and thumbnail
      0xff,
      0xe0,
      0x00,
      0x10,
      0x4a,
      0x46,
      0x49,
      0x46,
      0x00,
      0x01,
      0x01,
      0x01,
      0x01,
      0x2c,
      0x01,
      0x2c,
      0x00,
      0x00,
      // APP1 EXIF/XMP
      0xff,
      0xe1,
      0x00,
      0x06,
      0x45,
      0x78,
      0x69,
      0x66,
      // APP2 ICC
      0xff,
      0xe2,
      0x00,
      0x05,
      0x49,
      0x43,
      0x43,
      // APP11 C2PA / JUMBF
      0xff,
      0xeb,
      0x00,
      0x06,
      0x6a,
      0x75,
      0x6d,
      0x62,
      // APP13 Photoshop / IPTC
      0xff,
      0xed,
      0x00,
      0x05,
      0x50,
      0x53,
      0x44,
      // APP14 Adobe
      0xff,
      0xee,
      0x00,
      0x04,
      0x41,
      0x44,
      // COM Comment
      0xff,
      0xfe,
      0x00,
      0x05,
      0x68,
      0x69,
      0x21,
      // DQT (kept)
      0xff,
      0xdb,
      0x00,
      0x04,
      0x00,
      0x10,
      // SOS + scan data with stuffed 0xFF 0x00 and RST0 (0xFF 0xD0)
      0xff,
      0xda,
      0x00,
      0x04,
      0x01,
      0x00,
      0xaa,
      0xff,
      0x00,
      0xbb,
      0xff,
      0xd0,
      0xcc,
      // EOI
      0xff,
      0xd9,
      // Trailing hidden payload after EOI (must be truncated)
      0xde,
      0xad,
      0xbe,
      0xef,
    ]);

    const cleaned = stripJpegMetadata(jpegWithMetadata);
    const structure = extractImageStructure(cleaned, "JPEG");

    expect(structure.map((s) => s.name)).toEqual([
      "SOI · Start of image",
      "APP0 · JFIF",
      "Image scan data",
      "EOI · End of image",
    ]);
    // Verify scan data with byte stuffing & RST0 survived and trailing bytes were cut off
    expect(cleaned.slice(-2)).toEqual(new Uint8Array([0xff, 0xd9]));
    expect(cleaned.length).toBeLessThan(jpegWithMetadata.length);
  });

  it("strips PNG text, EXIF, ICC, timestamp and trailing chunks while preserving critical chunks", () => {
    const makeChunk = (type: string, data: number[]) => {
      const buf = new Uint8Array(12 + data.length);
      const view = new DataView(buf.buffer);
      view.setUint32(0, data.length, false);
      for (let i = 0; i < 4; i += 1) buf[4 + i] = type.charCodeAt(i);
      buf.set(data, 8);
      return buf;
    };
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const parts = [
      sig,
      makeChunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
      makeChunk("iCCP", [1, 2, 3]),
      makeChunk("eXIf", [4, 5, 6]),
      makeChunk("tEXt", [65, 66, 67]),
      makeChunk("tIME", [7, 234, 1, 1, 0, 0, 0]),
      makeChunk("pHYs", [0, 0, 11, 19, 0, 0, 11, 19, 1]),
      makeChunk("IDAT", [9, 9]),
      makeChunk("IEND", []),
      new Uint8Array([1, 2, 3, 4]), // trailing junk
    ];
    const total = parts.reduce((sum, p) => sum + p.length, 0);
    const png = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      png.set(part, offset);
      offset += part.length;
    }

    const cleaned = stripPngMetadata(png);
    const structure = extractImageStructure(cleaned, "PNG");
    expect(structure.map((s) => s.name)).toEqual(["IHDR", "IDAT", "IEND"]);
  });

  it("strips WebP EXIF, XMP and ICCP chunks and clears VP8X metadata flags", () => {
    const makeWebpChunk = (fourCC: string, payload: number[]) => {
      const padded = payload.length + (payload.length % 2);
      const buf = new Uint8Array(8 + padded);
      for (let i = 0; i < 4; i += 1) buf[i] = fourCC.charCodeAt(i);
      new DataView(buf.buffer).setUint32(4, payload.length, true);
      buf.set(payload, 8);
      return buf;
    };

    // VP8X flags: ICC (0x20) | Alpha (0x10) | EXIF (0x08) | XMP (0x04) = 0x3c
    const vp8x = makeWebpChunk("VP8X", [0x3c, 0, 0, 0, 1, 0, 0, 1, 0, 0]);
    const iccp = makeWebpChunk("ICCP", [1, 2, 3]);
    const vp8 = makeWebpChunk("VP8 ", [10, 20, 30, 40]);
    const exif = makeWebpChunk("EXIF", [5, 6, 7]);
    const xmp = makeWebpChunk("XMP ", [8, 9]);

    const bodyLen = 4 + vp8x.length + iccp.length + vp8.length + exif.length + xmp.length;
    const webp = new Uint8Array(8 + bodyLen);
    webp.set([0x52, 0x49, 0x46, 0x46], 0);
    new DataView(webp.buffer).setUint32(4, bodyLen, true);
    webp.set([0x57, 0x45, 0x42, 0x50], 8);
    let pos = 12;
    for (const chunk of [vp8x, iccp, vp8, exif, xmp]) {
      webp.set(chunk, pos);
      pos += chunk.length;
    }

    const cleaned = stripWebpMetadata(webp);
    const structure = extractImageStructure(cleaned, "WebP");
    expect(structure.map((s) => s.name)).toEqual(["VP8X", "VP8 "]);
    // Alpha flag (0x10) preserved; ICC/EXIF/XMP flags cleared
    expect(cleaned[20]).toBe(0x10);
  });

  it("strips SVG comments, metadata, title, desc and editor attributes", () => {
    const svg = new TextEncoder().encode(
      `<!-- Created with Illustrator --><svg inkscape:version="1.2"><metadata>secret</metadata><title>Ring</title><desc>Brand</desc><circle r="5"/></svg>`,
    );
    const cleaned = new TextDecoder().decode(stripSvgMetadata(svg));
    expect(cleaned).toBe(`<svg><circle r="5"/></svg>`);
  });

  it("sanitizes image bytes cleanly even when browser canvas decoding falls back", async () => {
    const jpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe1, 0x00, 0x06, 0x45, 0x78, 0x69, 0x66, 0xff, 0xda, 0x00, 0x04, 0x01,
      0x00, 0xaa, 0xff, 0xd9,
    ]);
    const result = await sanitizeImageBytes(jpeg, "image/jpeg");
    expect(result.mimeType).toBe("image/jpeg");
    const structure = extractImageStructure(result.bytes, "JPEG");
    expect(structure.some((s) => s.name.includes("EXIF"))).toBe(false);
  });

  it("extracts full XMP A–Z editing history timeline and creator fields", () => {
    const xmpXml = `<x:xmpmeta xmlns:x="adobe:ns:meta/">
      <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
        <rdf:Description xmp:CreatorTool="Adobe Photoshop 25.0" dc:rights="Times Jewels">
          <xmpMM:History>
            <rdf:Seq>
              <rdf:li stEvt:action="created" stEvt:when="2026-10-01T10:00:00Z" stEvt:softwareAgent="Sony Alpha 7R V" />
              <rdf:li stEvt:action="saved" stEvt:when="2026-10-02T14:22:00Z" stEvt:softwareAgent="Adobe Lightroom Classic" stEvt:changed="/metadata" />
            </rdf:Seq>
          </xmpMM:History>
        </rdf:Description>
      </rdf:RDF>
    </x:xmpmeta>`;

    const result = extractXmpForensics(new TextEncoder().encode(xmpXml));
    expect(result.fields).toContainEqual({
      key: "xmp:CreatorTool",
      value: "Adobe Photoshop 25.0",
    });
    expect(result.historyTimeline).toHaveLength(2);
    expect(result.historyTimeline[0]).toMatchObject({
      step: 1,
      action: "created",
      software: "Sony Alpha 7R V",
    });
    expect(result.historyTimeline[1]).toMatchObject({
      step: 2,
      action: "saved",
      software: "Adobe Lightroom Classic",
    });
  });

  it("extracts PNG DPI, bit depth, and embedded tEXt blocks as readable A–Z details", () => {
    const makeChunk = (type: string, data: number[]) => {
      const buf = new Uint8Array(12 + data.length);
      const view = new DataView(buf.buffer);
      view.setUint32(0, data.length, false);
      for (let i = 0; i < 4; i += 1) buf[4 + i] = type.charCodeAt(i);
      buf.set(data, 8);
      return buf;
    };
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const textPayload = Array.from(new TextEncoder().encode("Software\0Adobe Photoshop CC"));
    // 11811 px/m = 300 DPI
    const physPayload = [0x00, 0x00, 0x2e, 0x23, 0x00, 0x00, 0x2e, 0x23, 0x01];
    const parts = [
      sig,
      makeChunk("IHDR", [0, 0, 0, 10, 0, 0, 0, 10, 8, 6, 0, 0, 0]),
      makeChunk("pHYs", physPayload),
      makeChunk("tEXt", textPayload),
      makeChunk("IEND", []),
    ];
    const png = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
    let offset = 0;
    for (const part of parts) {
      png.set(part, offset);
      offset += part.length;
    }

    const details = extractContainerDetails(png, "PNG");
    expect(details.bitDepth).toBe("8-bit RGBA");
    expect(details.dpi).toBe("300 DPI");
    expect(details.textEntries).toContainEqual({
      key: "PNG tEXt · Software",
      value: "Adobe Photoshop CC",
      category: "Embedded Text",
    });
  });

  it("computes visual dHash Hamming distances cleanly", () => {
    expect(computeDHashDistance("0000000000000000", "0000000000000000")).toBe(0);
    expect(computeDHashDistance("0000000000000000", "0000000000000001")).toBe(1);
    expect(computeDHashDistance("Unavailable", "0000000000000000")).toBeNull();
  });

  it("fetches remote image bytes directly and falls back to /api/media on CORS block", async () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("CORS blocked"))
      .mockResolvedValueOnce(
        new Response(jpegBytes, {
          status: 200,
          headers: { "Content-Type": "image/jpeg" },
        }),
      );

    const fetched = await fetchImageForInspection("https://cdn.shopify.com/s/files/ring.jpg");
    expect(fetched.fetchedViaProxy).toBe(true);
    expect(fetched.filename).toBe("ring.jpg");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(String(fetchSpy.mock.calls[1]?.[0])).toContain("/api/media?url=");
  });

  it("injects clean brand ownership XMP/tEXt metadata cleanly without camera/history tags", () => {
    const cleanJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0x01, 0x00, 0xff, 0xd9]);
    const taggedJpeg = injectCleanBrandOwnership(cleanJpeg, "image/jpeg", {
      title: "Emerald Solitaire Ring",
      description: "Certified fine diamond ring",
      brandName: "My Luxury Brand",
      copyright: "© 2026 My Luxury Brand",
      url: "https://myluxury.com/products/emerald-solitaire",
    });
    const xmp = extractXmpForensics(taggedJpeg);
    expect(xmp.historyTimeline).toHaveLength(0);
    expect(xmp.fields).toContainEqual({ key: "dc:title", value: "Emerald Solitaire Ring" });
    expect(xmp.fields).toContainEqual({ key: "photoshop:Credit", value: "My Luxury Brand" });
    expect(xmp.fields).toContainEqual({ key: "dc:rights", value: "© 2026 My Luxury Brand" });

    // Bare VP8 WebP (640x480) receives VP8X (XMP flag 0x04) + XMP chunk with zero camera/history tags
    const enc = new TextEncoder();
    const cleanWebp = new Uint8Array(30);
    cleanWebp.set(enc.encode("RIFF"), 0);
    cleanWebp[4] = 22;
    cleanWebp.set(enc.encode("WEBP"), 8);
    cleanWebp.set(enc.encode("VP8 "), 12);
    cleanWebp[16] = 10;
    cleanWebp.set([0x00, 0x00, 0x00, 0x9d, 0x01, 0x2a, 0x80, 0x02, 0xe0, 0x01], 20);
    const taggedWebp = injectCleanBrandOwnership(cleanWebp, "image/webp", {
      title: "Oval Diamond Ring",
      description: "Certified fine diamond ring",
      brandName: "Times Jewels",
      copyright: "© 2026 Times Jewels",
      url: "https://timesjewels.com/products/oval-diamond-ring",
    });
    expect(detectImageFormat(taggedWebp, "image/webp")).toBe("WebP");
    const webpXmp = extractXmpForensics(taggedWebp);
    expect(webpXmp.historyTimeline).toHaveLength(0);
    expect(webpXmp.fields).toContainEqual({ key: "dc:title", value: "Oval Diamond Ring" });
    expect(webpXmp.fields).toContainEqual({ key: "photoshop:Credit", value: "Times Jewels" });
    const webpStructure = extractImageStructure(taggedWebp, "WebP");
    expect(webpStructure.some((s) => s.name === "VP8X")).toBe(true);
    expect(webpStructure.some((s) => s.name.includes("XMP "))).toBe(true);
  });

  it("extracts Camera Raw (crs:*), DerivedFrom, and JPEG DQT quality + 4:2:0 subsampling", () => {
    const xmpPacket = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description crs:ProcessVersion="15.4" xmp:CreatorTool="Adobe Photoshop 23.4"><xmpMM:DerivedFrom stRef:instanceID="xmp.iid:123" stRef:documentID="adobe:docid:456"/></rdf:Description></rdf:RDF></x:xmpmeta>`;
    const xmpBytes = new TextEncoder().encode(xmpPacket);
    const xmp = extractXmpForensics(xmpBytes);
    expect(xmp.fields).toContainEqual({ key: "crs:ProcessVersion", value: "15.4" });
    expect(xmp.fields).toContainEqual({
      key: "xmpMM:DerivedFrom",
      value: "instanceID: xmp.iid:123 · documentID: adobe:docid:456",
    });

    // Synthetic JPEG with DQT (65 bytes) + SOF0 (4:2:0 subsampling) + EOI + 3 trailing bytes
    const sof0 = [
      0xff, 0xc0, 0x00, 0x11, 8, 0x04, 0x00, 0x04, 0x00, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
    ];
    const dqt = [0xff, 0xdb, 0x00, 0x43, 0x00, ...new Array<number>(64).fill(4)];
    const jpeg = new Uint8Array([
      0xff,
      0xd8,
      ...dqt,
      ...sof0,
      0xff,
      0xda,
      0x00,
      0x04,
      0,
      0,
      0xff,
      0xd9,
      9,
      9,
      9,
    ]);
    const details = extractContainerDetails(jpeg, "JPEG");
    expect(details.chromaSubsampling).toBe("4:2:0");
    expect(details.jpegQuality).toContain("%");
    expect(details.trailingBytes).toBe(3);
  });

  it("extracts binary ICCP profile creator/date/space inside WebP & provides factual notes when tags were stripped", async () => {
    const icc = new Uint8Array(144);
    icc[8] = 4; // ICC 4.0
    icc.set(new TextEncoder().encode("RGB "), 16);
    new DataView(icc.buffer).setUint16(24, 2016, false);
    new DataView(icc.buffer).setUint16(26, 3, false);
    new DataView(icc.buffer).setUint16(28, 15, false);
    icc.set(new TextEncoder().encode("acsp"), 36);
    icc.set(new TextEncoder().encode("GOOG"), 80);

    const vp8xChunk = new Uint8Array([
      0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    const iccpHdr = new Uint8Array(8 + icc.byteLength);
    iccpHdr.set(new TextEncoder().encode("ICCP"), 0);
    new DataView(iccpHdr.buffer).setUint32(4, icc.byteLength, true);
    iccpHdr.set(icc, 8);
    const vp8Chunk = new Uint8Array([
      0x56, 0x50, 0x38, 0x20, 10, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a, 0, 4, 0, 4,
    ]);

    const bodyLen = vp8xChunk.byteLength + iccpHdr.byteLength + vp8Chunk.byteLength;
    const webp = new Uint8Array(12 + bodyLen);
    webp.set(new TextEncoder().encode("RIFF"), 0);
    new DataView(webp.buffer).setUint32(4, 4 + bodyLen, true);
    webp.set(new TextEncoder().encode("WEBP"), 8);
    webp.set(vp8xChunk, 12);
    webp.set(iccpHdr, 12 + vp8xChunk.byteLength);
    webp.set(vp8Chunk, 12 + vp8xChunk.byteLength + iccpHdr.byteLength);

    const details = extractContainerDetails(webp, "WebP");
    expect(details.textEntries).toContainEqual({
      key: "ICC Profile Creator",
      value: "Google Inc. (GOOG)",
      category: "Color profile",
    });
    expect(details.textEntries).toContainEqual({
      key: "ICC ProfileDateTime",
      value: "2016-03-15",
      category: "Color profile",
    });

    const report = await analyzeImage(new Blob([webp], { type: "image/webp" }), "image.webp");
    expect(report.sections.find((s) => s.title === "Color profile")?.values.length).toBeGreaterThan(
      2,
    );
    expect(report.sections.find((s) => s.title === "EXIF & camera")?.values.length).toBe(1);
    expect(report.sections.find((s) => s.title === "Dates & times")?.values.length).toBe(1);
  });

  it("extracts GIF comments and strips GIF Comment & XMP blocks cleanly while keeping frames", () => {
    // GIF89a (no GCT) + Comment Extension (0x21 0xFE "Created in GIMP") + Trailer (0x3B)
    const comment = new TextEncoder().encode("Created in GIMP");
    const gif = new Uint8Array([
      0x47,
      0x49,
      0x46,
      0x38,
      0x39,
      0x61,
      1,
      0,
      1,
      0,
      0,
      0,
      0,
      0x21,
      0xfe,
      comment.byteLength,
      ...comment,
      0x00,
      0x3b,
    ]);
    const details = extractContainerDetails(gif, "GIF");
    expect(details.textEntries).toContainEqual({
      key: "GIF Comment (0xFE)",
      value: "Created in GIMP",
      category: "Embedded Text",
    });
    const cleanGif = stripGifMetadata(gif);
    expect(extractContainerDetails(cleanGif, "GIF").textEntries).toHaveLength(0);
  });

  it("extracts raw TIFF EXIF fallback (Make/Model/Software) & sets stripped-header diagnosis for bare WebP", async () => {
    // Little-endian TIFF with Make ("Canon") and Software ("Capture One")
    const enc = new TextEncoder();
    const makeBytes = enc.encode("Canon\0");
    const softBytes = enc.encode("Capture One\0");
    // Header (8) + 2 IFD entries (2 + 24 + 4 = 30 -> off 38)
    const tiff = new Uint8Array(64);
    tiff.set([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00], 0);
    // 2 entries
    tiff[8] = 2;
    // Entry 0: Make (0x010f), ASCII (2), count 6, offset 38
    tiff.set([0x0f, 0x01, 0x02, 0x00, 6, 0, 0, 0, 38, 0, 0, 0], 10);
    // Entry 1: Software (0x0131), ASCII (2), count 12, offset 46
    tiff.set([0x31, 0x01, 0x02, 0x00, 12, 0, 0, 0, 46, 0, 0, 0], 22);
    tiff.set(makeBytes, 38);
    tiff.set(softBytes, 46);

    const parsed = extractTiffExifEntries(tiff);
    expect(parsed).toContainEqual({ key: "Make", value: "Canon", category: "EXIF & camera" });
    expect(parsed).toContainEqual({
      key: "Software",
      value: "Capture One",
      category: "Device & editing",
    });

    // Bare stripped RIFF WebP (VP8 chunk with no EXIF/XMP) -> zeroHeaderDiagnosis explains why tags=0
    const bareWebp = new Uint8Array(30);
    bareWebp.set(enc.encode("RIFF"), 0);
    bareWebp[4] = 22;
    bareWebp.set(enc.encode("WEBP"), 8);
    bareWebp.set(enc.encode("VP8 "), 12);
    bareWebp[16] = 10;
    bareWebp.set([0x00, 0x00, 0x00, 0x9d, 0x01, 0x2a, 0x80, 0x02, 0xe0, 0x01], 20); // 640x480
    const bareReport = await analyzeImage(
      new Blob([bareWebp], { type: "image/webp" }),
      "image.webp",
    );
    expect(bareReport.zeroHeaderDiagnosis).toContain("No EXIF, XMP, IPTC, or C2PA header tags");
    const parseStatus = bareReport.sections
      .find((s) => s.title === "Basic metadata")
      ?.values.find((v) => v.label === "Container parse")?.value;
    expect(parseStatus).toBe("Clean container (0 EXIF/XMP/IPTC segments embedded)");
    expect(bareReport.allTags.some((t) => t.key === "WebP VP8 Bitstream")).toBe(true);
    expect(classifyMediaOriginUrl("https://oaidalleapiprodscus.blob.core.windows.net/x.png")).toBe(
      "OpenAI / ChatGPT DALL-E Media CDN",
    );
  });

  it("computes standard pixel signal forensics (8x8 JPEG block grid, noise floor, LSB entropy, DQT signature)", () => {
    const w = 16;
    const h = 16;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const recomp = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const idx = (y * w + x) * 4;
        // Inject 8x8 block step artifact + subtle checkerboard LSB entropy
        const blockBias = (Math.floor(x / 8) + Math.floor(y / 8)) * 28;
        const lsb = (x + y) & 1;
        rgba[idx] = 80 + blockBias + lsb;
        rgba[idx + 1] = 80 + blockBias;
        rgba[idx + 2] = 80 + blockBias + lsb;
        rgba[idx + 3] = 255;

        recomp[idx] = (rgba[idx] ?? 0) + (x % 8 === 0 ? 12 : 1);
        recomp[idx + 1] = rgba[idx + 1] ?? 0;
        recomp[idx + 2] = rgba[idx + 2] ?? 0;
        recomp[idx + 3] = 255;
      }
    }

    const sig = computeSignalMetricsFromRgba(rgba, w, h, {
      rawBytesSize: 131_072,
      originalWidth: 1024,
      originalHeight: 1024,
      recompressedRgba: recomp,
    });
    expect(sig.jpegBlockGridRatio).toBeGreaterThan(1.5);
    expect(sig.elaMeanDelta).toBeGreaterThan(0);
    expect(sig.lsbEntropyBits).toBeGreaterThan(0.9);
    expect(sig.bitsPerPixel).toBe("1.00 bpp");
    expect(sig.dimensionGeometryHint).toContain("1024 × 1024 px");
    expect(sig.flatSmoothBlockPercent).toBeGreaterThan(0);
    expect(sig.elaSpatialAnomaly).toBeTruthy();
    expect(sig.resamplingHint).toBeTruthy();

    const dqt = computeDqtFingerprint(new Uint8Array(64).fill(16));
    expect(dqt.lumaSum).toBe(1024);
    expect(dqt.checksum).toHaveLength(8);
  });

  it("unwraps Next.js /_next/image CDN proxy, captures HTTP origin provenance & carves post-EOF JPEG strings", async () => {
    const enc = new TextEncoder();
    const trailer = enc.encode('{"model":"gpt-image-1","prompt":"luxury ring"}');
    const tinyJpgWithTrailer = new Uint8Array([
      0xff,
      0xd8,
      0xff,
      0xda,
      0x00,
      0x04,
      0x00,
      0x00,
      0xff,
      0xd9,
      ...trailer,
    ]);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const urlStr = typeof input === "string" ? input : input.toString();
        expect(urlStr).toBe("https://example.com/uploads/ring.jpg");
        return new Response(tinyJpgWithTrailer, {
          status: 200,
          headers: {
            "content-type": "image/jpeg",
            "last-modified": "Tue, 16 Dec 2026 10:00:00 GMT",
            server: "Cloudflare",
          },
        });
      }),
    );

    const fetched = await fetchImageForInspection(
      "https://example.com/_next/image?url=%2Fuploads%2Fring.jpg&w=1080&q=75",
    );
    expect(fetched.resolvedUrl).toBe("https://example.com/uploads/ring.jpg");
    expect(fetched.httpProvenance?.unwrappedFrom).toBe("Next.js Image Proxy");
    expect(fetched.httpProvenance?.lastModified).toBe("Tue, 16 Dec 2026 10:00:00 GMT");

    const report = await analyzeImage(fetched.blob, fetched.filename, undefined, {
      sourceUrl: fetched.resolvedUrl,
      ...(fetched.httpProvenance ? { httpProvenance: fetched.httpProvenance } : {}),
    });
    expect(report.allTags.some((t) => t.key === "HTTP Origin Last-Modified")).toBe(true);
    expect(report.allTags.some((t) => t.key === "CDN Transform Unwrapped")).toBe(true);
    expect(
      report.allTags.some(
        (t) => t.key.includes("Carved Binary Clue") && t.value.includes("gpt-image-1"),
      ),
    ).toBe(true);
  });
});
