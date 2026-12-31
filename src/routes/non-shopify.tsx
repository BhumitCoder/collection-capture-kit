import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCheck,
  Database,
  ExternalLink,
  Eye,
  Flame,
  Gem,
  Globe,
  Image as ImageIcon,
  LoaderCircle,
  RefreshCw,
  ScanSearch,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Video,
  X,
} from "lucide-react";

import { AppShell } from "@/components/app-shell";
import {
  CleanExportControl,
  formatExportNotice,
  formatProgressBytes,
  formatProgressDetails,
  getInitialCleanOptions,
  isCleanModeActive,
  persistCleanPrefs,
} from "@/components/clean-export-control";
import { FolderNameModal, type FolderNameConfirmPayload } from "@/components/folder-name-modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  clearExportJobs,
  loadExportJobs,
  recordExportJob,
  subscribeExportJobs,
  type ExportJobRecord,
} from "@/lib/export-jobs";
import {
  exportChunkedPart,
  pickLocalParentDirectory,
  type LocalDirectoryHandle,
} from "@/lib/folder-download";
import {
  createUniversalCollectionsArchive,
  discoverUniversalSite,
  fetchUniversalCollectionProducts,
  fetchUniversalProductDetail,
  getUniversalProductAssets,
  UNIVERSAL_PAGE_SIZE,
  type UniversalCollection,
  type UniversalCollectionProductSelection,
  type UniversalProductDetail,
  type UniversalProductSummary,
} from "@/lib/non-shopify-storefront";
import {
  sanitizeDownloadFolderName,
  type ArchiveCleanOptions,
  type ExportProgress,
} from "@/lib/shopify-storefront";

export const Route = createFileRoute("/non-shopify")({
  validateSearch: (search: Record<string, unknown>): { url?: string | undefined } => ({
    url:
      typeof search["url"] === "string" && search["url"].trim() ? search["url"].trim() : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Non-Shopify Catalog | Studio Vault" },
      {
        name: "description",
        content:
          "Browse any non-Shopify storefront dynamically (custom sites, WooCommerce, sitemaps) and export high-resolution photos and videos in organized folders.",
      },
    ],
  }),
  component: NonShopifyCatalogPage,
});

const NON_SHOPIFY_STORAGE_KEY = "studio-vault-non-shopify-url";
const DEFAULT_NON_SHOPIFY_URL = "https://vibhini.com/";

function isAbortError(cause: unknown): boolean {
  return cause instanceof Error && cause.name === "AbortError";
}

function getInitialNonShopifyUrl(): string {
  try {
    return window.localStorage.getItem(NON_SHOPIFY_STORAGE_KEY) || DEFAULT_NON_SHOPIFY_URL;
  } catch {
    return DEFAULT_NON_SHOPIFY_URL;
  }
}

function persistNonShopifyUrl(url: string): void {
  try {
    window.localStorage.setItem(NON_SHOPIFY_STORAGE_KEY, url);
  } catch {
    // Ignore storage issues.
  }
}

function mergeUniqueUniversalProducts(
  existing: UniversalProductSummary[],
  incoming: UniversalProductSummary[],
): UniversalProductSummary[] {
  const seen = new Set(existing.map((p) => p.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

function NonShopifyCatalogPage() {
  const search = Route.useSearch();
  const [urlInput, setUrlInput] = useState(search.url || DEFAULT_NON_SHOPIFY_URL);
  const [siteOrigin, setSiteOrigin] = useState(DEFAULT_NON_SHOPIFY_URL);
  const [siteTitle, setSiteTitle] = useState("Non-Shopify Catalog");
  const [engineLabel, setEngineLabel] = useState("Dynamic crawler");
  const [collections, setCollections] = useState<UniversalCollection[]>([]);
  const [activeCollection, setActiveCollection] = useState<UniversalCollection | null>(null);
  const [products, setProducts] = useState<UniversalProductSummary[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [collectionSearch, setCollectionSearch] = useState("");
  const [productSearch, setProductSearch] = useState("");
  const [productFilterChip, setProductFilterChip] = useState<"all" | "selected">("all");
  const [selectedCollectionHandles, setSelectedCollectionHandles] = useState<Set<string>>(
    new Set(),
  );
  const [selectedProductsByCollection, setSelectedProductsByCollection] = useState<
    Map<string, UniversalProductSummary[]>
  >(new Map());
  const [loadingCollections, setLoadingCollections] = useState(false);
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [selectingAllProducts, setSelectingAllProducts] = useState(false);
  const [indexingCollection, setIndexingCollection] = useState(false);
  const [bulkSelectionStatus, setBulkSelectionStatus] = useState("");
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [exportIssues, setExportIssues] = useState<{ count: number; messages: string[] } | null>(
    null,
  );
  const [cleanOptions, setCleanOptions] = useState<ArchiveCleanOptions>(getInitialCleanOptions);
  const [recentJobs, setRecentJobs] = useState<ExportJobRecord[]>(() => loadExportJobs());
  const [folderPrompt, setFolderPrompt] = useState<{
    scope: "selected" | "collection" | "checked-collections";
    defaultFolderName: string;
    description: string;
  } | null>(null);
  const [previewProduct, setPreviewProduct] = useState<{
    summary: UniversalProductSummary;
    detail: UniversalProductDetail | null;
    loading: boolean;
    error: string;
    waiting?: string;
  } | null>(null);

  const previewAbortRef = useRef<AbortController | null>(null);
  const discoveryAbortRef = useRef<AbortController | null>(null);
  const productsAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const selectAllAbortRef = useRef<AbortController | null>(null);
  const productsLoadSentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setRecentJobs(loadExportJobs());
    return subscribeExportJobs(() => setRecentJobs(loadExportJobs()));
  }, []);

  const updateCleanOptions = useCallback((next: ArchiveCleanOptions) => {
    setCleanOptions(next);
    persistCleanPrefs(next);
  }, []);

  const filteredCollections = useMemo(() => {
    const q = collectionSearch.trim().toLowerCase();
    if (!q) return collections;
    return collections.filter(
      (col) => col.title.toLowerCase().includes(q) || col.handle.toLowerCase().includes(q),
    );
  }, [collections, collectionSearch]);

  const selectedCollections = useMemo(
    () => collections.filter((col) => selectedCollectionHandles.has(col.handle)),
    [collections, selectedCollectionHandles],
  );

  const productSelectionTargets =
    selectedCollections.length > 0
      ? selectedCollections
      : activeCollection
        ? [activeCollection]
        : [];

  const activeSelectedProducts = useMemo(
    () =>
      activeCollection ? (selectedProductsByCollection.get(activeCollection.handle) ?? []) : [],
    [activeCollection, selectedProductsByCollection],
  );

  const selectedProductIds = useMemo(
    () => new Set(activeSelectedProducts.map((p) => p.id)),
    [activeSelectedProducts],
  );

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return products.filter((product) => {
      if (productFilterChip === "selected" && !selectedProductIds.has(product.id)) return false;
      if (!q) return true;
      return (
        product.title.toLowerCase().includes(q) ||
        product.handle.toLowerCase().includes(q) ||
        product.url.toLowerCase().includes(q) ||
        (product.product_type ?? "").toLowerCase().includes(q)
      );
    });
  }, [productFilterChip, productSearch, products, selectedProductIds]);

  const selectedProductsCount = useMemo(
    () =>
      Array.from(selectedProductsByCollection.values()).reduce((sum, list) => sum + list.length, 0),
    [selectedProductsByCollection],
  );

  const selectedProductSelections = useMemo<UniversalCollectionProductSelection[]>(
    () =>
      collections.flatMap((collection) => {
        const items = selectedProductsByCollection.get(collection.handle) ?? [];
        return items.length > 0 ? [{ collection, products: items }] : [];
      }),
    [collections, selectedProductsByCollection],
  );

  const allVisibleSelected =
    filteredProducts.length > 0 && filteredProducts.every((p) => selectedProductIds.has(p.id));
  const allVisibleCollectionsSelected =
    filteredCollections.length > 0 &&
    filteredCollections.every((col) => selectedCollectionHandles.has(col.handle));

  const openCollection = useCallback(async (collection: UniversalCollection, originUrl: string) => {
    productsAbortRef.current?.abort();
    const controller = new AbortController();
    productsAbortRef.current = controller;

    setActiveCollection(collection);
    setProducts([]);
    setPage(1);
    setHasMore(false);
    setProductSearch("");
    setProductFilterChip("all");
    setBulkSelectionStatus("");
    setError("");
    setNotice("");
    setLoadingProducts(true);

    try {
      const result = await fetchUniversalCollectionProducts(
        originUrl,
        collection,
        1,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setProducts(result.products);
      setHasMore(result.hasMore);
      if (result.products.length === 0) {
        setNotice("No product links were found in this section.");
      } else if (result.hasHiddenProducts) {
        setNotice(
          `This store shows only its first ${result.products.length} products here. The rest are behind a "View More" button that the app can't press. Its smaller categories may be complete.`,
        );
      }
    } catch (cause) {
      if (controller.signal.aborted || isAbortError(cause)) return;
      setError(cause instanceof Error ? cause.message : "Could not load this category.");
    } finally {
      if (productsAbortRef.current === controller) {
        setLoadingProducts(false);
      }
    }
  }, []);

  const loadWebsiteCatalog = useCallback(
    async (rawUrl: string) => {
      discoveryAbortRef.current?.abort();
      productsAbortRef.current?.abort();
      selectAllAbortRef.current?.abort();
      const controller = new AbortController();
      discoveryAbortRef.current = controller;

      setSelectingAllProducts(false);
      setBulkSelectionStatus("");
      setLoadingCollections(true);
      setLoadingProducts(false);
      setError("");
      setNotice("");

      const normalized = rawUrl.trim().includes("://") ? rawUrl.trim() : `https://${rawUrl.trim()}`;

      try {
        const discovery = await discoverUniversalSite(normalized, controller.signal);
        if (controller.signal.aborted) return;

        setUrlInput(normalized);
        persistNonShopifyUrl(normalized);
        setSiteOrigin(discovery.origin);
        setSiteTitle(discovery.siteTitle);
        if (discovery.pageRefusal) {
          setNotice(
            `${discovery.pageRefusal} For now, this list comes from the store's sitemap only.`,
          );
        }
        setEngineLabel(
          discovery.engine === "woocommerce"
            ? "WooCommerce API"
            : discovery.engine === "sitemap+html"
              ? "Sitemap + Schema"
              : "Dynamic HTML",
        );
        setCollections(discovery.collections);
        setSelectedCollectionHandles(new Set());
        setSelectedProductsByCollection(new Map());

        const targetCollection =
          discovery.collections.find((c) => c.handle === discovery.initialCollectionHandle) ??
          discovery.collections[0] ??
          null;

        if (discovery.directProducts && discovery.directProducts.length > 0 && targetCollection) {
          setActiveCollection(targetCollection);
          setProducts(discovery.directProducts);
          setHasMore(false);
        } else if (targetCollection) {
          void openCollection(targetCollection, discovery.origin);
        }
      } catch (cause) {
        if (controller.signal.aborted || isAbortError(cause)) return;
        setCollections([]);
        setActiveCollection(null);
        setProducts([]);
        setError(cause instanceof Error ? cause.message : "Could not scan this website.");
      } finally {
        if (discoveryAbortRef.current === controller) {
          setLoadingCollections(false);
        }
      }
    },
    [openCollection],
  );

  useEffect(() => {
    void loadWebsiteCatalog(search.url || getInitialNonShopifyUrl());
    return () => {
      discoveryAbortRef.current?.abort();
      productsAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      selectAllAbortRef.current?.abort();
    };
  }, [loadWebsiteCatalog, search.url]);

  const loadMore = useCallback(
    async (force = false) => {
      if (!activeCollection || loadingProducts || !hasMore || (productSearch && !force)) return;
      productsAbortRef.current?.abort();
      const controller = new AbortController();
      productsAbortRef.current = controller;

      const nextPage = page + 1;
      setLoadingProducts(true);
      try {
        const res = await fetchUniversalCollectionProducts(
          siteOrigin,
          activeCollection,
          nextPage,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setProducts((curr) => mergeUniqueUniversalProducts(curr, res.products));
        setPage(nextPage);
        setHasMore(res.hasMore);
      } catch (cause) {
        if (!controller.signal.aborted && !isAbortError(cause)) {
          setError(cause instanceof Error ? cause.message : "Could not load next page.");
        }
      } finally {
        if (productsAbortRef.current === controller) {
          setLoadingProducts(false);
        }
      }
    },
    [activeCollection, hasMore, loadingProducts, page, productSearch, siteOrigin],
  );

  const indexRemainingPages = async () => {
    if (!activeCollection || !hasMore || indexingCollection || loadingProducts) return;
    productsAbortRef.current?.abort();
    const controller = new AbortController();
    productsAbortRef.current = controller;

    setIndexingCollection(true);
    try {
      let currentPage = page;
      let canContinue: boolean = hasMore;
      let gathered = [...products];
      while (canContinue && currentPage < 20) {
        if (controller.signal.aborted) return;
        currentPage += 1;
        const batch = await fetchUniversalCollectionProducts(
          siteOrigin,
          activeCollection,
          currentPage,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const prevLen = gathered.length;
        gathered = mergeUniqueUniversalProducts(gathered, batch.products);
        setProducts(gathered);
        setPage(currentPage);
        canContinue = batch.hasMore && gathered.length > prevLen;
      }
      setHasMore(false);
    } catch (cause) {
      if (!controller.signal.aborted && !isAbortError(cause)) {
        setError(cause instanceof Error ? cause.message : "Could not index remaining pages.");
      }
    } finally {
      if (productsAbortRef.current === controller) {
        setIndexingCollection(false);
      }
    }
  };

  useEffect(() => {
    const sentinel = productsLoadSentinelRef.current;
    if (
      !sentinel ||
      !activeCollection ||
      !hasMore ||
      loadingProducts ||
      indexingCollection ||
      productSearch ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: "520px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [activeCollection, hasMore, indexingCollection, loadMore, loadingProducts, productSearch]);

  const closeProductPreview = () => {
    previewAbortRef.current?.abort();
    setPreviewProduct(null);
  };

  const openProductPreview = async (summary: UniversalProductSummary) => {
    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setPreviewProduct({ summary, detail: null, loading: true, error: "" });
    try {
      const detail = await fetchUniversalProductDetail(
        summary.url,
        controller.signal,
        (seconds, reason) => {
          const waiting =
            reason === "refused"
              ? `The store refused this page. Trying once more in ${seconds} seconds…`
              : `This store asks for a pause between pages. Opening in ${seconds} seconds…`;
          setPreviewProduct({ summary, detail: null, loading: true, error: "", waiting });
        },
      );
      setPreviewProduct({ summary, detail, loading: false, error: "" });
    } catch (cause) {
      if (controller.signal.aborted) return;
      setPreviewProduct({
        summary,
        detail: null,
        loading: false,
        error: cause instanceof Error ? cause.message : "Could not inspect product page.",
      });
    }
  };

  const toggleProduct = (product: UniversalProductSummary) => {
    if (!activeCollection) return;
    setSelectedProductsByCollection((curr) => {
      const next = new Map(curr);
      const list = next.get(activeCollection.handle) ?? [];
      const exists = list.some((p) => p.id === product.id);
      const updated = exists ? list.filter((p) => p.id !== product.id) : [...list, product];
      if (updated.length > 0) next.set(activeCollection.handle, updated);
      else next.delete(activeCollection.handle);
      return next;
    });
  };

  const toggleVisibleProducts = () => {
    if (!activeCollection) return;
    setSelectedProductsByCollection((curr) => {
      const next = new Map(curr);
      const list = next.get(activeCollection.handle) ?? [];
      const updated = allVisibleSelected
        ? list.filter((item) => !filteredProducts.some((vis) => vis.id === item.id))
        : mergeUniqueUniversalProducts(list, filteredProducts);
      if (updated.length > 0) next.set(activeCollection.handle, updated);
      else next.delete(activeCollection.handle);
      return next;
    });
  };

  const toggleCollection = (handle: string, checked: boolean) => {
    setSelectedCollectionHandles((curr) => {
      const next = new Set(curr);
      if (checked) next.add(handle);
      else next.delete(handle);
      return next;
    });
  };

  const toggleVisibleCollections = () => {
    setSelectedCollectionHandles((curr) => {
      const next = new Set(curr);
      if (allVisibleCollectionsSelected) {
        filteredCollections.forEach((col) => next.delete(col.handle));
      } else {
        filteredCollections.forEach((col) => next.add(col.handle));
      }
      return next;
    });
  };

  const gatherAllCollectionProducts = async (
    collection: UniversalCollection,
    signal: AbortSignal,
  ): Promise<UniversalProductSummary[]> => {
    let currPage = 1;
    let gathered: UniversalProductSummary[] = [];
    let keepGoing = true;
    while (keepGoing && currPage <= 20) {
      const res = await fetchUniversalCollectionProducts(siteOrigin, collection, currPage, signal);
      if (signal.aborted) break;
      const before = gathered.length;
      gathered = mergeUniqueUniversalProducts(gathered, res.products);
      keepGoing = res.hasMore && gathered.length > before;
      currPage += 1;
    }
    return gathered;
  };

  const selectAllProductsFromCollections = async () => {
    if (productSelectionTargets.length === 0 || selectingAllProducts || exporting) return;
    const controller = new AbortController();
    selectAllAbortRef.current = controller;
    setSelectingAllProducts(true);
    setBulkSelectionStatus("Gathering category products…");

    try {
      const gatheredSelections: UniversalCollectionProductSelection[] = [];
      for (const col of productSelectionTargets) {
        const all = await gatherAllCollectionProducts(col, controller.signal);
        if (controller.signal.aborted) return;
        gatheredSelections.push({ collection: col, products: all });
        setBulkSelectionStatus(`${col.title} · ${all.length} items found`);
      }

      setSelectedProductsByCollection((curr) => {
        const next = new Map(curr);
        for (const sel of gatheredSelections) {
          if (sel.products.length > 0) next.set(sel.collection.handle, sel.products);
          else next.delete(sel.collection.handle);
        }
        return next;
      });
      const totalCount = gatheredSelections.reduce((s, sel) => s + sel.products.length, 0);
      setBulkSelectionStatus(
        `Selected ${totalCount} items across ${gatheredSelections.length} category.`,
      );
    } catch (cause) {
      if (!controller.signal.aborted && !isAbortError(cause)) {
        setError(cause instanceof Error ? cause.message : "Could not gather category products.");
      }
    } finally {
      if (selectAllAbortRef.current === controller) {
        selectAllAbortRef.current = null;
        setSelectingAllProducts(false);
      }
    }
  };

  const runArchiveExport = async (
    selections: UniversalCollectionProductSelection[],
    scope: "selected" | "collection",
    customFolderName: string,
    pickedDir: LocalDirectoryHandle | null,
  ) => {
    const partNames: string[] = [];
    let totalExportedBytes = 0;
    let totalDirFiles = 0;
    const effectiveClean: ArchiveCleanOptions = {
      ...cleanOptions,
      customFolderName,
      onPartReady: async (part) => {
        partNames.push(part.filename);
        totalExportedBytes += part.blob.size || part.bytes;
        const written = await exportChunkedPart(part, customFolderName, pickedDir);
        totalDirFiles += written.filesWritten;
      },
    };
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExporting(true);
    setError("");
    setNotice("");
    setExportIssues(null);

    try {
      const { result } = await createUniversalCollectionsArchive(
        siteOrigin,
        selections,
        setProgress,
        controller.signal,
        effectiveClean,
      );
      if (result.files === 0) {
        setError(`Nothing was downloaded. ${result.failures?.[0] ?? "No photos or videos found."}`);
        setExportIssues({ count: result.skipped, messages: result.failures ?? [] });
        return;
      }
      const savedNote = pickedDir
        ? ` Saved directly to ${pickedDir.name}/${customFolderName}/ (${totalDirFiles} files).`
        : partNames.length > 1
          ? ` Exported ${partNames.length} ZIP parts (${partNames[0]} … ${partNames[partNames.length - 1]}).`
          : "";
      setNotice(formatExportNotice(result, effectiveClean, scope) + savedNote);
      setExportIssues({ count: result.skipped, messages: result.failures ?? [] });
      recordExportJob({
        action: isCleanModeActive(effectiveClean)
          ? partNames.length > 1
            ? `Non-Shopify (${partNames.length} parts)`
            : "Non-Shopify Clean ZIP"
          : "Non-Shopify Media ZIP",
        target: `${customFolderName}/ (${result.products} items)`,
        status: result.skipped > 0 ? "partial" : "succeeded",
        done: result.files,
        failed: result.skipped,
        total: result.files + result.skipped,
        bytesLabel: formatProgressBytes(totalExportedBytes),
      });
    } catch (cause) {
      if (controller.signal.aborted || isAbortError(cause)) {
        setNotice("Export cancelled.");
      } else {
        setError(cause instanceof Error ? cause.message : "The archive could not be prepared.");
      }
    } finally {
      exportAbortRef.current = null;
      setExporting(false);
      setProgress(null);
    }
  };

  const requestDownload = (scope: "selected" | "collection" | "checked-collections") => {
    if (exporting || selectingAllProducts) return;
    if (scope === "selected") {
      const first = selectedProductSelections[0];
      const base =
        selectedProductSelections.length > 1
          ? siteTitle || "non-shopify-export"
          : first?.collection.title || siteTitle || "selected-items";
      setFolderPrompt({
        scope,
        defaultFolderName: sanitizeDownloadFolderName(base, "non-shopify-export"),
        description: `Download ${selectedProductsCount} selected item(s) into this folder name.`,
      });
    } else if (scope === "collection" && activeCollection) {
      setFolderPrompt({
        scope,
        defaultFolderName: sanitizeDownloadFolderName(activeCollection.title, "category-export"),
        description: `Download full "${activeCollection.title}" category into this folder name.`,
      });
    } else if (scope === "checked-collections" && selectedCollections.length > 0) {
      const base =
        selectedCollections.length === 1
          ? selectedCollections[0]?.title || "category-export"
          : siteTitle || "multi-category-export";
      setFolderPrompt({
        scope,
        defaultFolderName: sanitizeDownloadFolderName(base, "multi-category-export"),
        description: `Download ${selectedCollections.length} checked category/categories into this folder name.`,
      });
    }
  };

  const handleConfirmFolderPrompt = async ({
    folderName,
    saveDirectToFolder,
  }: FolderNameConfirmPayload) => {
    if (!folderPrompt) return;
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

    const activePrompt = folderPrompt;
    setFolderPrompt(null);

    if (activePrompt.scope === "selected") {
      await runArchiveExport(selectedProductSelections, "selected", folderName, pickedDir);
      return;
    }

    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExporting(true);
    setProgress({
      product: 0,
      productCount: 1,
      asset: 0,
      assetCount: 0,
      label: `Indexing ${folderName}/`,
      phase: "products",
      filesDownloaded: 0,
      filesTotal: 0,
      filesSkipped: 0,
      bytesDownloaded: 0,
    });

    try {
      if (activePrompt.scope === "collection" && activeCollection) {
        let allItems = [...products];
        if (hasMore) {
          allItems = await gatherAllCollectionProducts(activeCollection, controller.signal);
          setProducts(allItems);
          setHasMore(false);
        }
        await runArchiveExport(
          [{ collection: activeCollection, products: allItems }],
          "collection",
          folderName,
          pickedDir,
        );
      } else if (activePrompt.scope === "checked-collections") {
        const selections: UniversalCollectionProductSelection[] = [];
        for (const col of selectedCollections) {
          const allItems = await gatherAllCollectionProducts(col, controller.signal);
          if (allItems.length > 0) selections.push({ collection: col, products: allItems });
        }
        await runArchiveExport(selections, "collection", folderName, pickedDir);
      }
    } catch (cause) {
      if (!controller.signal.aborted && !isAbortError(cause)) {
        setError(cause instanceof Error ? cause.message : "Export failed.");
      }
      setExporting(false);
      setProgress(null);
    }
  };

  const progressPctValue = progress?.percent ?? 0;
  const progressPercent = `${progressPctValue}%`;
  const previewNotes: string[] = [];
  const videoLinkCount = previewProduct?.detail?.videoLinks?.length ?? 0;
  const leftOutCount = previewProduct?.detail?.leftOutImages?.length ?? 0;
  if (previewProduct?.detail && previewProduct.detail.images.length === 0) {
    previewNotes.push("No photo on this page could be matched to this product.");
  }
  if (videoLinkCount > 0) {
    previewNotes.push(
      `${videoLinkCount} video${videoLinkCount === 1 ? " plays" : "s play"} only on another website, so the download saves the link.`,
    );
  }
  if (leftOutCount > 0) {
    previewNotes.push(
      `${leftOutCount} other picture${leftOutCount === 1 ? "" : "s"} on this page left out: menus, banners or other products.`,
    );
  }
  const dockProgress = exporting && (
    <div className="export-progress" role="status" aria-live="polite">
      <LoaderCircle className="animate-spin" />
      <div className="export-progress-copy">
        <span>{progress?.label ?? "Preparing download…"}</span>
        <span>{formatProgressDetails(progress)}</span>
      </div>
      <span>{progressPercent}</span>
    </div>
  );
  const expectedCollectionTotal = activeCollection
    ? Math.max(activeCollection.products_count, products.length)
    : 0;
  const loadedRatio =
    expectedCollectionTotal > 0 ? Math.round((products.length / expectedCollectionTotal) * 100) : 0;

  return (
    <AppShell
      activeSection="non-shopify"
      breadcrumbGroup="Overview"
      breadcrumbPage="Non-Shopify Catalog"
      statusText={`${engineLabel} · ${collections.length} categories`}
    >
      <div className="dashboard-page">
        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-label">
              <span className="kpi-dot kpi-dot-slate" />
              <span>Total Categories</span>
            </div>
            <div className="kpi-value">{collections.length}</div>
            <div className="kpi-bar">
              <span style={{ width: collections.length > 0 ? "100%" : "0%" }} />
            </div>
            <div className="kpi-foot">
              {selectedCollectionHandles.size} checked · {engineLabel}
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span className="kpi-dot kpi-dot-green" />
              <span>Products Indexed</span>
            </div>
            <div className="kpi-value kpi-value-green">{products.length}</div>
            <div className="kpi-bar kpi-bar-green">
              <span style={{ width: `${loadedRatio}%` }} />
            </div>
            <div className="kpi-foot">
              {activeCollection
                ? `${loadedRatio}% of ${activeCollection.title}`
                : "Select a category"}
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span className="kpi-dot kpi-dot-blue" />
              <span>Selected Queue</span>
            </div>
            <div className="kpi-value kpi-value-blue">{selectedProductsCount}</div>
            <div className="kpi-bar kpi-bar-blue">
              <span style={{ width: selectedProductsCount > 0 ? "100%" : "0%" }} />
            </div>
            <div className="kpi-foot">{selectedProductSelections.length} category(ies) queued</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span className={`kpi-dot ${exporting ? "kpi-dot-amber" : "kpi-dot-green"}`} />
              <span>{exporting ? "Download Progress" : "Pending Files"}</span>
            </div>
            <div className={`kpi-value ${exporting ? "kpi-value-amber" : ""}`}>
              {exporting ? progressPercent : (progress?.filesPending ?? 0)}
            </div>
            <div className={`kpi-bar ${exporting ? "kpi-bar-amber" : "kpi-bar-green"}`}>
              <span style={{ width: exporting ? progressPercent : "0%" }} />
            </div>
            <div className="kpi-foot">
              {exporting
                ? `${progress?.filesDownloaded ?? 0} done · ${progress?.filesPending ?? 0} pending`
                : `${recentJobs.length} completed export jobs`}
            </div>
          </div>
        </div>

        {exporting && progress && (
          <section className="saas-card live-progress-card" role="status" aria-live="polite">
            <div className="live-progress-head">
              <div>
                <strong>
                  <LoaderCircle className="animate-spin" aria-hidden="true" /> {progress.label}
                </strong>
                <span>{formatProgressDetails(progress)}</span>
              </div>
              <div className="live-progress-right">
                <span className="live-progress-pct">{progressPercent}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => exportAbortRef.current?.abort()}
                >
                  <X /> Cancel
                </Button>
              </div>
            </div>
            <div className="live-progress-track">
              <div className="live-progress-fill" style={{ width: progressPercent }} />
            </div>
          </section>
        )}

        <main className="workspace saas-workspace-grid">
          <aside className="collection-sidebar saas-card">
            <div className="sidebar-heading">
              <div>
                <div className="eyebrow">NON-SHOPIFY STOREFRONT</div>
                <h1>Categories</h1>
              </div>
              <Badge variant="outline" className="count-badge">
                {collections.length}
              </Badge>
            </div>

            <form
              className="store-form"
              onSubmit={(event) => {
                event.preventDefault();
                void loadWebsiteCatalog(urlInput);
              }}
            >
              <label htmlFor="non-shopify-url">WEBSITE OR CATEGORY URL</label>
              <div className="store-input-row">
                <Input
                  id="non-shopify-url"
                  value={urlInput}
                  onChange={(event) => setUrlInput(event.target.value)}
                  placeholder="https://vibhini.com/ or any site URL"
                />
                <Button
                  type="submit"
                  variant="outline"
                  size="icon"
                  aria-label="Scan non-Shopify site"
                  title="Scan website dynamically"
                  disabled={loadingCollections}
                >
                  {loadingCollections ? <LoaderCircle className="animate-spin" /> : <ArrowRight />}
                </Button>
              </div>
            </form>

            <div className="sidebar-search">
              <Search aria-hidden="true" />
              <Input
                value={collectionSearch}
                onChange={(event) => setCollectionSearch(event.target.value)}
                placeholder="Search categories…"
                aria-label="Find a category"
              />
              {collectionSearch && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Clear category search"
                  onClick={() => setCollectionSearch("")}
                >
                  <X />
                </Button>
              )}
            </div>

            <div className="collection-selection-toolbar">
              <span>{selectedCollectionHandles.size} selected</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={toggleVisibleCollections}
                disabled={filteredCollections.length === 0}
              >
                {allVisibleCollectionsSelected ? "Clear all" : "Select all"}
              </Button>
            </div>

            <div className="collection-list" aria-label="Categories">
              {loadingCollections && collections.length === 0 ? (
                <div className="sidebar-loading">
                  <LoaderCircle className="animate-spin" /> Discovering site categories…
                </div>
              ) : filteredCollections.length === 0 ? (
                <div className="sidebar-empty">No matching categories</div>
              ) : (
                filteredCollections.map((collection, index) => (
                  <div
                    key={collection.id}
                    className={`collection-row ${activeCollection?.id === collection.id ? "is-active" : ""}`}
                  >
                    <label className="collection-select">
                      <input
                        type="checkbox"
                        aria-label={`Select category ${collection.title}`}
                        checked={selectedCollectionHandles.has(collection.handle)}
                        onChange={(event) =>
                          toggleCollection(collection.handle, event.target.checked)
                        }
                      />
                    </label>
                    <Button
                      type="button"
                      variant="ghost"
                      className="collection-row-main"
                      onClick={() => void openCollection(collection, siteOrigin)}
                    >
                      <span className="collection-thumbnail" aria-hidden="true">
                        {collection.image?.src ? (
                          <img src={collection.image.src} alt="" loading="lazy" />
                        ) : (
                          <Globe />
                        )}
                      </span>
                      <span className="collection-index">{String(index + 1).padStart(2, "0")}</span>
                      <span className="collection-copy">
                        <span className="collection-title">{collection.title}</span>
                        <span className="collection-count">
                          {collection.products_count > 0
                            ? `${collection.products_count} items`
                            : collection.source}
                        </span>
                      </span>
                      {activeCollection?.id === collection.id && (
                        <ArrowRight className="row-arrow" />
                      )}
                    </Button>
                  </div>
                ))
              )}
            </div>

            <div className="sidebar-footer">
              <ShieldCheck aria-hidden="true" /> Universal Schema, Sitemap &amp; WooCommerce
            </div>
          </aside>

          <section className="catalog-area">
            {error && (
              <div className="message message-error" role="alert">
                <span>{error}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Dismiss error"
                  onClick={() => setError("")}
                >
                  <X />
                </Button>
              </div>
            )}
            {exportIssues && (exportIssues.count > 0 || exportIssues.messages.length > 0) && (
              <div className="message message-error export-issues" role="alert">
                <div>
                  <strong>
                    {exportIssues.count} item{exportIssues.count === 1 ? "" : "s"} could not be
                    added
                  </strong>
                  {exportIssues.messages.length > 0 && (
                    <ul>
                      {exportIssues.messages.map((msg, idx) => (
                        <li key={`${idx}-${msg}`}>{msg}</li>
                      ))}
                    </ul>
                  )}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Dismiss export issues"
                  onClick={() => setExportIssues(null)}
                >
                  <X />
                </Button>
              </div>
            )}
            {notice && (
              <div className="message message-success" role="status">
                <Check aria-hidden="true" /> <span>{notice}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Dismiss message"
                  onClick={() => setNotice("")}
                >
                  <X />
                </Button>
              </div>
            )}

            {activeCollection ? (
              <>
                <div className="breadcrumb-line">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="back-to-collections"
                    onClick={() => {
                      productsAbortRef.current?.abort();
                      setActiveCollection(null);
                      setProducts([]);
                    }}
                  >
                    <ArrowLeft /> Categories
                  </Button>
                  <span className="crumb-slash">/</span>
                  <span>{activeCollection.title}</span>
                </div>

                <section className="collection-cover saas-card">
                  {activeCollection.image?.src ? (
                    <img src={activeCollection.image.src} alt={activeCollection.title} />
                  ) : (
                    <div className="cover-placeholder">
                      <Globe aria-hidden="true" />
                    </div>
                  )}
                  <div className="cover-shade" />
                  <div className="cover-content">
                    <span className="cover-kicker">
                      <Sparkles aria-hidden="true" /> {engineLabel.toUpperCase()}
                    </span>
                    <h2>{activeCollection.title}</h2>
                    <p>
                      {activeCollection.products_count > 0
                        ? `${activeCollection.products_count} pieces`
                        : `${products.length} discovered`}{" "}
                      <span>·</span> {siteOrigin.replace(/^https?:\/\//, "")}
                    </p>
                  </div>
                  <div className="cover-stamp">
                    MEDIA
                    <br />
                    ARCHIVE
                  </div>
                </section>

                <div className="catalog-toolbar">
                  <div className="toolbar-title">
                    <div className="eyebrow">PRODUCTS ({filteredProducts.length} SHOWN)</div>
                    <h2>
                      {products.length}
                      {activeCollection.products_count > products.length ? (
                        <span> / {activeCollection.products_count}</span>
                      ) : null}
                    </h2>
                  </div>
                  <div className="toolbar-actions">
                    <div className="product-search">
                      <Search aria-hidden="true" />
                      <Input
                        aria-label="Search non-Shopify products"
                        placeholder="Search title, slug or URL…"
                        value={productSearch}
                        onChange={(event) => setProductSearch(event.target.value)}
                      />
                      {productSearch && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="Clear product search"
                          onClick={() => setProductSearch("")}
                        >
                          <X />
                        </Button>
                      )}
                    </div>
                    <div className="clean-chips">
                      {(
                        [
                          { id: "all", label: "All" },
                          { id: "selected", label: "Selected" },
                        ] as const
                      ).map((chip) => (
                        <button
                          key={chip.id}
                          type="button"
                          className={productFilterChip === chip.id ? "is-selected" : ""}
                          onClick={() => setProductFilterChip(chip.id)}
                        >
                          {chip.label}
                        </button>
                      ))}
                    </div>
                    {hasMore && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void indexRemainingPages()}
                        disabled={indexingCollection || loadingProducts}
                      >
                        {indexingCollection ? (
                          <LoaderCircle className="animate-spin" />
                        ) : (
                          <Database />
                        )}
                        {indexingCollection ? "Indexing…" : "Index all"}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="select-all-button"
                      onClick={toggleVisibleProducts}
                      disabled={filteredProducts.length === 0}
                    >
                      {allVisibleSelected ? <CheckCheck /> : <Check />}{" "}
                      {allVisibleSelected ? "Clear" : "Select page"}
                    </Button>
                  </div>
                </div>

                {loadingProducts && products.length === 0 ? (
                  <div className="product-loading">
                    <LoaderCircle className="animate-spin" />
                    <span>Scanning category page &amp; product links…</span>
                  </div>
                ) : filteredProducts.length === 0 ? (
                  <div className="product-empty saas-card">
                    <Globe aria-hidden="true" />
                    <h3>{products.length ? "No products match" : "No listed products"}</h3>
                    <p>
                      {products.length
                        ? "Try a different search filter or index more pages."
                        : "No public product links were detected inside this category."}
                    </p>
                  </div>
                ) : (
                  <div className="product-grid">
                    {filteredProducts.map((product, index) => {
                      const checked = selectedProductIds.has(product.id);
                      const thumb = product.images[0]?.src;
                      return (
                        <article
                          key={product.id}
                          className={`product-card saas-card ${checked ? "is-selected" : ""}`}
                        >
                          <button
                            type="button"
                            className="product-image-button"
                            onClick={() => toggleProduct(product)}
                            aria-label={`${checked ? "Deselect" : "Select"} ${product.title}`}
                          >
                            {thumb ? (
                              <img
                                src={thumb}
                                alt={product.title}
                                loading={index > 5 ? "lazy" : "eager"}
                              />
                            ) : (
                              <span className="product-no-image">
                                <ImageIcon aria-hidden="true" />
                              </span>
                            )}
                            <span className={`product-check ${checked ? "checked" : ""}`}>
                              {checked && <Check aria-hidden="true" />}
                            </span>
                            {product.priceText && (
                              <span className="product-image-count">{product.priceText}</span>
                            )}
                          </button>
                          <div className="product-card-info">
                            <div className="product-card-meta-row">
                              <span className="product-vendor">{product.vendor || siteTitle}</span>
                            </div>
                            <h3>{product.title}</h3>
                            <span className="product-handle">/{product.handle}</span>
                            <div className="product-card-mini-actions">
                              <button
                                type="button"
                                className="product-inspect-link"
                                onClick={() => void openProductPreview(product)}
                              >
                                <Eye aria-hidden="true" /> Preview
                              </button>
                              {thumb && (
                                <>
                                  <Link
                                    to="/inspect"
                                    search={{ url: thumb }}
                                    className="product-inspect-link"
                                  >
                                    <ScanSearch aria-hidden="true" /> Inspect
                                  </Link>
                                  <Link
                                    to="/rank-studio"
                                    search={{ url: thumb }}
                                    className="product-inspect-link"
                                  >
                                    <Flame aria-hidden="true" /> Rank
                                  </Link>
                                </>
                              )}
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}

                {hasMore && productSearch && (
                  <div className="load-more-row">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void loadMore(true)}
                      disabled={loadingProducts}
                    >
                      {loadingProducts ? <LoaderCircle className="animate-spin" /> : null}
                      Load next page ({UNIVERSAL_PAGE_SIZE}/page)
                    </Button>
                  </div>
                )}

                {hasMore && !productSearch && (
                  <div
                    ref={productsLoadSentinelRef}
                    className="products-load-sentinel"
                    aria-live="polite"
                  >
                    {loadingProducts && (
                      <>
                        <LoaderCircle className="animate-spin" aria-hidden="true" />
                        <span>Loading more products…</span>
                      </>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="empty-library saas-card">
                <div className="empty-orbit">
                  <Gem aria-hidden="true" />
                </div>
                <div className="eyebrow">UNIVERSAL STOREFRONT SCRAPER</div>
                <h2>
                  Any jewelry or e-commerce site,
                  <br />
                  organized like Shopify.
                </h2>
                <p>
                  Enter any public non-Shopify URL (like <code>vibhini.com</code> or WooCommerce /
                  custom catalogs) on the left to extract categories, high-res photos &amp; videos.
                </p>
              </div>
            )}

            <section className="saas-card recent-jobs-card" id="jobs">
              <div className="saas-card-head">
                <div>
                  <h2>Recent export jobs</h2>
                  <p>Live history of ZIP downloads, tree scrubs &amp; A–Z PDF reports</p>
                </div>
                {recentJobs.length > 0 && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => clearExportJobs()}>
                    <Trash2 /> Clear jobs
                  </Button>
                )}
              </div>
              {recentJobs.length === 0 ? (
                <p className="inspector-history-empty">No recent export jobs recorded yet.</p>
              ) : (
                <div className="saas-table-wrap">
                  <table className="saas-table">
                    <thead>
                      <tr>
                        <th>Action</th>
                        <th>Target</th>
                        <th>Status</th>
                        <th>Done / failed / total</th>
                        <th>Size</th>
                        <th>Created</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentJobs.slice(0, 8).map((job) => (
                        <tr key={job.id}>
                          <td>{job.action}</td>
                          <td>{job.target}</td>
                          <td>
                            <span className={`status-badge status-${job.status}`}>
                              {job.status}
                            </span>
                          </td>
                          <td>
                            {job.done} / {job.failed} / {job.total}
                          </td>
                          <td>{job.bytesLabel ?? "—"}</td>
                          <td>{new Date(job.createdAt).toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </section>
        </main>
      </div>

      {previewProduct && (
        <div
          className="preview-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${previewProduct.summary.title}`}
          onClick={closeProductPreview}
        >
          <div className="preview-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="preview-modal-head">
              <div>
                <div className="eyebrow">
                  {previewProduct.detail?.type || previewProduct.summary.vendor || "PRODUCT"}
                </div>
                <h2>{previewProduct.detail?.title || previewProduct.summary.title}</h2>
              </div>
              <div className="preview-modal-actions">
                <a
                  href={previewProduct.summary.url}
                  target="_blank"
                  rel="noreferrer"
                  className="product-inspect-link"
                >
                  <ExternalLink aria-hidden="true" /> Open Page
                </a>
                {previewProduct.detail?.images[0]?.url && (
                  <>
                    <Link
                      to="/rank-studio"
                      search={{ url: previewProduct.detail.images[0].url }}
                      className="product-inspect-link"
                    >
                      <Flame aria-hidden="true" /> Rank &amp; Viral Kit
                    </Link>
                    <Link
                      to="/inspect"
                      search={{ url: previewProduct.detail.images[0].url }}
                      className="product-inspect-link"
                    >
                      <ScanSearch aria-hidden="true" /> Inspect A–Z Details
                    </Link>
                  </>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Close preview"
                  onClick={closeProductPreview}
                >
                  <X />
                </Button>
              </div>
            </div>

            {previewProduct.loading ? (
              <div className="product-loading">
                <LoaderCircle className="animate-spin" />
                <span>
                  {previewProduct.waiting ??
                    "Extracting all high-res images & videos from product page…"}
                </span>
              </div>
            ) : previewProduct.error ? (
              <div className="inspector-error" role="alert">
                <p>{previewProduct.error}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void openProductPreview(previewProduct.summary)}
                >
                  <RefreshCw /> Try again
                </Button>
              </div>
            ) : previewProduct.detail ? (
              <div className="preview-media-grid">
                {getUniversalProductAssets(previewProduct.detail, false).map((asset) =>
                  asset.kind === "video" ? (
                    <div key={asset.url} className="preview-media-item">
                      <video controls preload="metadata" src={asset.url} />
                      <span>{asset.label}</span>
                    </div>
                  ) : (
                    <div key={asset.url} className="preview-media-item">
                      <img src={asset.url} alt={previewProduct.summary.title} loading="lazy" />
                      <span>{asset.label}</span>
                    </div>
                  ),
                )}
                {previewNotes.map((note) => (
                  <p key={note} className="preview-media-note">
                    {note}
                  </p>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      )}

      {selectedProductsCount > 0 && (
        <div className="download-dock">
          <div className="dock-selection">
            <span className="dock-check">
              <Check aria-hidden="true" />
            </span>
            <strong>{selectedProductsCount}</strong> item
            {selectedProductsCount === 1 ? "" : "s"} selected
          </div>
          {bulkSelectionStatus && !exporting && (
            <span className="bulk-selection-status" role="status">
              {bulkSelectionStatus}
            </span>
          )}
          {dockProgress}
          <div className="dock-actions">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void selectAllProductsFromCollections()}
              disabled={exporting || selectingAllProducts || productSelectionTargets.length === 0}
            >
              {selectingAllProducts ? <LoaderCircle className="animate-spin" /> : <CheckCheck />}
              {selectingAllProducts ? "Selecting…" : "Select all products"}
            </Button>
            <CleanExportControl
              options={cleanOptions}
              onChange={updateCleanOptions}
              disabled={exporting}
            />
            {exporting ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => exportAbortRef.current?.abort()}
              >
                <X /> Cancel
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setSelectedProductsByCollection(new Map())}
              >
                Clear
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="download-current"
              onClick={() => requestDownload("selected")}
              disabled={exporting}
            >
              {exporting ? <LoaderCircle className="animate-spin" /> : <ArrowDownToLine />} Download
              selected
            </Button>
            <Button
              type="button"
              size="sm"
              className="download-collection"
              onClick={() => requestDownload("collection")}
              disabled={exporting || products.length === 0}
            >
              {exporting ? <LoaderCircle className="animate-spin" /> : <ArrowDownToLine />} Download
              category
            </Button>
          </div>
        </div>
      )}

      {selectedProductsCount === 0 &&
        ((activeCollection && products.length > 0) || selectedCollections.length > 0) && (
          <div className="download-nudge">
            {exporting ? (
              dockProgress
            ) : isCleanModeActive(cleanOptions) ? (
              <span>
                <ShieldCheck aria-hidden="true" />{" "}
                {(cleanOptions.imageNamePrefix !== undefined
                  ? cleanOptions.imageNamePrefix.trim() || "Dynamic"
                  : cleanOptions.brandName?.trim() || "Brand") + " "}
                Clean A–Z · {(cleanOptions.outputFormat ?? "original").toUpperCase()}
                {cleanOptions.maxDimension ? ` ≤${cleanOptions.maxDimension}px` : ""}
              </span>
            ) : (
              <span>
                <Video aria-hidden="true" /> High-res product photos &amp; videos
              </span>
            )}
            {bulkSelectionStatus && (
              <span className="bulk-selection-status" role="status">
                {bulkSelectionStatus}
              </span>
            )}
            <div className="dock-actions">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void selectAllProductsFromCollections()}
                disabled={exporting || selectingAllProducts || productSelectionTargets.length === 0}
              >
                {selectingAllProducts ? <LoaderCircle className="animate-spin" /> : <CheckCheck />}
                {selectingAllProducts ? "Selecting…" : "Select all products"}
              </Button>
              <CleanExportControl
                options={cleanOptions}
                onChange={updateCleanOptions}
                disabled={exporting}
              />
              {activeCollection && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="download-current"
                  onClick={() => requestDownload("collection")}
                  disabled={exporting}
                >
                  <ArrowDownToLine /> Download category
                </Button>
              )}
              {selectedCollections.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  className="download-collection"
                  onClick={() => requestDownload("checked-collections")}
                  disabled={exporting || selectingAllProducts}
                >
                  <ArrowDownToLine /> Download {selectedCollections.length} categor
                  {selectedCollections.length === 1 ? "y" : "ies"}
                </Button>
              )}
            </div>
          </div>
        )}

      <FolderNameModal
        open={Boolean(folderPrompt)}
        defaultFolderName={folderPrompt?.defaultFolderName ?? "non-shopify-export"}
        description={folderPrompt?.description ?? "Enter a folder name before download starts."}
        confirmLabel="Start Download"
        onConfirm={(payload) => void handleConfirmFolderPrompt(payload)}
        onCancel={() => setFolderPrompt(null)}
      />
    </AppShell>
  );
}
