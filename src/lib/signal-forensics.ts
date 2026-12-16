export type SignalForensicsResult = {
  analysisWidth: number;
  analysisHeight: number;
  bitsPerPixel: string;
  compressionRatio: string;
  elaMeanDelta: number;
  elaMaxDelta: number;
  elaHighRegionPercent: number;
  jpegBlockGridRatio: number;
  noiseFloorSigma: number;
  edgeSharpness: number;
  lsbEntropyBits: number;
  flatSmoothBlockPercent: number;
  dimensionGeometryHint: string;
  elaSpatialAnomaly: string;
  resamplingHint: string;
  dynamicRange: string;
  clippedShadowPercent: number;
  clippedHighlightPercent: number;
  alphaUsedPercent: number;
  contrastStdDev: number;
  luminanceMean: number;
  elaHeatmapUrl?: string;
  noiseMapUrl?: string;
  lsbMapUrl?: string;
  summaryNote: string;
};

export type DqtFingerprintResult = {
  estimatedQuality: number | null;
  lumaSum: number;
  checksum: string;
  encoderHint: string;
};

const STANDARD_IJG_LUMA_50 = new Uint8Array([
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113,
  92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
]);

// Known Photoshop "Save For Web" / Adobe DCT tables use tighter high-frequency coeffs vs flat IJG scaling
function ijgDistanceAtQuality(table: Uint8Array, quality: number): number {
  const s = quality < 50 ? Math.floor(5000 / quality) : 200 - quality * 2;
  let totalDiff = 0;
  for (let i = 0; i < 64; i += 1) {
    const ref = Math.max(
      1,
      Math.min(255, Math.floor(((STANDARD_IJG_LUMA_50[i] ?? 16) * s + 50) / 100)),
    );
    totalDiff += Math.abs((table[i] ?? 16) - ref);
  }
  return totalDiff / 64;
}

/**
 * Computes a JPEG quantization fingerprint from a zig-zag DQT 64-byte table
 * to estimate effective quality and identify IJG vs custom encoder matrices.
 */
export function computeDqtFingerprint(dqtZigZag: Uint8Array): DqtFingerprintResult {
  let lumaSum = 0;
  let hash = 0x811c9dc5;
  for (let i = 0; i < 64; i += 1) {
    const val = dqtZigZag[i] ?? 0;
    lumaSum += val;
    hash ^= val;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  let estimatedQuality: number | null = null;
  if (lumaSum > 0) {
    const raw = Math.round(100 - ((lumaSum - 64) / (64 * 255 - 64)) * 115);
    estimatedQuality = Math.max(1, Math.min(100, raw));
  }

  // Compare against IJG standard scaled matrix around estimated quality
  let bestIjgDiff = Number.POSITIVE_INFINITY;
  let bestQ = estimatedQuality ?? 80;
  for (let q = 40; q <= 98; q += 2) {
    const d = ijgDistanceAtQuality(dqtZigZag, q);
    if (d < bestIjgDiff) {
      bestIjgDiff = d;
      bestQ = q;
    }
  }

  let encoderHint = `Custom/Platform DQT (sum ${lumaSum})`;
  if (lumaSum <= 70) {
    encoderHint = `Near-lossless DQT (Q~${bestQ})`;
    estimatedQuality = bestQ;
  } else if (bestIjgDiff <= 1.25) {
    encoderHint = `Standard libjpeg / IJG Q~${bestQ}`;
    estimatedQuality = bestQ;
  } else if (bestIjgDiff <= 4.5) {
    encoderHint = `Modified IJG / MozJPEG / CDN Q~${bestQ}`;
    estimatedQuality = bestQ;
  } else {
    encoderHint = `Non-IJG / Camera / Photoshop DQT (sum ${lumaSum})`;
  }

  return {
    estimatedQuality,
    lumaSum,
    checksum: hash.toString(16).padStart(8, "0"),
    encoderHint,
  };
}

/**
 * Pure-TS pixel signal forensics computed directly from raw RGBA pixel buffers.
 * Works both in headless unit tests (no DOM needed) and live browser canvases.
 */
export function computeSignalMetricsFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options?: {
    rawBytesSize?: number;
    originalWidth?: number;
    originalHeight?: number;
    recompressedRgba?: Uint8ClampedArray;
  },
): SignalForensicsResult {
  const totalPixels = Math.max(1, width * height);
  const fullPixels = Math.max(
    1,
    (options?.originalWidth ?? width) * (options?.originalHeight ?? height),
  );
  const rawBytesSize = options?.rawBytesSize ?? 0;

  let lumSum = 0;
  let lumSqSum = 0;
  let minLum = 255;
  let maxLum = 0;
  let clippedDark = 0;
  let clippedBright = 0;
  let alphaUsed = 0;
  let lsbOnes = 0;
  let lsbTotal = 0;

  const luma = new Float32Array(totalPixels);
  for (let i = 0; i < totalPixels; i += 1) {
    const p = i * 4;
    const r = rgba[p] ?? 0;
    const g = rgba[p + 1] ?? 0;
    const b = rgba[p + 2] ?? 0;
    const a = rgba[p + 3] ?? 255;
    if (a < 250) alphaUsed += 1;
    if (r <= 2 && g <= 2 && b <= 2) clippedDark += 1;
    if (r >= 253 && g >= 253 && b >= 253) clippedBright += 1;

    lsbOnes += (r & 1) + (g & 1) + (b & 1);
    lsbTotal += 3;

    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    luma[i] = y;
    lumSum += y;
    lumSqSum += y * y;
    if (y < minLum) minLum = y;
    if (y > maxLum) maxLum = y;
  }

  const lumMean = lumSum / totalPixels;
  const variance = Math.max(0, lumSqSum / totalPixels - lumMean * lumMean);
  const contrastStdDev = Math.sqrt(variance);

  // Shannon entropy (0..1 bits) across RGB LSBs
  const p1 = lsbTotal > 0 ? lsbOnes / lsbTotal : 0.5;
  const p0 = 1 - p1;
  const lsbEntropyBits = p1 > 0 && p0 > 0 ? -(p1 * Math.log2(p1) + p0 * Math.log2(p0)) : 0;

  // 3x3 Laplacian noise residual + edge sharpness + 8x8 block-boundary gradient ratio
  let noiseAccum = 0;
  let noiseSamples = 0;
  let smoothNoiseSamples = 0;
  let edgeAccum = 0;
  let edgeSamples = 0;
  let boundaryGrad = 0;
  let boundaryCount = 0;
  let interiorGrad = 0;
  let interiorCount = 0;

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const idx = y * width + x;
      const c = luma[idx] ?? 0;
      const up = luma[idx - width] ?? 0;
      const down = luma[idx + width] ?? 0;
      const left = luma[idx - 1] ?? 0;
      const right = luma[idx + 1] ?? 0;

      // Local gradient for edge sharpness & 8x8 DCT grid detection
      const gx = Math.abs(c - left);
      const gy = Math.abs(c - up);
      const grad = gx + gy;
      edgeAccum += grad;
      edgeSamples += 1;

      if (x % 8 === 0) {
        boundaryGrad += gx;
        boundaryCount += 1;
      } else {
        interiorGrad += gx;
        interiorCount += 1;
      }
      if (y % 8 === 0) {
        boundaryGrad += gy;
        boundaryCount += 1;
      } else {
        interiorGrad += gy;
        interiorCount += 1;
      }

      // Only measure noise floor inside smoother regions (low local gradient) to avoid edge bias
      if (grad < 18) {
        const lap = Math.abs(4 * c - up - down - left - right) / 6;
        noiseAccum += lap;
        noiseSamples += 1;
        if (lap < 0.55) smoothNoiseSamples += 1;
      }
    }
  }

  const flatSmoothBlockPercent =
    noiseSamples > 0 ? Number(((smoothNoiseSamples / noiseSamples) * 100).toFixed(1)) : 0;
  const origW = options?.originalWidth ?? width;
  const origH = options?.originalHeight ?? height;
  const genAxis = [512, 768, 896, 1024, 1152, 1280, 1344, 1408, 1536, 1792, 2048];
  const hasGenWidthOrHeight = genAxis.includes(origW) || genAxis.includes(origH);
  const dimensionGeometryHint =
    genAxis.includes(origW) && genAxis.includes(origH)
      ? `Matches standard generative AI canvas grid (${origW} × ${origH} px)`
      : hasGenWidthOrHeight
        ? `Matches generative AI base axis (${origW} × ${origH} px; 64px/128px diffusion grid)`
        : origW >= 3000 && origH >= 2000
          ? `Full camera/sensor resolution (${origW} × ${origH} px)`
          : `Standard web/resized dimensions (${origW} × ${origH} px)`;

  const noiseFloorSigma = noiseSamples > 0 ? noiseAccum / noiseSamples : 0;
  const edgeSharpness = edgeSamples > 0 ? edgeAccum / edgeSamples : 0;
  const meanBoundary = boundaryCount > 0 ? boundaryGrad / boundaryCount : 0;
  const meanInterior = interiorCount > 0 ? interiorGrad / interiorCount : 0;
  const jpegBlockGridRatio = meanInterior > 0.05 ? meanBoundary / meanInterior : 1;

  // ELA stats + 4x4 Spatial ELA Region Hotspot Detection (finds localized paste/composite edits)
  let elaMeanDelta = 0;
  let elaMaxDelta = 0;
  let elaHighCount = 0;
  let elaSpatialAnomaly = "Unavailable";
  const recomp = options?.recompressedRgba;
  if (recomp && recomp.length >= totalPixels * 4) {
    const deltas = new Float32Array(totalPixels);
    const tileSums = new Float64Array(16);
    const tileCounts = new Uint32Array(16);
    for (let y = 0; y < height; y += 1) {
      const tr = Math.min(3, Math.floor((y * 4) / height));
      for (let x = 0; x < width; x += 1) {
        const i = y * width + x;
        const p = i * 4;
        const d =
          (Math.abs((rgba[p] ?? 0) - (recomp[p] ?? 0)) +
            Math.abs((rgba[p + 1] ?? 0) - (recomp[p + 1] ?? 0)) +
            Math.abs((rgba[p + 2] ?? 0) - (recomp[p + 2] ?? 0))) /
          3;
        deltas[i] = d;
        elaMeanDelta += d;
        if (d > elaMaxDelta) elaMaxDelta = d;
        const tc = Math.min(3, Math.floor((x * 4) / width));
        const tileIdx = tr * 4 + tc;
        tileSums[tileIdx] = (tileSums[tileIdx] ?? 0) + d;
        tileCounts[tileIdx] = (tileCounts[tileIdx] ?? 0) + 1;
      }
    }
    elaMeanDelta /= totalPixels;
    const highThreshold = Math.max(8, elaMeanDelta * 2.35);
    for (let i = 0; i < totalPixels; i += 1) {
      if ((deltas[i] ?? 0) > highThreshold) elaHighCount += 1;
    }

    const rowNames = ["Top", "Upper-Mid", "Lower-Mid", "Bottom"];
    const colNames = ["Left", "Center-L", "Center-R", "Right"];
    const tileMeans: Array<{ idx: number; mean: number }> = [];
    for (let t = 0; t < 16; t += 1) {
      const cnt = tileCounts[t] ?? 0;
      if (cnt > 0) tileMeans.push({ idx: t, mean: (tileSums[t] ?? 0) / cnt });
    }
    if (tileMeans.length >= 4) {
      const sorted = [...tileMeans].sort((a, b) => a.mean - b.mean);
      const median = sorted[Math.floor(sorted.length / 2)]?.mean ?? 0;
      const peak = sorted[sorted.length - 1];
      const ratio = median > 0.2 ? (peak?.mean ?? 0) / median : 1;
      const peakR = peak ? Math.floor(peak.idx / 4) : 0;
      const peakC = peak ? peak.idx % 4 : 0;
      const zoneLabel = `${rowNames[peakR]}-${colNames[peakC]}`;
      elaSpatialAnomaly =
        ratio >= 2.1
          ? `Localized outlier (${ratio.toFixed(1)}x median) in ${zoneLabel} quadrant`
          : `Uniform recompression across grid (${ratio.toFixed(1)}x peak/median)`;
    }
  }

  // Horizontal pixel 2nd-derivative periodicity check (resizing / interpolation trace)
  let oddSecondDiff = 0;
  let evenSecondDiff = 0;
  let secondCount = 0;
  for (let y = 1; y < height - 1; y += 2) {
    for (let x = 1; x < width - 1; x += 1) {
      const idx = y * width + x;
      const d2 = Math.abs(2 * (luma[idx] ?? 0) - (luma[idx - 1] ?? 0) - (luma[idx + 1] ?? 0));
      if (x % 2 === 0) evenSecondDiff += d2;
      else oddSecondDiff += d2;
      secondCount += 1;
    }
  }
  const paritySkew =
    secondCount > 0 && oddSecondDiff + evenSecondDiff > 1
      ? Math.abs(oddSecondDiff - evenSecondDiff) / ((oddSecondDiff + evenSecondDiff) / 2)
      : 0;
  const resamplingHint =
    paritySkew >= 0.08
      ? `Periodic interpolation skew (${(paritySkew * 100).toFixed(1)}%) — consistent with scaled/resampled grid`
      : `Low interpolation periodicity (${(paritySkew * 100).toFixed(1)}%)`;

  const bitsPerPixelVal = rawBytesSize > 0 ? (rawBytesSize * 8) / fullPixels : 0;
  const uncompressedRgbBytes = fullPixels * 3;
  const compressionRatioVal = rawBytesSize > 0 ? uncompressedRgbBytes / rawBytesSize : 0;

  return {
    analysisWidth: width,
    analysisHeight: height,
    bitsPerPixel: bitsPerPixelVal > 0 ? `${bitsPerPixelVal.toFixed(2)} bpp` : "Unavailable",
    compressionRatio:
      compressionRatioVal > 0 ? `${compressionRatioVal.toFixed(1)}:1 vs 24-bit raw` : "Unavailable",
    elaMeanDelta: Number(elaMeanDelta.toFixed(2)),
    elaMaxDelta: Number(elaMaxDelta.toFixed(1)),
    elaHighRegionPercent: Number(((elaHighCount / totalPixels) * 100).toFixed(2)),
    jpegBlockGridRatio: Number(jpegBlockGridRatio.toFixed(3)),
    noiseFloorSigma: Number(noiseFloorSigma.toFixed(2)),
    edgeSharpness: Number(edgeSharpness.toFixed(2)),
    lsbEntropyBits: Number(lsbEntropyBits.toFixed(4)),
    flatSmoothBlockPercent,
    dimensionGeometryHint,
    elaSpatialAnomaly,
    resamplingHint,
    dynamicRange: `${Math.round(minLum)}–${Math.round(maxLum)} / 255`,
    clippedShadowPercent: Number(((clippedDark / totalPixels) * 100).toFixed(2)),
    clippedHighlightPercent: Number(((clippedBright / totalPixels) * 100).toFixed(2)),
    alphaUsedPercent: Number(((alphaUsed / totalPixels) * 100).toFixed(2)),
    contrastStdDev: Number(contrastStdDev.toFixed(1)),
    luminanceMean: Number(lumMean.toFixed(1)),
    summaryNote: buildSignalSummaryNote({
      jpegBlockGridRatio,
      noiseFloorSigma,
      lsbEntropyBits,
      elaMeanDelta,
      bitsPerPixelVal,
    }),
  };
}

function buildSignalSummaryNote(metrics: {
  jpegBlockGridRatio: number;
  noiseFloorSigma: number;
  lsbEntropyBits: number;
  elaMeanDelta: number;
  bitsPerPixelVal: number;
}): string {
  const notes: string[] = [];
  if (metrics.jpegBlockGridRatio >= 1.14) {
    notes.push(
      `Elevated 8x8 block boundary ratio (${metrics.jpegBlockGridRatio.toFixed(2)}x) indicates prior JPEG DCT quantization grid`,
    );
  } else {
    notes.push(
      `Neutral 8x8 block grid (${metrics.jpegBlockGridRatio.toFixed(2)}x) with no strong unaligned JPEG blocking`,
    );
  }
  if (metrics.noiseFloorSigma < 0.85) {
    notes.push(
      `low flat-region noise (${metrics.noiseFloorSigma.toFixed(2)} sigma — smooth/synthetic or denoised surface)`,
    );
  } else {
    notes.push(`measured sensor/texture noise floor (${metrics.noiseFloorSigma.toFixed(2)} sigma)`);
  }
  if (metrics.elaMeanDelta > 0) {
    notes.push(`Q90 ELA mean delta ${metrics.elaMeanDelta.toFixed(2)}`);
  }
  if (metrics.bitsPerPixelVal > 0 && metrics.bitsPerPixelVal < 0.75) {
    notes.push(`heavy web recompression (${metrics.bitsPerPixelVal.toFixed(2)} bpp)`);
  }
  return notes.join("; ") + ".";
}

function thermalColor(norm: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, norm));
  if (t < 0.25) return [0, Math.round(t * 4 * 120), Math.round(45 + t * 4 * 210)];
  if (t < 0.55) {
    const k = (t - 0.25) / 0.3;
    return [Math.round(k * 255), Math.round(120 + k * 135), Math.round(255 - k * 210)];
  }
  const k = (t - 0.55) / 0.45;
  return [255, Math.round(255 - k * 215), Math.round(45 - k * 45)];
}

/**
 * Generates visual ELA heatmap, high-frequency noise residual map, and LSB bit-plane map
 * plus full quantitative signal metrics from a browser CanvasImageSource.
 */
export async function analyzeCanvasSignalForensics(
  source: CanvasImageSource,
  originalWidth: number,
  originalHeight: number,
  rawBytesSize: number,
): Promise<SignalForensicsResult | null> {
  if (typeof document === "undefined" || originalWidth <= 0 || originalHeight <= 0) return null;

  const maxDim = 256;
  const scale = Math.min(1, maxDim / Math.max(originalWidth, originalHeight));
  const w = Math.max(16, Math.round(originalWidth * scale));
  const h = Math.max(16, Math.round(originalHeight * scale));

  const workCanvas = document.createElement("canvas");
  workCanvas.width = w;
  workCanvas.height = h;
  const ctx = workCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(source, 0, 0, w, h);
  const origImageData = ctx.getImageData(0, 0, w, h);
  const origRgba = origImageData.data;

  // Error Level Analysis (re-encode at JPEG Q=90 and decode back)
  let recompressedRgba: Uint8ClampedArray | undefined;
  let elaHeatmapUrl: string | undefined;
  if (typeof workCanvas.toDataURL === "function" && typeof Image !== "undefined") {
    try {
      const jpegDataUrl = workCanvas.toDataURL("image/jpeg", 0.9);
      if (jpegDataUrl.startsWith("data:image/jpeg")) {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          const t = window.setTimeout(() => reject(new Error("ELA timeout")), 1500);
          el.onload = () => {
            window.clearTimeout(t);
            resolve(el);
          };
          el.onerror = () => {
            window.clearTimeout(t);
            reject(new Error("ELA decode failed"));
          };
          el.src = jpegDataUrl;
        });
        const elaCanvas = document.createElement("canvas");
        elaCanvas.width = w;
        elaCanvas.height = h;
        const elaCtx = elaCanvas.getContext("2d", { willReadFrequently: true });
        if (elaCtx) {
          elaCtx.drawImage(img, 0, 0, w, h);
          recompressedRgba = elaCtx.getImageData(0, 0, w, h).data;
          const heatmapData = elaCtx.createImageData(w, h);
          const out = heatmapData.data;
          for (let i = 0; i < w * h; i += 1) {
            const p = i * 4;
            const diff =
              (Math.abs((origRgba[p] ?? 0) - (recompressedRgba[p] ?? 0)) +
                Math.abs((origRgba[p + 1] ?? 0) - (recompressedRgba[p + 1] ?? 0)) +
                Math.abs((origRgba[p + 2] ?? 0) - (recompressedRgba[p + 2] ?? 0))) /
              3;
            const [r, g, b] = thermalColor(diff / 22);
            out[p] = r;
            out[p + 1] = g;
            out[p + 2] = b;
            out[p + 3] = 255;
          }
          elaCtx.putImageData(heatmapData, 0, 0);
          elaHeatmapUrl = elaCanvas.toDataURL("image/png");
          elaCanvas.width = 0;
          elaCanvas.height = 0;
        }
      }
    } catch {
      // Headless or mocked canvas implementations may skip JPEG DataURL roundtrip.
    }
  }

  // Generate Noise Residual Map + LSB Bit-Plane Map
  let noiseMapUrl: string | undefined;
  let lsbMapUrl: string | undefined;
  if (typeof workCanvas.toDataURL === "function") {
    try {
      const auxCanvas = document.createElement("canvas");
      auxCanvas.width = w;
      auxCanvas.height = h;
      const auxCtx = auxCanvas.getContext("2d");
      if (auxCtx) {
        const noiseImg = auxCtx.createImageData(w, h);
        const lsbImg = auxCtx.createImageData(w, h);
        for (let y = 0; y < h; y += 1) {
          for (let x = 0; x < w; x += 1) {
            const idx = y * w + x;
            const p = idx * 4;
            const l = (i: number) => {
              const q = i * 4;
              return (
                0.299 * (origRgba[q] ?? 0) +
                0.587 * (origRgba[q + 1] ?? 0) +
                0.114 * (origRgba[q + 2] ?? 0)
              );
            };
            const lap =
              x > 0 && x < w - 1 && y > 0 && y < h - 1
                ? Math.abs(4 * l(idx) - l(idx - w) - l(idx + w) - l(idx - 1) - l(idx + 1))
                : 0;
            const nv = Math.min(255, Math.round(lap * 6));
            noiseImg.data[p] = nv;
            noiseImg.data[p + 1] = nv;
            noiseImg.data[p + 2] = nv;
            noiseImg.data[p + 3] = 255;

            lsbImg.data[p] = ((origRgba[p] ?? 0) & 1) * 255;
            lsbImg.data[p + 1] = ((origRgba[p + 1] ?? 0) & 1) * 255;
            lsbImg.data[p + 2] = ((origRgba[p + 2] ?? 0) & 1) * 255;
            lsbImg.data[p + 3] = 255;
          }
        }
        auxCtx.putImageData(noiseImg, 0, 0);
        noiseMapUrl = auxCanvas.toDataURL("image/png");
        auxCtx.putImageData(lsbImg, 0, 0);
        lsbMapUrl = auxCanvas.toDataURL("image/png");
        auxCanvas.width = 0;
        auxCanvas.height = 0;
      }
    } catch {
      // Optional visual maps skipped on constrained canvases.
    }
  }

  workCanvas.width = 0;
  workCanvas.height = 0;

  const metrics = computeSignalMetricsFromRgba(origRgba, w, h, {
    rawBytesSize,
    originalWidth,
    originalHeight,
    ...(recompressedRgba ? { recompressedRgba } : {}),
  });

  return {
    ...metrics,
    ...(elaHeatmapUrl ? { elaHeatmapUrl } : {}),
    ...(noiseMapUrl ? { noiseMapUrl } : {}),
    ...(lsbMapUrl ? { lsbMapUrl } : {}),
  };
}

export function buildZeroHeaderDiagnosis(params: {
  format: string;
  signal?: SignalForensicsResult;
  trailingBytes?: number;
}): string {
  const bitsNote = params.signal ? ` Pixel bitrate is ${params.signal.bitsPerPixel}.` : "";
  const gridNote =
    params.signal && params.signal.jpegBlockGridRatio >= 1.14
      ? ` Strong 8x8 JPEG block boundaries (${params.signal.jpegBlockGridRatio}x) suggest this ${params.format} file was converted/re-encoded from an earlier JPEG.`
      : "";
  const trailingNote =
    params.trailingBytes && params.trailingBytes > 0
      ? ` Detected ${params.trailingBytes} trailing byte(s) appended after EOF.`
      : "";
  return `No EXIF, XMP, IPTC, or C2PA header tags are present inside this ${params.format} binary.${bitsNote}${gridNote}${trailingNote} When a file is downloaded from social apps, AI chat portals (e.g., ChatGPT WebP), or e-commerce CDNs, servers intentionally strip header metadata before serving — use the Pixel & Signal Forensics Lab (ELA, Noise Residual, 8x8 Grid & LSB Entropy) below for pixel-level inspection.`;
}
