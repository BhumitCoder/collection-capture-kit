import type { ImageHistoryEvent, ImageTagEntry } from "@/lib/image-forensics";

export type C2paForensicsResult = {
  detected: boolean;
  boxNames: string[];
  tags: ImageTagEntry[];
  historyEvents: ImageHistoryEvent[];
  aiGeneratedSignal: string | null;
  claimGenerator: string | null;
  signerNames: string[];
};

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

const C2PA_JUMBF_UUID_HEX = "d8fec3d61b0e483c92975828877ec481";

function toHexLower(slice: Uint8Array): string {
  let out = "";
  for (let i = 0; i < slice.length; i += 1) {
    out += (slice[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

function collectIsoC2paBoxes(
  bytes: Uint8Array,
  from: number,
  to: number,
  out: Uint8Array[],
  depth = 0,
) {
  if (depth > 4) return;
  let offset = from;
  while (offset + 8 <= to) {
    const rawSize = readUint32BE(bytes, offset);
    const type = readFourCC(bytes, offset + 4);
    let headerSize = 8;
    let size = rawSize;
    if (rawSize === 1) {
      if (offset + 16 > to) break;
      const hi = readUint32BE(bytes, offset + 8);
      const lo = readUint32BE(bytes, offset + 12);
      size = hi * 4294967296 + lo;
      headerSize = 16;
    } else if (rawSize === 0) {
      size = to - offset;
    }
    if (size < headerSize || offset + size > to) break;
    const bodyStart = offset + headerSize;
    const end = offset + size;

    if (type === "uuid" && end - bodyStart >= 16) {
      const uuidHex = toHexLower(bytes.subarray(bodyStart, bodyStart + 16));
      if (uuidHex === C2PA_JUMBF_UUID_HEX) {
        out.push(bytes.subarray(bodyStart + 16, end));
      }
    } else if (type === "c2pa" || type === "jumb" || type === "caBX") {
      out.push(bytes.subarray(bodyStart, end));
    } else if (type === "moov" || type === "udta" || type === "trak" || type === "iprp") {
      collectIsoC2paBoxes(bytes, bodyStart, end, out, depth + 1);
    } else if (type === "meta" && end - bodyStart > 4) {
      collectIsoC2paBoxes(bytes, bodyStart + 4, end, out, depth + 1);
    }
    offset = end;
  }
}

/**
 * Extracts raw C2PA / JUMBF payloads from PNG `caBX`, JPEG `APP11` (`0xEB`),
 * WebP `C2PA`/`JUMB` chunks, and MP4/MOV/HEIC/AVIF `uuid`/JUMBF boxes.
 */
export function extractC2paJumbfBytes(bytes: Uint8Array, format: string): Uint8Array | null {
  const chunks: Uint8Array[] = [];

  if (format === "PNG" && bytes.length >= 8) {
    let offset = 8;
    while (offset + 12 <= bytes.length) {
      const length = readUint32BE(bytes, offset);
      const type = readFourCC(bytes, offset + 4);
      if (offset + 12 + length > bytes.length) break;
      if (type === "caBX" || type === "c2pa") {
        chunks.push(bytes.subarray(offset + 8, offset + 8 + length));
      }
      offset += length + 12;
      if (type === "IEND") break;
    }
  } else if (format === "JPEG" && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 1 < bytes.length) {
      while (offset < bytes.length && bytes[offset] !== 0xff) offset += 1;
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
      const marker = bytes[offset];
      if (marker === undefined || marker === 0xd9) break;
      offset += 1;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) break;
      const segLen = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
      if (segLen < 2 || offset + segLen > bytes.length) break;

      if (marker === 0xeb && segLen > 10) {
        const payload = bytes.subarray(offset + 2, offset + segLen);
        // JPEG APP11 JUMBF marker starts with 'JP' (0x4A 0x50) + En (2B) + Z (4B)
        if (payload[0] === 0x4a && payload[1] === 0x50 && payload.length > 8) {
          chunks.push(payload.subarray(8));
        } else {
          chunks.push(payload);
        }
      } else if (marker === 0xda) {
        break;
      }
      offset += segLen;
    }
  } else if (format === "WebP" && bytes.length >= 12) {
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const fourCC = readFourCC(bytes, offset);
      const len =
        ((bytes[offset + 4] ?? 0) |
          ((bytes[offset + 5] ?? 0) << 8) |
          ((bytes[offset + 6] ?? 0) << 16) |
          ((bytes[offset + 7] ?? 0) << 24)) >>>
        0;
      if (offset + 8 + len > bytes.length) break;
      if (fourCC === "C2PA" || fourCC === "JUMB") {
        chunks.push(bytes.subarray(offset + 8, offset + 8 + len));
      }
      offset += 8 + len + (len % 2);
    }
  } else if (/^(MP4|MOV|M4V|HEIC|AVIF)$/i.test(format) && bytes.length >= 12) {
    collectIsoC2paBoxes(bytes, 0, bytes.length, chunks);
  }

  if (chunks.length === 0) {
    const ascii = new TextDecoder("latin1").decode(
      bytes.subarray(0, Math.min(bytes.length, 512_000)),
    );
    const idx = ascii.indexOf("c2pa");
    if (idx >= 8 && readFourCC(bytes, idx - 8) === "jumd") {
      chunks.push(bytes.subarray(Math.max(0, idx - 16)));
    }
  }

  if (chunks.length === 0) return null;
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

/**
 * Lightweight RFC 8949 CBOR decoder for JUMBF `cbor` boxes (c2pa.claim, c2pa.actions, assertions).
 */
function decodeCborAt(
  bytes: Uint8Array,
  startOffset: number,
  depth = 0,
): { value: unknown; nextOffset: number } | null {
  if (depth > 16 || startOffset >= bytes.length) return null;
  const initial = bytes[startOffset] ?? 0;
  const majorType = initial >> 5;
  const additional = initial & 0x1f;
  let offset = startOffset + 1;

  const readArg = (): number | null => {
    if (additional < 24) return additional;
    if (additional === 24) {
      if (offset + 1 > bytes.length) return null;
      return bytes[offset++] ?? 0;
    }
    if (additional === 25) {
      if (offset + 2 > bytes.length) return null;
      const val = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
      offset += 2;
      return val;
    }
    if (additional === 26) {
      if (offset + 4 > bytes.length) return null;
      const val = readUint32BE(bytes, offset);
      offset += 4;
      return val;
    }
    if (additional === 27) {
      if (offset + 8 > bytes.length) return null;
      const hi = readUint32BE(bytes, offset);
      const lo = readUint32BE(bytes, offset + 4);
      offset += 8;
      return hi * 4294967296 + lo;
    }
    return null;
  };

  if (majorType === 0) {
    const arg = readArg();
    return arg === null ? null : { value: arg, nextOffset: offset };
  }
  if (majorType === 1) {
    const arg = readArg();
    return arg === null ? null : { value: -1 - arg, nextOffset: offset };
  }
  if (majorType === 2) {
    if (additional === 31) {
      // Indefinite byte string
      const parts: number[] = [];
      while (offset < bytes.length && bytes[offset] !== 0xff) {
        const chunk = decodeCborAt(bytes, offset, depth + 1);
        if (!chunk) return null;
        if (chunk.value instanceof Uint8Array) {
          for (const b of chunk.value) parts.push(b);
        }
        offset = chunk.nextOffset;
      }
      if (bytes[offset] === 0xff) offset += 1;
      return { value: `<${parts.length} bytes>`, nextOffset: offset };
    }
    const len = readArg();
    if (len === null || offset + len > bytes.length) return null;
    const raw = bytes.subarray(offset, offset + len);
    return { value: `<${len} bytes>`, rawBytes: raw, nextOffset: offset + len } as {
      value: unknown;
      nextOffset: number;
    };
  }
  if (majorType === 3) {
    if (additional === 31) {
      let str = "";
      while (offset < bytes.length && bytes[offset] !== 0xff) {
        const chunk = decodeCborAt(bytes, offset, depth + 1);
        if (!chunk) return null;
        str += String(chunk.value ?? "");
        offset = chunk.nextOffset;
      }
      if (bytes[offset] === 0xff) offset += 1;
      return { value: str, nextOffset: offset };
    }
    const len = readArg();
    if (len === null || offset + len > bytes.length) return null;
    const str = new TextDecoder("utf-8", { fatal: false }).decode(
      bytes.subarray(offset, offset + len),
    );
    return { value: str, nextOffset: offset + len };
  }
  if (majorType === 4) {
    const arr: unknown[] = [];
    if (additional === 31) {
      while (offset < bytes.length && bytes[offset] !== 0xff) {
        const elem = decodeCborAt(bytes, offset, depth + 1);
        if (!elem) return null;
        arr.push(elem.value);
        offset = elem.nextOffset;
      }
      if (bytes[offset] === 0xff) offset += 1;
      return { value: arr, nextOffset: offset };
    }
    const len = readArg();
    if (len === null || len > 4096) return null;
    for (let i = 0; i < len; i += 1) {
      const elem = decodeCborAt(bytes, offset, depth + 1);
      if (!elem) return null;
      arr.push(elem.value);
      offset = elem.nextOffset;
    }
    return { value: arr, nextOffset: offset };
  }
  if (majorType === 5) {
    const map: Record<string, unknown> = {};
    if (additional === 31) {
      while (offset < bytes.length && bytes[offset] !== 0xff) {
        const k = decodeCborAt(bytes, offset, depth + 1);
        if (!k) return null;
        const v = decodeCborAt(bytes, k.nextOffset, depth + 1);
        if (!v) return null;
        map[String(k.value)] = v.value;
        offset = v.nextOffset;
      }
      if (bytes[offset] === 0xff) offset += 1;
      return { value: map, nextOffset: offset };
    }
    const len = readArg();
    if (len === null || len > 4096) return null;
    for (let i = 0; i < len; i += 1) {
      const k = decodeCborAt(bytes, offset, depth + 1);
      if (!k) return null;
      const v = decodeCborAt(bytes, k.nextOffset, depth + 1);
      if (!v) return null;
      map[String(k.value)] = v.value;
      offset = v.nextOffset;
    }
    return { value: map, nextOffset: offset };
  }
  if (majorType === 6) {
    const tagNum = readArg();
    if (tagNum === null) return null;
    const inner = decodeCborAt(bytes, offset, depth + 1);
    return inner ? { value: inner.value, nextOffset: inner.nextOffset } : null;
  }
  if (majorType === 7) {
    if (additional === 20) return { value: false, nextOffset: offset };
    if (additional === 21) return { value: true, nextOffset: offset };
    if (additional === 22 || additional === 23) return { value: null, nextOffset: offset };
    if (additional === 25 && offset + 2 <= bytes.length)
      return { value: 0, nextOffset: offset + 2 };
    if (additional === 26 && offset + 4 <= bytes.length) {
      const val = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getFloat32(0, false);
      return { value: val, nextOffset: offset + 4 };
    }
    if (additional === 27 && offset + 8 <= bytes.length) {
      const val = new DataView(bytes.buffer, bytes.byteOffset + offset, 8).getFloat64(0, false);
      return { value: val, nextOffset: offset + 8 };
    }
    return null;
  }
  return null;
}

/**
 * Extracts X.509 RDN attributes (CN OID 2.5.4.3, O OID 2.5.4.10, OU OID 2.5.4.11) and UTCTime dates
 * embedded inside DER certificate bytes in `c2pa.signature`.
 */
function extractDerSignerInfo(bytes: Uint8Array): { signers: string[]; certDates: string[] } {
  const signers: string[] = [];
  const certDates: string[] = [];
  const seen = new Set<string>();

  const pushSigner = (prefix: string, val: string) => {
    const cleaned = val.replace(/[^\x20-\x7E]/g, "").trim();
    if (cleaned.length < 2) return;
    const label = `${prefix}: ${cleaned}`;
    if (!seen.has(label.toLowerCase())) {
      seen.add(label.toLowerCase());
      signers.push(label);
    }
  };

  for (let i = 0; i + 7 < bytes.length; i += 1) {
    // OID 2.5.4.3 (CN), 2.5.4.10 (O), 2.5.4.11 (OU)
    if (
      bytes[i] === 0x06 &&
      bytes[i + 1] === 0x03 &&
      bytes[i + 2] === 0x55 &&
      bytes[i + 3] === 0x04 &&
      (bytes[i + 4] === 0x03 || bytes[i + 4] === 0x0a || bytes[i + 4] === 0x0b)
    ) {
      const tag = bytes[i + 5];
      const len = bytes[i + 6] ?? 0;
      if (
        (tag === 0x0c || tag === 0x13 || tag === 0x16) &&
        len > 0 &&
        len < 120 &&
        i + 7 + len <= bytes.length
      ) {
        const text = new TextDecoder("utf-8", { fatal: false }).decode(
          bytes.subarray(i + 7, i + 7 + len),
        );
        const prefix = bytes[i + 4] === 0x03 ? "CN" : bytes[i + 4] === 0x0a ? "O" : "OU";
        pushSigner(prefix, text);
      }
    } else if (bytes[i] === 0x17 && bytes[i + 1] === 0x0d && i + 15 <= bytes.length) {
      // ASN.1 UTCTime YYMMDDhhmmssZ
      const raw = new TextDecoder("latin1").decode(bytes.subarray(i + 2, i + 15));
      if (/^\d{12}Z$/.test(raw)) {
        const year = Number(raw.slice(0, 2));
        const fullYear = year >= 50 ? 1900 + year : 2000 + year;
        const iso = `${fullYear}-${raw.slice(2, 4)}-${raw.slice(4, 6)}T${raw.slice(6, 8)}:${raw.slice(8, 10)}:${raw.slice(10, 12)}Z`;
        if (!certDates.includes(iso) && certDates.length < 4) certDates.push(iso);
      }
    }
  }
  return { signers, certDates };
}

function formatDigitalSourceCode(raw: string): string {
  const code = raw.split("/").pop() ?? raw;
  if (/compositeWithTrainedAlgorithmicMedia/i.test(code)) {
    return "compositeWithTrainedAlgorithmicMedia (AI-Edited / Composite)";
  }
  if (/trainedAlgorithmicMedia/i.test(code)) {
    return "trainedAlgorithmicMedia (AI-Generated Media)";
  }
  if (/digitalCapture/i.test(code)) {
    return "digitalCapture (Camera Capture)";
  }
  return code;
}

/**
 * Recursively walks a JUMBF / C2PA box hierarchy (`jumb` superboxes + `cbor` / `json` content boxes)
 * and extracts every readable claim, AI source indicator, chronological action, and signer certificate.
 */
export function parseC2paManifest(jumbfBytes: Uint8Array): C2paForensicsResult {
  const boxNames: string[] = [];
  const tags: ImageTagEntry[] = [];
  const historyEvents: ImageHistoryEvent[] = [];
  const seenBoxNames = new Set<string>();
  const seenTagPairs = new Set<string>();
  const seenActionKeys = new Set<string>();
  const decodedCborPayloads: Array<{ label: string; data: unknown }> = [];
  let claimGenerator: string | null = null;
  let aiGeneratedSignal: string | null = null;

  const pushTag = (key: string, value: string, category: string) => {
    const cleanVal = value.trim();
    if (!cleanVal) return;
    const dedupe = `${key.toLowerCase()}::${cleanVal.toLowerCase()}`;
    if (seenTagPairs.has(dedupe)) return;
    seenTagPairs.add(dedupe);
    tags.push({ key, value: cleanVal, category });
  };

  const pushAction = (evt: Omit<ImageHistoryEvent, "step">) => {
    const dedupe = `${evt.action}::${evt.when ?? ""}::${evt.software ?? ""}::${evt.details ?? ""}`;
    if (seenActionKeys.has(dedupe)) return;
    seenActionKeys.add(dedupe);
    const step = historyEvents.length + 1;
    historyEvents.push({ step, ...evt });
    pushTag(
      `C2PA · Action #${step}`,
      [evt.action, evt.when, evt.software, evt.details].filter(Boolean).join(" · "),
      "Signatures & AI",
    );
  };

  const inspectDecodedObject = (obj: unknown, labelPrefix: string, depth = 0) => {
    if (depth > 8 || obj === null || obj === undefined) return;
    if (Array.isArray(obj)) {
      obj.forEach((item, idx) => inspectDecodedObject(item, `${labelPrefix}[${idx}]`, depth + 1));
      return;
    }
    if (typeof obj !== "object") return;
    const rec = obj as Record<string, unknown>;

    // Claim generator / softwareAgent fields
    if (typeof rec["claim_generator"] === "string" && rec["claim_generator"].trim()) {
      const gen = rec["claim_generator"].trim();
      if (!claimGenerator) claimGenerator = gen;
      pushTag("C2PA · Claim Generator", gen, "Signatures & AI");
    }
    if (Array.isArray(rec["claim_generator_info"])) {
      for (const info of rec["claim_generator_info"]) {
        if (info && typeof info === "object") {
          const infoRec = info as Record<string, unknown>;
          const name = typeof infoRec["name"] === "string" ? infoRec["name"].trim() : "";
          const ver = typeof infoRec["version"] === "string" ? infoRec["version"].trim() : "";
          const combined = [name, ver].filter(Boolean).join(" ");
          if (combined) {
            if (!claimGenerator) claimGenerator = combined;
            pushTag("C2PA · Claim Generator", combined, "Signatures & AI");
          }
        }
      }
    }

    // Standard C2PA action entry (`{ action, when, softwareAgent, digitalSourceType, parameters }`)
    if (typeof rec["action"] === "string") {
      const actionName = rec["action"].trim();
      const when = typeof rec["when"] === "string" ? rec["when"].trim() : undefined;
      let software: string | undefined;
      if (typeof rec["softwareAgent"] === "string") {
        software = rec["softwareAgent"].trim();
      } else if (rec["softwareAgent"] && typeof rec["softwareAgent"] === "object") {
        const sa = rec["softwareAgent"] as Record<string, unknown>;
        software = [sa["name"], sa["version"]]
          .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          .join(" ");
      }
      const dst =
        typeof rec["digitalSourceType"] === "string"
          ? formatDigitalSourceCode(rec["digitalSourceType"])
          : undefined;
      if (dst) {
        pushTag("C2PA · Digital Source Type", dst, "Signatures & AI");
        if (/algorithmic|synthetic/i.test(dst)) aiGeneratedSignal = dst;
      }
      const params =
        rec["parameters"] && typeof rec["parameters"] === "object"
          ? JSON.stringify(rec["parameters"]).slice(0, 140)
          : undefined;
      const details = [dst, params].filter(Boolean).join(" · ") || "C2PA signed assertion";
      pushAction({
        action: actionName,
        ...(when ? { when } : {}),
        ...(software ? { software } : claimGenerator ? { software: claimGenerator } : {}),
        details,
      });
    }

    for (const [k, v] of Object.entries(rec)) {
      if (k === "action" || k === "claim_generator" || k === "claim_generator_info") continue;
      if (typeof v === "string") {
        const val = v.trim();
        if (!val || /^<\d+ bytes>$/.test(val)) continue;
        if (/digitalSourceType/i.test(k) || /digitalsourcetype/i.test(val)) {
          const friendly = formatDigitalSourceCode(val);
          pushTag("C2PA · Digital Source Type", friendly, "Signatures & AI");
          if (/algorithmic|synthetic/i.test(friendly)) aiGeneratedSignal = friendly;
        } else if (/title|format|instanceID|alg|created|when|software|vendor|author/i.test(k)) {
          const cat = /when|created|date/i.test(k) ? "Dates & times" : "Signatures & AI";
          pushTag(`C2PA · ${k}`, val, cat);
        }
      } else if (v && typeof v === "object") {
        inspectDecodedObject(v, `${labelPrefix}.${k}`, depth + 1);
      }
    }
  };

  const walkBoxes = (from: number, to: number, currentLabel = "c2pa", depth = 0) => {
    if (depth > 10) return;
    let offset = from;
    let activeBoxLabel = currentLabel;
    while (offset + 8 <= to) {
      const rawSize = readUint32BE(jumbfBytes, offset);
      const size = rawSize === 0 ? to - offset : rawSize;
      const type = readFourCC(jumbfBytes, offset + 4);
      if (size < 8 || offset + size > to || !/^[a-zA-Z0-9 ._-]{4}$/.test(type)) break;

      if (type === "jumd" && size >= 25) {
        const labelBytes = jumbfBytes.subarray(offset + 25, offset + size);
        const nullIdx = labelBytes.indexOf(0);
        const label = new TextDecoder("utf-8", { fatal: false })
          .decode(nullIdx >= 0 ? labelBytes.subarray(0, nullIdx) : labelBytes)
          .replace(/[^\x20-\x7E]/g, "")
          .trim();
        if (label) {
          activeBoxLabel = label;
          if (!seenBoxNames.has(label)) {
            seenBoxNames.add(label);
            boxNames.push(label);
          }
        }
      } else if (type === "jumb" || type === "super") {
        walkBoxes(offset + 8, offset + size, activeBoxLabel, depth + 1);
      } else if (type === "cbor") {
        const decoded = decodeCborAt(jumbfBytes, offset + 8);
        if (decoded?.value) {
          decodedCborPayloads.push({ label: activeBoxLabel, data: decoded.value });
        }
      } else if (type === "json") {
        try {
          const rawJson = new TextDecoder("utf-8", { fatal: false }).decode(
            jumbfBytes.subarray(offset + 8, offset + size),
          );
          const parsed = JSON.parse(rawJson) as unknown;
          decodedCborPayloads.push({ label: activeBoxLabel, data: parsed });
        } catch {
          // Ignore malformed JSON box.
        }
      }
      offset += size;
    }
  };

  walkBoxes(0, jumbfBytes.length);

  // Process decoded CBOR/JSON claims in order (claims first, then actions/assertions)
  for (const item of decodedCborPayloads) {
    inspectDecodedObject(item.data, item.label);
  }

  // Fallback raw text scan for claims/actions/URIs/timestamps when box framing is partial or custom
  const textScan = new TextDecoder("utf-8", { fatal: false }).decode(jumbfBytes);
  const sourceTypeMatches = textScan.match(
    /https?:\/\/cv\.iptc\.org\/newscodes\/digitalsourcetype\/([A-Za-z0-9_-]+)/gi,
  );
  if (sourceTypeMatches) {
    for (const url of sourceTypeMatches) {
      const friendly = formatDigitalSourceCode(url);
      pushTag("C2PA · Digital Source Type", friendly, "Signatures & AI");
      if (/algorithmic|synthetic/i.test(friendly)) aiGeneratedSignal = friendly;
    }
  }

  const brandMatches = textScan.match(
    /\b(?:OpenAI|ChatGPT(?:\s+[A-Za-z0-9.-]+)?|GPT-4[a-z0-9-]*|DALL-E(?:\s+\d+)?|Adobe Firefly|Adobe Photoshop[A-Za-z0-9 .()_-]{0,30}|Truepic|Google LLC)\b/gi,
  );
  if (brandMatches) {
    const cleanBrands = Array.from(new Set(brandMatches.map((b) => b.trim())));
    if (!claimGenerator && cleanBrands[0]) {
      claimGenerator = cleanBrands[0];
      pushTag("C2PA · Claim Generator", claimGenerator, "Signatures & AI");
    }
  }

  if (historyEvents.length === 0) {
    const actionRegex =
      /(c2pa\.(?:created|edited|converted|resized|cropped|filtered|opened|published|watermarked))([\s\S]{0,180})/gi;
    let actMatch: RegExpExecArray | null;
    while ((actMatch = actionRegex.exec(textScan)) !== null) {
      const actionName = actMatch[1] ?? "";
      const snippet = (actMatch[2] ?? "")
        .replace(/[^\x20-\x7E]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      const whenMatch = snippet.match(
        /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})?/,
      );
      pushAction({
        action: actionName,
        ...(whenMatch?.[0] ? { when: whenMatch[0] } : {}),
        ...(claimGenerator ? { software: claimGenerator } : {}),
        details: aiGeneratedSignal ?? "C2PA signed assertion action",
      });
    }
  }

  // Synthetic fallback action if box has generator / AI signal but assertions array omitted explicit c2pa.* string
  if (historyEvents.length === 0 && (claimGenerator || aiGeneratedSignal)) {
    pushAction({
      action: aiGeneratedSignal ? "c2pa.created (AI Generated)" : "c2pa.manifest",
      ...(claimGenerator ? { software: claimGenerator } : {}),
      details: aiGeneratedSignal ?? `Signed C2PA manifest (${boxNames.slice(0, 3).join(", ")})`,
    });
  }

  const uuidMatches = textScan.match(/\burn:(?:uuid|c2pa):[0-9a-fA-F:-]{12,64}/g);
  if (uuidMatches) {
    Array.from(new Set(uuidMatches))
      .slice(0, 6)
      .forEach((uid, idx) => {
        pushTag(`C2PA · Manifest URI #${idx + 1}`, uid, "Signatures & AI");
      });
  }

  const { signers, certDates } = extractDerSignerInfo(jumbfBytes);
  if (signers.length > 0) {
    pushTag("C2PA · Certificate Signer", signers.join(" · "), "Signatures & AI");
  }
  certDates.forEach((dt, idx) => {
    pushTag(`C2PA · Certificate Validity Date #${idx + 1}`, dt, "Signatures & AI");
  });

  if (boxNames.length > 0) {
    pushTag("C2PA · JUMBF Boxes", boxNames.join(", "), "Signatures & AI");
  }

  const isoDates = textScan.match(
    /\b20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\b/g,
  );
  if (isoDates) {
    Array.from(new Set(isoDates))
      .slice(0, 4)
      .forEach((ts, idx) => {
        pushTag(`C2PA · Claim Timestamp #${idx + 1}`, ts, "Dates & times");
      });
  }

  return {
    detected: jumbfBytes.length > 0 && (boxNames.length > 0 || tags.length > 0),
    boxNames,
    tags,
    historyEvents,
    aiGeneratedSignal,
    claimGenerator,
    signerNames: signers,
  };
}
