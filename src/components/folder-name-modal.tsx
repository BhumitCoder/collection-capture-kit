import { useEffect, useState } from "react";
import { ArrowDownToLine, FolderInput, FolderPlus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supportsLocalDirectoryPicker } from "@/lib/folder-download";
import { sanitizeDownloadFolderName } from "@/lib/shopify-storefront";

export type FolderNameConfirmPayload = {
  folderName: string;
  saveDirectToFolder: boolean;
};

type FolderNameModalProps = {
  open: boolean;
  defaultFolderName: string;
  description: string;
  confirmLabel?: string;
  onConfirm: (payload: FolderNameConfirmPayload) => void;
  onCancel: () => void;
};

export function FolderNameModal({
  open,
  defaultFolderName,
  description,
  confirmLabel = "Start Download",
  onConfirm,
  onCancel,
}: FolderNameModalProps) {
  const [value, setValue] = useState(defaultFolderName);
  const [error, setError] = useState("");
  const canPickFolder = supportsLocalDirectoryPicker();

  useEffect(() => {
    if (open) {
      setValue(defaultFolderName);
      setError("");
    }
  }, [defaultFolderName, open]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onCancel, open]);

  if (!open) return null;

  const trimmed = value.trim();
  const safeFolder = trimmed ? sanitizeDownloadFolderName(trimmed, "studio-export") : "";

  const submitWithMode = (saveDirectToFolder: boolean) => {
    if (!trimmed) {
      setError("Enter a folder name before starting the download.");
      return;
    }
    onConfirm({
      folderName: sanitizeDownloadFolderName(trimmed, "studio-export"),
      saveDirectToFolder,
    });
  };

  return (
    <div
      className="preview-modal-backdrop folder-name-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="folder-name-modal-title"
      onClick={onCancel}
    >
      <div className="folder-name-modal-card" onClick={(event) => event.stopPropagation()}>
        <div className="folder-name-modal-head">
          <div>
            <div className="eyebrow">BEFORE DOWNLOAD STARTS</div>
            <h2 id="folder-name-modal-title">
              <FolderPlus aria-hidden="true" /> Set Download Folder Name
            </h2>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="Close" onClick={onCancel}>
            <X />
          </Button>
        </div>

        <p className="folder-name-modal-desc">{description}</p>

        <form
          className="folder-name-modal-form"
          onSubmit={(event) => {
            event.preventDefault();
            submitWithMode(false);
          }}
        >
          <label htmlFor="download-folder-name-input">FOLDER NAME</label>
          <Input
            id="download-folder-name-input"
            aria-label="Download folder name"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              if (error) setError("");
            }}
            placeholder="e.g. engagement-rings-2026"
            autoFocus
          />
          {error && (
            <p className="folder-name-modal-error" role="alert">
              {error}
            </p>
          )}
          {safeFolder && (
            <div className="folder-name-modal-preview">
              <span>
                Folder inside export: <code>{safeFolder}/</code>
              </span>
              <span>
                Archive filename: <code>{safeFolder}.zip</code> (auto-splits into{" "}
                <code>{safeFolder}-part-01.zip</code>… if over 550 MB)
              </span>
            </div>
          )}

          <div className="folder-name-modal-actions">
            <Button type="button" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            {canPickFolder && (
              <Button
                type="button"
                variant="outline"
                onClick={() => submitWithMode(true)}
                title="Pick a location on your computer and save directly into this named folder"
              >
                <FolderInput aria-hidden="true" /> Save directly to PC folder
              </Button>
            )}
            <Button type="submit">
              <ArrowDownToLine aria-hidden="true" /> {confirmLabel}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
