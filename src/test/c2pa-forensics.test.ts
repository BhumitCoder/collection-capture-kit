import { describe, expect, it } from "vitest";

import { extractC2paJumbfBytes, parseC2paManifest } from "@/lib/c2pa-forensics";
import { analyzeImage, extractXmpForensics, stripPngMetadata } from "@/lib/image-forensics";

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  out.set(be32(data.byteLength), 0);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  return out;
}

function makeJumbBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.byteLength);
  out.set(be32(out.byteLength), 0);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function encodeCborText(str: string): Uint8Array {
  const utf8 = new TextEncoder().encode(str);
  if (utf8.byteLength < 24) {
    const out = new Uint8Array(1 + utf8.byteLength);
    out[0] = 0x60 | utf8.byteLength;
    out.set(utf8, 1);
    return out;
  }
  const out = new Uint8Array(2 + utf8.byteLength);
  out[0] = 0x78;
  out[1] = utf8.byteLength;
  out.set(utf8, 2);
  return out;
}

describe("C2PA caBX/APP11 & ExtendedXMP Photoshop history extraction", () => {
  it("extracts ChatGPT/OpenAI RFC-8949 CBOR claims, AI digitalSourceType, actions & X.509 signer from PNG caBX", async () => {
    const labelBytes = new TextEncoder().encode("c2pa\0");
    const jumdPayload = new Uint8Array(17 + labelBytes.byteLength);
    jumdPayload.set(labelBytes, 17);
    const jumd = makeJumbBox("jumd", jumdPayload);

    const concatAll = (...parts: Uint8Array[]) => {
      const total = parts.reduce((s, p) => s + p.byteLength, 0);
      const buf = new Uint8Array(total);
      let off = 0;
      for (const p of parts) {
        buf.set(p, off);
        off += p.byteLength;
      }
      return buf;
    };

    const actionItem = concatAll(
      new Uint8Array([0xa3]),
      encodeCborText("action"),
      encodeCborText("c2pa.created"),
      encodeCborText("digitalSourceType"),
      encodeCborText("http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"),
      encodeCborText("when"),
      encodeCborText("2026-12-01T09:42:00Z"),
    );
    const cborMap = concatAll(
      new Uint8Array([0xa2]),
      encodeCborText("claim_generator"),
      encodeCborText("ChatGPT 4o"),
      encodeCborText("actions"),
      new Uint8Array([0x81]),
      actionItem,
    );
    const orgDer = new Uint8Array([
      0x06,
      0x03,
      0x55,
      0x04,
      0x0a,
      0x0c,
      0x06,
      ...new TextEncoder().encode("OpenAI"),
    ]);
    const cbor = makeJumbBox("cbor", cborMap);
    const sigBox = makeJumbBox("c2cs", orgDer);
    const jumb = makeJumbBox("jumb", concatAll(jumd, cbor, sigBox));

    const pngSig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = makePngChunk("IHDR", new Uint8Array([0, 0, 4, 0, 0, 0, 6, 0, 8, 6, 0, 0, 0]));
    const cabx = makePngChunk("caBX", jumb);
    const iend = makePngChunk("IEND", new Uint8Array(0));

    const png = new Uint8Array(
      pngSig.byteLength + ihdr.byteLength + cabx.byteLength + iend.byteLength,
    );
    let pos = 0;
    for (const part of [pngSig, ihdr, cabx, iend]) {
      png.set(part, pos);
      pos += part.byteLength;
    }

    const extracted = extractC2paJumbfBytes(png, "PNG");
    expect(extracted).not.toBeNull();
    const parsed = parseC2paManifest(extracted!);
    expect(parsed.detected).toBe(true);
    expect(parsed.claimGenerator).toContain("ChatGPT");
    expect(parsed.aiGeneratedSignal).toContain("trainedAlgorithmicMedia");
    expect(parsed.signerNames).toContain("O: OpenAI");
    expect(parsed.historyEvents.length).toBeGreaterThan(0);

    const report = await analyzeImage(new Blob([png], { type: "image/png" }), "Robot.png");
    expect(report.historyTimeline.length).toBeGreaterThan(0);
    expect(
      report.sections
        .find((s) => s.title === "AI & C2PA indicators")
        ?.values.some((v) => v.value.includes("trainedAlgorithmicMedia")),
    ).toBe(true);
    expect(
      report.sections
        .find((s) => s.title === "Signatures & provenance")
        ?.values.some((v) => v.value.includes("O: OpenAI")),
    ).toBe(true);

    const cleanPng = stripPngMetadata(png);
    expect(extractC2paJumbfBytes(cleanPng, "PNG")).toBeNull();
    const cleanReport = await analyzeImage(
      new Blob([cleanPng], { type: "image/png" }),
      "Robot-clean.png",
    );
    expect(cleanReport.historyTimeline).toHaveLength(0);
    expect(
      cleanReport.allTags.some((t) => /c2pa|openai|chatgpt/i.test(`${t.key} ${t.value}`)),
    ).toBe(false);
  });

  it("reassembles multi-segment JPEG ExtendedXMP & parses nested <rdf:Description> History steps", () => {
    const stdXml =
      `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
      `<rdf:Description xmp:CreatorTool="Adobe Photoshop 23.4"><xmpMM:History><rdf:Seq>`;
    const extXml =
      `<rdf:li><rdf:Description stEvt:action="created" stEvt:when="2023-06-05T17:34:50+05:30" stEvt:softwareAgent="Adobe Photoshop 23.4"/></rdf:li>` +
      `<rdf:li><rdf:Description stEvt:action="saved" stEvt:when="2024-03-11T13:05:04+05:30" stEvt:softwareAgent="Adobe Photoshop 23.4" stEvt:changed="/"/></rdf:li>` +
      `</rdf:Seq></xmpMM:History></rdf:Description></rdf:RDF></x:xmpmeta>`;

    const stdHdr = new TextEncoder().encode("http://ns.adobe.com/xap/1.0/\0");
    const stdBody = new TextEncoder().encode(stdXml);
    const app1Std = new Uint8Array(4 + stdHdr.byteLength + stdBody.byteLength);
    app1Std[0] = 0xff;
    app1Std[1] = 0xe1;
    const len1 = 2 + stdHdr.byteLength + stdBody.byteLength;
    app1Std[2] = (len1 >>> 8) & 0xff;
    app1Std[3] = len1 & 0xff;
    app1Std.set(stdHdr, 4);
    app1Std.set(stdBody, 4 + stdHdr.byteLength);

    const extHdr = new TextEncoder().encode("http://ns.adobe.com/xmp/extension/\0");
    const guid = new TextEncoder().encode("0123456789ABCDEF0123456789ABCDEF");
    const extBody = new TextEncoder().encode(extXml);
    const metaHeaderLen = extHdr.byteLength + guid.byteLength + 8; // 75 bytes
    const len2 = 2 + metaHeaderLen + extBody.byteLength;
    const app1Ext = new Uint8Array(2 + len2);
    app1Ext[0] = 0xff;
    app1Ext[1] = 0xe1;
    app1Ext[2] = (len2 >>> 8) & 0xff;
    app1Ext[3] = len2 & 0xff;
    app1Ext.set(extHdr, 4);
    app1Ext.set(guid, 4 + extHdr.byteLength);
    const dv = new DataView(app1Ext.buffer);
    dv.setUint32(4 + extHdr.byteLength + 32, extBody.byteLength, false);
    dv.setUint32(4 + extHdr.byteLength + 36, 0, false);
    app1Ext.set(extBody, 4 + metaHeaderLen);

    const jpeg = new Uint8Array(2 + app1Std.byteLength + app1Ext.byteLength + 2);
    jpeg[0] = 0xff;
    jpeg[1] = 0xd8;
    jpeg.set(app1Std, 2);
    jpeg.set(app1Ext, 2 + app1Std.byteLength);
    jpeg[jpeg.byteLength - 2] = 0xff;
    jpeg[jpeg.byteLength - 1] = 0xd9;

    const forensics = extractXmpForensics(jpeg);
    expect(forensics.historyTimeline).toHaveLength(2);
    expect(forensics.historyTimeline[0]?.action).toBe("created");
    expect(forensics.historyTimeline[1]?.action).toBe("saved");
  });
});
