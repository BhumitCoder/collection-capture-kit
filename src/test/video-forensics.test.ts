import { describe, expect, it } from "vitest";

import { analyzeImage, createMetadataFreeCopy } from "@/lib/image-forensics";
import { detectVideoFormat, stripVideoContainerMetadata } from "@/lib/video-forensics";

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function makeIsoBox(type: string, payload: Uint8Array): Uint8Array {
  const size = 8 + payload.byteLength;
  const out = new Uint8Array(size);
  out.set(be32(size), 0);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(payload, 8);
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

describe("video forensics & lossless metadata scrubber", () => {
  it("parses MP4 container structure, dates, codecs, GPS/encoder tags, and strips udta/meta losslessly", async () => {
    const ftypPayload = new TextEncoder().encode("mp42\0\0\0\0mp42isom");
    const ftyp = makeIsoBox("ftyp", ftypPayload);

    // mvhd v0: timescale=1000, duration=5000 (5.00s), Mac creation time ~ 2025
    const mvhdPayload = new Uint8Array(96);
    const mv = new DataView(mvhdPayload.buffer);
    const mac2025 = Math.floor((Date.UTC(2025, 0, 15, 12, 0, 0) - Date.UTC(1904, 0, 1)) / 1000);
    mv.setUint32(4, mac2025, false);
    mv.setUint32(8, mac2025, false);
    mv.setUint32(12, 1000, false);
    mv.setUint32(16, 5000, false);
    const mvhd = makeIsoBox("mvhd", mvhdPayload);

    // Minimal tkhd v0 with 1080x1920 at bytes 76..84
    const tkhdPayload = new Uint8Array(84);
    const tv = new DataView(tkhdPayload.buffer);
    tv.setUint32(76, 1080 << 16, false);
    tv.setUint32(80, 1920 << 16, false);
    const tkhd = makeIsoBox("tkhd", tkhdPayload);

    // hdlr ('vide') + stsd ('avc1') inside mdia -> minf -> stbl
    const hdlrPayload = new Uint8Array(24);
    "vide".split("").forEach((c, idx) => {
      hdlrPayload[8 + idx] = c.charCodeAt(0);
    });
    const hdlr = makeIsoBox("hdlr", hdlrPayload);
    const stsdPayload = new Uint8Array(16);
    "avc1".split("").forEach((c, idx) => {
      stsdPayload[12 + idx] = c.charCodeAt(0);
    });
    const stbl = makeIsoBox("stbl", makeIsoBox("stsd", stsdPayload));
    const mdia = makeIsoBox("mdia", concatBytes(hdlr, makeIsoBox("minf", stbl)));
    const trak = makeIsoBox("trak", concatBytes(tkhd, mdia));

    // iTunes ilst inside moov -> meta with ©too encoder & ©xyz GPS coordinates
    const makeIlstAtom = (tag: string, text: string) => {
      const valBytes = new TextEncoder().encode(text);
      const dataPayload = new Uint8Array(8 + valBytes.byteLength);
      dataPayload.set(valBytes, 8);
      return makeIsoBox(tag, makeIsoBox("data", dataPayload));
    };
    const ilst = makeIsoBox(
      "ilst",
      concatBytes(
        makeIlstAtom("\u00a9too", "Adobe Premiere Pro 2025"),
        makeIlstAtom("\u00a9xyz", "+21.1702+072.8311/"),
      ),
    );
    const meta = makeIsoBox("meta", concatBytes(new Uint8Array(4), ilst));
    const moov = makeIsoBox("moov", concatBytes(mvhd, trak, meta));
    const mdat = makeIsoBox("mdat", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));

    const mp4Bytes = concatBytes(ftyp, moov, mdat);
    expect(detectVideoFormat(mp4Bytes)).toBe("MP4");

    const blob = new Blob([new Uint8Array(mp4Bytes)], { type: "video/mp4" });
    const report = await analyzeImage(blob, "ring-showcase.mp4");

    expect(report.mediaKind).toBe("video");
    expect(report.format).toBe("MP4");
    expect(report.dimensions).toBe("1080 × 1920 px");
    expect(report.encoding).toContain("H.264 / AVC");
    expect(report.allTags).toContainEqual({
      key: "Encoder / Software (©too)",
      value: "Adobe Premiere Pro 2025",
      category: "Device & editing",
    });
    expect(report.allTags).toContainEqual({
      key: "GPS Coordinates (©xyz)",
      value: "+21.1702+072.8311/",
      category: "GPS location",
    });
    expect(report.sections.find((s) => s.title === "Dates & times")?.values.length).toBeGreaterThan(
      0,
    );

    // Verify lossless scrub keeps exact file length / mdat offset while erasing encoder & GPS atoms
    const stripped = stripVideoContainerMetadata(mp4Bytes, "video/mp4");
    expect(stripped.byteLength).toBe(mp4Bytes.byteLength);
    const strippedText = new TextDecoder("latin1").decode(stripped);
    expect(strippedText).not.toContain("Adobe Premiere Pro");
    expect(strippedText).not.toContain("+21.1702");

    const cleanBlob = await createMetadataFreeCopy(blob, "video/mp4");
    expect(cleanBlob.type).toBe("video/mp4");
    const reReport = await analyzeImage(cleanBlob, "ring-showcase-clean.mp4");
    expect(reReport.allTags.some((t) => t.value.includes("Premiere"))).toBe(false);
    expect(reReport.allTags.some((t) => t.value.includes("21.1702"))).toBe(false);
    expect(reReport.allTags.some((t) => /CreationDate|ModifyDate/i.test(t.key))).toBe(false);
  });

  it("extracts & scrubs WebM EBML MuxingApp and WritingApp losslessly", async () => {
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
      0x6d, // "webm"
      0x4d,
      0x80,
      0x80 | appName.byteLength,
      ...appName, // MuxingApp: Chrome
      0x57,
      0x41,
      0x80 | appName.byteLength,
      ...appName, // WritingApp: Chrome
    ]);
    expect(detectVideoFormat(webm)).toBe("WebM");
    const report = await analyzeImage(new Blob([webm], { type: "video/webm" }), "clip.webm");
    expect(report.allTags).toContainEqual({
      key: "Muxing App",
      value: "Chrome",
      category: "Device & editing",
    });

    const stripped = stripVideoContainerMetadata(webm, "video/webm");
    expect(stripped.byteLength).toBe(webm.byteLength);
    expect(new TextDecoder("latin1").decode(stripped)).not.toContain("Chrome");
  });

  it("extracts & scrubs AVI RIFF LIST INFO encoder tags losslessly", async () => {
    const enc = new TextEncoder();
    const isftVal = enc.encode("Lavf60.3.100\0\0"); // 14 bytes (even)
    // RIFF....AVI LIST <sz> INFO ISFT <14> <isftVal>
    const listSz = 4 + 8 + isftVal.byteLength;
    const total = 12 + 8 + listSz;
    const avi = new Uint8Array(total);
    const dv = new DataView(avi.buffer);
    avi.set(enc.encode("RIFF"), 0);
    dv.setUint32(4, total - 8, true);
    avi.set(enc.encode("AVI "), 8);
    avi.set(enc.encode("LIST"), 12);
    dv.setUint32(16, listSz, true);
    avi.set(enc.encode("INFO"), 20);
    avi.set(enc.encode("ISFT"), 24);
    dv.setUint32(28, isftVal.byteLength, true);
    avi.set(isftVal, 32);

    expect(detectVideoFormat(avi)).toBe("AVI");
    const report = await analyzeImage(new Blob([avi], { type: "video/x-msvideo" }), "sample.avi");
    expect(report.allTags).toContainEqual({
      key: "AVI Software / Encoder (ISFT)",
      value: "Lavf60.3.100",
      category: "Device & editing",
    });
    expect(report.sections.some((s) => s.title === "Video forensics")).toBe(true);
    expect(report.sections.some((s) => s.title === "AI & C2PA indicators")).toBe(true);

    const cleanAvi = stripVideoContainerMetadata(avi, "video/x-msvideo");
    expect(cleanAvi.byteLength).toBe(avi.byteLength);
    expect(new TextDecoder("latin1").decode(cleanAvi)).not.toContain("Lavf60");
  });
});
