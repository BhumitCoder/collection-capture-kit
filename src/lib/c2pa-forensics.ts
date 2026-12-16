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

/**
 * Extracts raw C2PA / JUMBF payloads from PNG `caBX` chunks or JPEG `APP11` (`0xEB`) segments.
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
  } else {
    // Also detect inline JUMBF c2pa markers in other containers if present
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
 * Extracts X.509 RDN attributes (CommonName OID 2.5.4.3 and Organization OID 2.5.4.10)
 * embedded inside DER certificate bytes in a `c2pa.signature` COSE box.
 */
function extractDerSignerNames(bytes: Uint8Array): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const pushName = (prefix: string, val: string) => {
    const cleaned = val.replace(/[^\x20-\x7E]/g, "").trim();
    if (cleaned.length < 2) return;
    const label = `${prefix}: ${cleaned}`;
    if (!seen.has(label.toLowerCase())) {
      seen.add(label.toLowerCase());
      names.push(label);
    }
  };

  for (let i = 0; i + 7 < bytes.length; i += 1) {
    // OID 2.5.4.3 (06 03 55 04 03) = CommonName; 2.5.4.10 (06 03 55 04 0A) = Organization
    if (
      bytes[i] === 0x06 &&
      bytes[i + 1] === 0x03 &&
      bytes[i + 2] === 0x55 &&
      bytes[i + 3] === 0x04 &&
      (bytes[i + 4] === 0x03 || bytes[i + 4] === 0x0a)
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
        pushName(bytes[i + 4] === 0x03 ? "CN" : "O", text);
      }
    }
  }
  return names;
}

/**
 * Parses a JUMBF / C2PA box tree and CBOR text assertions from raw bytes.
 */
export function parseC2paManifest(jumbfBytes: Uint8Array): C2paForensicsResult {
  const boxNames: string[] = [];
  const tags: ImageTagEntry[] = [];
  const historyEvents: ImageHistoryEvent[] = [];
  const seenBoxNames = new Set<string>();
  const seenTagPairs = new Set<string>();

  const pushTag = (key: string, value: string, category: string) => {
    const cleanVal = value.trim();
    if (!cleanVal) return;
    const dedupe = `${key.toLowerCase()}::${cleanVal.toLowerCase()}`;
    if (seenTagPairs.has(dedupe)) return;
    seenTagPairs.add(dedupe);
    tags.push({ key, value: cleanVal, category });
  };

  const walkBoxes = (from: number, to: number, depth = 0) => {
    if (depth > 8) return;
    let offset = from;
    while (offset + 8 <= to) {
      const size = readUint32BE(jumbfBytes, offset);
      const type = readFourCC(jumbfBytes, offset + 4);
      if (size < 8 || offset + size > to || !/^[a-zA-Z0-9 ._-]{4}$/.test(type)) break;

      if (type === "jumd" && size >= 28) {
        // 16-byte UUID + 1-byte toggles + null-terminated UTF-8 label
        const labelBytes = jumbfBytes.subarray(offset + 25, offset + size);
        const nullIdx = labelBytes.indexOf(0);
        const label = new TextDecoder("utf-8", { fatal: false })
          .decode(nullIdx >= 0 ? labelBytes.subarray(0, nullIdx) : labelBytes)
          .replace(/[^\x20-\x7E]/g, "")
          .trim();
        if (label && !seenBoxNames.has(label)) {
          seenBoxNames.add(label);
          boxNames.push(label);
        }
      }

      if (type === "jumb" || type === "super") {
        walkBoxes(offset + 8, offset + size, depth + 1);
      }
      offset += size;
    }
  };

  walkBoxes(0, jumbfBytes.length);

  // Extract readable UTF-8 / CBOR strings from C2PA manifest store
  const textScan = new TextDecoder("utf-8", { fatal: false }).decode(jumbfBytes);
  const extractNearbyCborString = (keyPattern: RegExp): string[] => {
    const results: string[] = [];
    const seen = new Set<string>();
    // Match key + up to 8 non-print control/CBOR length bytes + readable string (>= 3 chars)
    const regex = new RegExp(
      `(?:${keyPattern.source})[\\x00-\\x1f\\uFFFD]{0,12}([\\x20-\\x7E]{3,160})`,
      "gi",
    );
    let m: RegExpExecArray | null;
    while ((m = regex.exec(textScan)) !== null) {
      const candidate = (m[1] ?? "").trim();
      if (
        candidate &&
        !/^(?:application|image|http|c2pa\.|jumd|cbor|alg|hash|pad)/i.test(candidate) &&
        !seen.has(candidate)
      ) {
        seen.add(candidate);
        results.push(candidate);
      }
    }
    return results;
  };

  let claimGenerator: string | null = null;
  const genCandidates = extractNearbyCborString(
    /claim_generator_info|claim_generator|softwareAgent|name/,
  );
  for (const cand of genCandidates) {
    if (
      /openai|chatgpt|gpt-4|dall-e|adobe|firefly|photoshop|truepic|leica|sony|nikon|canon|google|midjourney|c2pa/i.test(
        cand,
      )
    ) {
      claimGenerator = cand;
      break;
    }
  }
  if (!claimGenerator && genCandidates[0]) {
    claimGenerator = genCandidates[0];
  }
  if (claimGenerator) {
    pushTag("C2PA · Claim Generator", claimGenerator, "Signatures & AI");
  }

  // Detect digitalSourceType URL (IPTC NewsCodes)
  const sourceTypeMatches = textScan.match(
    /https?:\/\/cv\.iptc\.org\/newscodes\/digitalsourcetype\/([A-Za-z0-9_-]+)/gi,
  );
  let aiGeneratedSignal: string | null = null;
  if (sourceTypeMatches) {
    for (const url of sourceTypeMatches) {
      const code = url.split("/").pop() ?? url;
      const friendly = /trainedAlgorithmicMedia/i.test(code)
        ? "trainedAlgorithmicMedia (AI-Generated Media)"
        : /compositeWithTrainedAlgorithmicMedia/i.test(code)
          ? "compositeWithTrainedAlgorithmicMedia (AI-Edited / Composite)"
          : /digitalCapture/i.test(code)
            ? "digitalCapture (Camera Capture)"
            : code;
      pushTag("C2PA · Digital Source Type", friendly, "Signatures & AI");
      if (/algorithmic|synthetic/i.test(code)) {
        aiGeneratedSignal = friendly;
      }
    }
  }

  // Detect C2PA actions (c2pa.created, c2pa.edited, c2pa.converted, c2pa.resized, etc.)
  const actionRegex =
    /(c2pa\.(?:created|edited|converted|resized|cropped|filtered|opened|published|watermarked))([\s\S]{0,180})/gi;
  let actMatch: RegExpExecArray | null;
  const seenActions = new Set<string>();
  while ((actMatch = actionRegex.exec(textScan)) !== null) {
    const actionName = actMatch[1] ?? "";
    const snippet = (actMatch[2] ?? "")
      .replace(/[^\x20-\x7E]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const whenMatch = snippet.match(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})?/);
    const agentMatch = snippet.match(
      /(?:OpenAI|ChatGPT|GPT-4o|DALL-E|Adobe Firefly|Adobe Photoshop[^\s]*|Photoshop|Lightroom)/i,
    );
    const keyDedupe = `${actionName}::${whenMatch?.[0] ?? ""}::${agentMatch?.[0] ?? ""}`;
    if (seenActions.has(keyDedupe)) continue;
    seenActions.add(keyDedupe);

    const stepNum = historyEvents.length + 1;
    historyEvents.push({
      step: stepNum,
      action: actionName,
      ...(whenMatch?.[0] ? { when: whenMatch[0] } : {}),
      ...(agentMatch?.[0]
        ? { software: agentMatch[0] }
        : claimGenerator
          ? { software: claimGenerator }
          : {}),
      details: aiGeneratedSignal ?? "C2PA signed assertion action",
    });
    pushTag(
      `C2PA · Action #${stepNum}`,
      [actionName, whenMatch?.[0], agentMatch?.[0]].filter(Boolean).join(" · "),
      "Signatures & AI",
    );
  }

  // Extract urn:uuid / self#jumbf manifest IDs
  const uuidMatches = textScan.match(/\burn:(?:uuid|c2pa):[0-9a-fA-F:-]{12,64}/g);
  if (uuidMatches) {
    Array.from(new Set(uuidMatches))
      .slice(0, 6)
      .forEach((uid, idx) => {
        pushTag(`C2PA · Manifest URI #${idx + 1}`, uid, "Signatures & AI");
      });
  }

  // Extract signer certificate identities from embedded DER X.509 certificate(s)
  const signerNames = extractDerSignerNames(jumbfBytes);
  if (signerNames.length > 0) {
    pushTag("C2PA · Certificate Signer", signerNames.join(" · "), "Signatures & AI");
  }

  // Extract readable JUMBF manifest boxes
  if (boxNames.length > 0) {
    pushTag("C2PA · JUMBF Boxes", boxNames.join(", "), "Signatures & AI");
  }

  // Check ISO timestamps anywhere inside manifest claims
  const isoDates = textScan.match(
    /\b20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\b/g,
  );
  if (isoDates) {
    Array.from(new Set(isoDates))
      .slice(0, 3)
      .forEach((ts, idx) => {
        pushTag(`C2PA · Timestamp #${idx + 1}`, ts, "Dates & times");
      });
  }

  return {
    detected: jumbfBytes.length > 0 && (boxNames.length > 0 || tags.length > 0),
    boxNames,
    tags,
    historyEvents,
    aiGeneratedSignal,
    claimGenerator,
    signerNames,
  };
}
