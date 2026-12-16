export type ExportJobRecord = {
  id: string;
  action: string;
  target: string;
  status: "succeeded" | "partial" | "cancelled" | "failed";
  done: number;
  failed: number;
  total: number;
  bytesLabel?: string;
  createdAt: string;
};

const JOBS_STORAGE_KEY = "studio-vault-recent-jobs";
const JOBS_EVENT_NAME = "studio-vault:jobs-updated";
const MAX_JOBS = 20;

export function loadExportJobs(): ExportJobRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(JOBS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as ExportJobRecord[]) : [];
  } catch {
    return [];
  }
}

export function recordExportJob(job: Omit<ExportJobRecord, "id" | "createdAt">): ExportJobRecord {
  const entry: ExportJobRecord = {
    ...job,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: new Date().toISOString(),
  };
  if (typeof window !== "undefined") {
    try {
      const current = loadExportJobs();
      const next = [entry, ...current].slice(0, MAX_JOBS);
      window.localStorage.setItem(JOBS_STORAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent(JOBS_EVENT_NAME));
    } catch {
      // Ignore storage quota issues.
    }
  }
  return entry;
}

export function clearExportJobs(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(JOBS_STORAGE_KEY);
    window.dispatchEvent(new CustomEvent(JOBS_EVENT_NAME));
  } catch {
    // Ignore storage issues.
  }
}

export function subscribeExportJobs(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(JOBS_EVENT_NAME, listener);
  return () => window.removeEventListener(JOBS_EVENT_NAME, listener);
}
