import { useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  ArrowDownToLine,
  Check,
  FolderOpen,
  FolderTree,
  LoaderCircle,
  LockKeyhole,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import { AppShell } from "@/components/app-shell";
import { FolderNameModal, type FolderNameConfirmPayload } from "@/components/folder-name-modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { downloadArchivePart } from "@/lib/chunked-zip";
import { recordExportJob } from "@/lib/export-jobs";
import {
  pickLocalParentDirectory,
  saveZipArchiveToDirectory,
  type LocalDirectoryHandle,
} from "@/lib/folder-download";
import {
  buildCleanTreeTargetPath,
  cleanFolderTreeToZip,
  collectFilesFromDrop,
  collectFilesFromInput,
  type FolderCleanOptions,
  type FolderCleanProgress,
  type TreeFileItem,
} from "@/lib/folder-cleaner";
import { formatBytes, type ImageFrameMode, type ImageOutputFormat } from "@/lib/image-forensics";
import { sanitizeDownloadFolderName } from "@/lib/shopify-storefront";

export const Route = createFileRoute("/folder-clean")({
  head: () => ({
    meta: [
      { title: "Folder Tree Cleaner (A–Z) | Studio Vault" },
      {
        name: "description",
        content:
          "Upload nested local folders or ZIP archives, strip all EXIF/XMP/editing history A–Z locally, and export a clean ZIP preserving the exact folder tree.",
      },
    ],
  }),
  component: FolderCleanPage,
});

const DEFAULT_FOLDER_OPTIONS: FolderCleanOptions = {
  stripMetadata: true,
  startingPrefix: "",
  outputFormat: "original",
  maxDimension: 0,
  frameMode: "original",
  includeNonImages: true,
  neutralizeTimestamps: true,
};

function FolderCleanPage() {
  const [items, setItems] = useState<TreeFileItem[]>([]);
  const [options, setOptions] = useState<FolderCleanOptions>(DEFAULT_FOLDER_OPTIONS);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "images" | "videos" | "pending" | "cleaned"
  >("all");
  const [cleaning, setCleaning] = useState(false);
  const [progress, setProgress] = useState<FolderCleanProgress | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [folderModalOpen, setFolderModalOpen] = useState(false);

  const folderInputRef = useRef<HTMLInputElement>(null);
  const filesInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    // Set directory selection attributes dynamically for React TypeScript compatibility.
    const node = folderInputRef.current;
    if (node) {
      node.setAttribute("webkitdirectory", "");
      node.setAttribute("directory", "");
    }
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const foldersCount = useMemo(() => {
    const folders = new Set(items.map((item) => item.folderPath || "(root)"));
    return folders.size;
  }, [items]);

  const imageCount = useMemo(() => items.filter((item) => item.isImage).length, [items]);
  const videoCount = useMemo(() => items.filter((item) => item.isVideo).length, [items]);
  const mediaCount = imageCount + videoCount;
  const eligibleTotal = useMemo(
    () => (options.includeNonImages ? items.length : mediaCount),
    [items.length, mediaCount, options.includeNonImages],
  );
  const cleanedCount = useMemo(
    () => items.filter((item) => item.status === "cleaned" || item.status === "copied").length,
    [items],
  );
  const pendingCount = useMemo(
    () => (progress ? progress.pending : Math.max(0, eligibleTotal - cleanedCount)),
    [cleanedCount, eligibleTotal, progress],
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (statusFilter === "images" && !item.isImage) return false;
      if (statusFilter === "videos" && !item.isVideo) return false;
      if (statusFilter === "pending" && item.status !== "pending") return false;
      if (statusFilter === "cleaned" && item.status !== "cleaned" && item.status !== "copied") {
        return false;
      }
      if (!q) return true;
      return (
        item.relativePath.toLowerCase().includes(q) ||
        item.folderPath.toLowerCase().includes(q) ||
        item.filename.toLowerCase().includes(q) ||
        item.status.toLowerCase().includes(q)
      );
    });
  }, [items, searchQuery, statusFilter]);

  const samplePreviewPath = useMemo(() => {
    const firstVideo = items.find((item) => item.isVideo);
    const firstImage = items.find((item) => item.isImage);
    if (firstVideo && !firstImage) {
      return buildCleanTreeTargetPath(firstVideo.relativePath, {
        startingPrefix: options.startingPrefix,
        outputFormat: "original",
      });
    }
    const sampleSource = firstImage?.relativePath || "Rings/Solitaire/emerald-ring-01.jpg";
    return buildCleanTreeTargetPath(sampleSource, options);
  }, [items, options]);

  const loadSelectedFiles = async (collector: () => Promise<TreeFileItem[]>) => {
    setError("");
    setNotice("");
    setProgress(null);
    try {
      const collected = await collector();
      if (collected.length === 0) {
        setError("No readable files were found in the dropped folder or selection.");
        return;
      }
      setItems((prev) => {
        const merged = [...prev, ...collected];
        const byPath = new Map<string, TreeFileItem>();
        for (const item of merged) {
          byPath.set(item.relativePath, { ...item, status: "pending" });
        }
        return Array.from(byPath.values()).sort((a, b) =>
          a.relativePath.localeCompare(b.relativePath),
        );
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not read folder contents.");
    }
  };

  const defaultFolderName = useMemo(() => {
    const firstRoot = items[0]?.relativePath.includes("/")
      ? (items[0].relativePath.split("/")[0] ?? "")
      : "";
    if (options.startingPrefix.trim()) {
      return sanitizeDownloadFolderName(options.startingPrefix, "folder-clean");
    }
    return sanitizeDownloadFolderName(firstRoot || "folder-clean", "folder-clean");
  }, [items, options.startingPrefix]);

  const requestCleanDownload = () => {
    if (eligibleTotal === 0 || cleaning) return;
    setFolderModalOpen(true);
  };

  const runCleanAndDownload = async ({
    folderName,
    saveDirectToFolder,
  }: FolderNameConfirmPayload) => {
    if (eligibleTotal === 0 || cleaning) return;
    let pickedDir: LocalDirectoryHandle | null = null;
    if (saveDirectToFolder) {
      try {
        pickedDir = await pickLocalParentDirectory();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Could not open PC folder picker.");
        return;
      }
      if (!pickedDir) return;
    }

    setFolderModalOpen(false);
    const controller = new AbortController();
    abortRef.current = controller;
    setCleaning(true);
    setError("");
    setNotice("");
    setItems((curr) =>
      curr.map((item) => ({
        ...item,
        status: "pending",
        outputPath: undefined,
        cleanedSize: undefined,
        error: undefined,
      })),
    );

    const startProgress: FolderCleanProgress = {
      done: 0,
      pending: eligibleTotal,
      skipped: 0,
      total: eligibleTotal,
      percent: 0,
      bytesBefore: 0,
      bytesAfter: 0,
      currentPath: "Starting local tree clean…",
      phase: "scrubbing",
    };
    setProgress(startProgress);

    try {
      const partFilenames: string[] = [];
      let totalFilesWrittenToDir = 0;

      const effectiveOptions: FolderCleanOptions = {
        ...options,
        customRootFolder: folderName,
        onPartReady: async (part) => {
          partFilenames.push(part.filename);
          if (pickedDir) {
            if (part.isRawSingleFile) {
              const handle = await pickedDir.getDirectoryHandle(folderName, { create: true });
              const fh = await handle.getFileHandle(part.filename, { create: true });
              const writable = await fh.createWritable();
              try {
                await writable.write(part.blob);
              } finally {
                await writable.close();
              }
              totalFilesWrittenToDir += 1;
            } else {
              const saved = await saveZipArchiveToDirectory(pickedDir, folderName, part.blob);
              totalFilesWrittenToDir += saved.filesWritten;
            }
          } else {
            await downloadArchivePart(part.blob, part.filename);
          }
        },
      };
      const result = await cleanFolderTreeToZip(
        items,
        effectiveOptions,
        (nextProgress, itemUpdate) => {
          setProgress(nextProgress);
          if (itemUpdate) {
            setItems((curr) =>
              curr.map((item) => (item.id === itemUpdate.id ? { ...item, ...itemUpdate } : item)),
            );
          }
        },
        controller.signal,
      );

      const savedLocationNote = pickedDir
        ? `${pickedDir.name}/${result.rootFolderName}/ (${totalFilesWrittenToDir} files)`
        : partFilenames.length > 1
          ? `${partFilenames.length} ZIP parts (${partFilenames[0]} … ${partFilenames[partFilenames.length - 1]})`
          : partFilenames[0] || `${result.rootFolderName}.zip`;

      const savedBytes = Math.max(0, result.bytesBefore - result.bytesAfter);
      setNotice(
        `Cleaned ${result.cleanedImages} media file(s) across ${result.foldersCount} folder(s) into ${savedLocationNote}${
          result.copiedOther > 0 ? ` · ${result.copiedOther} non-media file(s) preserved` : ""
        }${savedBytes > 0 ? ` · Saved ${formatBytes(savedBytes)}` : ""}.`,
      );
      recordExportJob({
        action:
          result.partCount > 1
            ? `Folder Tree Clean (${result.partCount} parts)`
            : "Folder Tree Clean ZIP",
        target: `${result.foldersCount} folders (${savedLocationNote})`,
        status: result.skippedFiles > 0 ? "partial" : "succeeded",
        done: result.cleanedImages + result.copiedOther,
        failed: result.skippedFiles,
        total: result.totalFiles,
        bytesLabel: formatBytes(result.bytesAfter),
      });
    } catch (cause) {
      if (controller.signal.aborted || (cause instanceof Error && cause.name === "AbortError")) {
        setNotice("Folder tree clean cancelled.");
        recordExportJob({
          action: "Folder Tree Clean ZIP",
          target: `${foldersCount} folders`,
          status: "cancelled",
          done: progress?.done ?? 0,
          failed: progress?.skipped ?? 0,
          total: eligibleTotal,
        });
      } else {
        const msg = cause instanceof Error ? cause.message : "Could not clean folder tree.";
        setError(msg);
      }
    } finally {
      abortRef.current = null;
      setCleaning(false);
    }
  };

  return (
    <AppShell
      activeSection="folder-clean"
      breadcrumbGroup="Media & Forensics"
      breadcrumbPage="Folder Tree Cleaner"
      statusText={items.length > 0 ? `${items.length} files queued` : "Browser-local scrubber"}
    >
      <div
        className={`dashboard-page ${isDragging ? "is-dragging" : ""}`}
        onDragEnter={(event) => {
          event.preventDefault();
          dragDepthRef.current += 1;
          setIsDragging(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={(event) => {
          event.preventDefault();
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setIsDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          dragDepthRef.current = 0;
          setIsDragging(false);
          const transfer = event.dataTransfer;
          void loadSelectedFiles(() => collectFilesFromDrop(transfer));
        }}
      >
        <div className="dashboard-page-head">
          <div>
            <h1>Folder Tree Metadata &amp; History Cleaner</h1>
            <p>
              Upload nested folder trees or ZIP archives to wipe all EXIF, XMP, IPTC, GPS, and
              editing history A–Z locally while preserving the exact directory structure.
            </p>
          </div>
          <div className="dashboard-head-actions">
            <input
              ref={folderInputRef}
              className="sr-only"
              type="file"
              multiple
              aria-label="Choose nested folder"
              onChange={(event) => {
                const picked = event.currentTarget.files;
                void loadSelectedFiles(() => collectFilesFromInput(picked));
                event.currentTarget.value = "";
              }}
            />
            <input
              ref={filesInputRef}
              className="sr-only"
              type="file"
              multiple
              accept="image/*,video/*,.mp4,.mov,.m4v,.webm,.mkv,.avi,.3gp,.zip"
              aria-label="Choose ZIP, image, or video files"
              onChange={(event) => {
                const picked = event.currentTarget.files;
                void loadSelectedFiles(() => collectFilesFromInput(picked));
                event.currentTarget.value = "";
              }}
            />
            <Button onClick={() => folderInputRef.current?.click()} disabled={cleaning}>
              <FolderOpen /> Choose folder tree
            </Button>
            <Button
              variant="outline"
              onClick={() => filesInputRef.current?.click()}
              disabled={cleaning}
            >
              <Upload /> Add ZIP / media
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setItems([]);
                setProgress(null);
                setError("");
                setNotice("");
              }}
              disabled={items.length === 0 || cleaning}
            >
              <Trash2 /> Clear
            </Button>
          </div>
        </div>

        {/* KPI Strip matching dashboard reference */}
        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-label">
              <span className="kpi-dot kpi-dot-slate" />
              <span>Total Files</span>
            </div>
            <div className="kpi-value">{items.length}</div>
            <div className="kpi-bar">
              <span style={{ width: items.length > 0 ? "100%" : "0%" }} />
            </div>
            <div className="kpi-foot">{foldersCount} folder path(s) in tree</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span className="kpi-dot kpi-dot-blue" />
              <span>Images &amp; Videos to Scrub</span>
            </div>
            <div className="kpi-value kpi-value-blue">{mediaCount}</div>
            <div className="kpi-bar kpi-bar-blue">
              <span
                style={{
                  width: `${items.length > 0 ? Math.round((mediaCount / items.length) * 100) : 0}%`,
                }}
              />
            </div>
            <div className="kpi-foot">
              {imageCount} image(s) · {videoCount} video(s) A–Z wipe
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span className="kpi-dot kpi-dot-amber" />
              <span>Pending Files</span>
            </div>
            <div className="kpi-value kpi-value-amber">{pendingCount}</div>
            <div className="kpi-bar kpi-bar-amber">
              <span
                style={{
                  width: `${
                    eligibleTotal > 0 ? Math.round((pendingCount / eligibleTotal) * 100) : 0
                  }%`,
                }}
              />
            </div>
            <div className="kpi-foot">Remaining in export queue</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span className="kpi-dot kpi-dot-green" />
              <span>Clean Progress</span>
            </div>
            <div className="kpi-value kpi-value-green">
              {progress ? `${progress.percent}%` : "0%"}
            </div>
            <div className="kpi-bar kpi-bar-green">
              <span style={{ width: `${progress?.percent ?? 0}%` }} />
            </div>
            <div className="kpi-foot">
              {progress
                ? `${progress.done} done · ${progress.pending} pending`
                : "Ready to scrub locally"}
            </div>
          </div>
        </div>

        {/* Settings + Export Action Card */}
        <section className="saas-card folder-options-card">
          <div className="saas-card-head">
            <div>
              <h2>Export Settings &amp; Dynamic Naming</h2>
              <p>
                Configure filename starting prefix, output format, and metadata stripping rules.
              </p>
            </div>
            <div className="folder-export-cta">
              {cleaning ? (
                <Button type="button" variant="outline" onClick={() => abortRef.current?.abort()}>
                  <X /> Cancel ({progress?.percent ?? 0}%)
                </Button>
              ) : (
                <Button type="button" onClick={requestCleanDownload} disabled={eligibleTotal === 0}>
                  <ArrowDownToLine /> Clean &amp; Download Tree ZIP ({eligibleTotal} files)
                </Button>
              )}
            </div>
          </div>

          <div className="folder-settings-grid">
            <div className="folder-field">
              <label htmlFor="folder-prefix">IMAGE STARTING NAME PREFIX (DYNAMIC — OPTIONAL)</label>
              <Input
                id="folder-prefix"
                value={options.startingPrefix}
                onChange={(event) =>
                  setOptions((curr) => ({ ...curr, startingPrefix: event.target.value }))
                }
                placeholder="Leave blank to keep original filename, or type prefix e.g. mybrand"
              />
              <small className="folder-preview-path">
                Output path preview: <code>{samplePreviewPath}</code>
              </small>
            </div>

            <div className="folder-field">
              <label>OUTPUT FORMAT</label>
              <div className="clean-chips">
                {(["original", "webp", "jpeg", "png"] as ImageOutputFormat[]).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    className={options.outputFormat === fmt ? "is-selected" : ""}
                    onClick={() => setOptions((curr) => ({ ...curr, outputFormat: fmt }))}
                  >
                    {fmt === "jpeg" ? "JPG" : fmt.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            <div className="folder-field">
              <label>MAX DIMENSION</label>
              <div className="clean-chips">
                {[
                  { value: 0, label: "Full original" },
                  { value: 1600, label: "1600px" },
                  { value: 1200, label: "1200px" },
                ].map((dim) => (
                  <button
                    key={dim.value}
                    type="button"
                    className={options.maxDimension === dim.value ? "is-selected" : ""}
                    onClick={() => setOptions((curr) => ({ ...curr, maxDimension: dim.value }))}
                  >
                    {dim.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="folder-field">
              <label>FRAMING</label>
              <div className="clean-chips">
                {(
                  [
                    { value: "original", label: "Original" },
                    { value: "square", label: "1:1 Square" },
                    { value: "portrait", label: "4:5 Editorial" },
                  ] as Array<{ value: ImageFrameMode; label: string }>
                ).map((mode) => (
                  <button
                    key={mode.value}
                    type="button"
                    className={options.frameMode === mode.value ? "is-selected" : ""}
                    onClick={() => setOptions((curr) => ({ ...curr, frameMode: mode.value }))}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="folder-toggles">
            <label>
              <input
                type="checkbox"
                checked={options.stripMetadata}
                onChange={(event) =>
                  setOptions((curr) => ({ ...curr, stripMetadata: event.target.checked }))
                }
              />
              <span>Wipe EXIF, XMP, IPTC, GPS, editing history, C2PA &amp; SHA-256 (A–Z)</span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={options.includeNonImages}
                onChange={(event) =>
                  setOptions((curr) => ({ ...curr, includeNonImages: event.target.checked }))
                }
              />
              <span>Keep non-image files (PDF/CSV/JSON/Video) in folder tree</span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={options.neutralizeTimestamps}
                onChange={(event) =>
                  setOptions((curr) => ({ ...curr, neutralizeTimestamps: event.target.checked }))
                }
              />
              <span>Set clean ZIP file dates to current date &amp; time</span>
            </label>
          </div>
        </section>

        {/* Live % Progress Card */}
        {progress && (
          <section className="saas-card live-progress-card" role="status" aria-live="polite">
            <div className="live-progress-head">
              <div>
                <strong>
                  <LoaderCircle className={cleaning ? "animate-spin" : ""} aria-hidden="true" />{" "}
                  {progress.currentPath}
                </strong>
                <span>
                  {progress.done} done · {progress.pending} pending
                  {progress.skipped > 0 ? ` · ${progress.skipped} skipped` : ""} · Output{" "}
                  {formatBytes(progress.bytesAfter)}
                </span>
              </div>
              <span className="live-progress-pct">{progress.percent}%</span>
            </div>
            <div className="live-progress-track">
              <div className="live-progress-fill" style={{ width: `${progress.percent}%` }} />
            </div>
          </section>
        )}

        {error && (
          <div className="message message-error" role="alert">
            <span>{error}</span>
            <Button type="button" variant="ghost" size="icon" onClick={() => setError("")}>
              <X />
            </Button>
          </div>
        )}

        {notice && (
          <div className="message message-success" role="status">
            <Check aria-hidden="true" />
            <span>{notice}</span>
            <Button type="button" variant="ghost" size="icon" onClick={() => setNotice("")}>
              <X />
            </Button>
          </div>
        )}

        {/* File Tree Queue Card */}
        {items.length === 0 ? (
          <div className={`inspector-dropzone saas-card ${isDragging ? "is-dragging" : ""}`}>
            <span className="inspector-upload-mark">
              <FolderTree aria-hidden="true" />
            </span>
            <h2>
              {isDragging
                ? "Drop your folder tree or ZIP here"
                : "Drop any nested folder structure or ZIP archive"}
            </h2>
            <p>
              Select a directory with subfolders (e.g. Collections / Rings / Diamonds) or drop a
              ZIP. Every image’s EXIF, XMP editing history, and embedded metadata are wiped 100%
              locally in your browser before packing a clean ZIP with the exact folder tree.
            </p>
            <div className="folder-drop-btns">
              <Button variant="outline" onClick={() => folderInputRef.current?.click()}>
                <FolderOpen /> Choose folder tree
              </Button>
              <Button variant="outline" onClick={() => filesInputRef.current?.click()}>
                <Upload /> Choose ZIP / files
              </Button>
            </div>
            <div className="inspector-privacy" style={{ marginBottom: 0 }}>
              <LockKeyhole aria-hidden="true" /> Your files never leave this browser.
            </div>
          </div>
        ) : (
          <section className="saas-card folder-tree-table-card">
            <div className="saas-card-head">
              <div>
                <h2>Folder Tree Files ({filteredItems.length})</h2>
                <p>Search deeply across folder paths, filenames, or processing status</p>
              </div>
              <div className="folder-filter-controls">
                <div className="folder-search-box">
                  <Search aria-hidden="true" />
                  <Input
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="Deep search folder path or file name…"
                    aria-label="Search folder tree files"
                  />
                </div>
                <div className="clean-chips">
                  {(["all", "images", "videos", "pending", "cleaned"] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      className={statusFilter === tab ? "is-selected" : ""}
                      onClick={() => setStatusFilter(tab)}
                    >
                      {tab[0]?.toUpperCase()}
                      {tab.slice(1)}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="saas-table-wrap">
              <table className="saas-table">
                <thead>
                  <tr>
                    <th>Original Tree Path</th>
                    <th>Clean Target Path</th>
                    <th>Type</th>
                    <th>Original Size</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredItems.slice(0, 250).map((item) => {
                    const targetPreview = item.outputPath
                      ? item.outputPath
                      : item.isVideo
                        ? buildCleanTreeTargetPath(item.relativePath, {
                            startingPrefix: options.startingPrefix,
                            outputFormat: "original",
                          })
                        : item.isImage
                          ? buildCleanTreeTargetPath(item.relativePath, options)
                          : item.relativePath;
                    return (
                      <tr key={item.id}>
                        <td className="mono-cell">{item.relativePath}</td>
                        <td className="mono-cell muted-cell">{targetPreview}</td>
                        <td>{item.isVideo ? "Video" : item.isImage ? "Image" : "Asset"}</td>
                        <td>
                          {formatBytes(item.size)}
                          {item.cleanedSize !== undefined ? (
                            <span className="size-delta"> → {formatBytes(item.cleanedSize)}</span>
                          ) : null}
                        </td>
                        <td>
                          <span className={`status-badge status-${item.status}`}>
                            {item.status === "cleaned" && <ShieldCheck aria-hidden="true" />}
                            {item.status}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {filteredItems.length > 250 && (
                <p className="table-overflow-note">
                  Showing first 250 matching files out of {filteredItems.length}. All{" "}
                  {eligibleTotal} eligible files will still be cleaned and exported in your ZIP.
                </p>
              )}
            </div>
          </section>
        )}
      </div>
      <FolderNameModal
        open={folderModalOpen}
        defaultFolderName={defaultFolderName}
        description={`Clean ${eligibleTotal} file(s) locally and download everything inside this folder.`}
        confirmLabel="Clean & Download"
        onConfirm={(payload) => void runCleanAndDownload(payload)}
        onCancel={() => setFolderModalOpen(false)}
      />
    </AppShell>
  );
}
