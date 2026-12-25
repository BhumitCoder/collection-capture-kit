import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
  CircleHelp,
  Flame,
  FolderArchive,
  FolderTree,
  Gem,
  Globe,
  KeyRound,
  LayoutDashboard,
  LockKeyhole,
  LogOut,
  Menu,
  ScanSearch,
  ShieldCheck,
  Video,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  hasCustomVaultPin,
  resetVaultPinToDefault,
  triggerVaultLock,
  updateVaultPin,
} from "@/lib/vault-auth";

export type AppSectionId = "catalog" | "non-shopify" | "inspect" | "folder-clean" | "rank-studio";

type AppShellProps = {
  activeSection: AppSectionId;
  breadcrumbGroup: string;
  breadcrumbPage: string;
  statusText?: string;
  children: ReactNode;
};

export function AppShell({
  activeSection,
  breadcrumbGroup,
  breadcrumbPage,
  statusText = "Browser-local engine",
  children,
}: AppShellProps) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [currentPin, setCurrentPin] = useState("");
  const [nextPin, setNextPin] = useState("");
  const [pinMessage, setPinMessage] = useState("");
  const [pinError, setPinError] = useState("");
  const [customPinActive, setCustomPinActive] = useState(false);

  useEffect(() => {
    setCustomPinActive(hasCustomVaultPin());
  }, []);

  const handlePinUpdate = (event: FormEvent) => {
    event.preventDefault();
    setPinError("");
    setPinMessage("");
    try {
      updateVaultPin(currentPin, nextPin);
      setCurrentPin("");
      setNextPin("");
      setCustomPinActive(true);
      setPinMessage("Access PIN updated successfully.");
    } catch (cause) {
      setPinError(cause instanceof Error ? cause.message : "Could not update PIN.");
    }
  };

  return (
    <div className="saas-shell">
      {mobileNavOpen && (
        <div
          className="saas-sidebar-backdrop"
          aria-hidden="true"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      <aside
        className={`saas-sidebar ${mobileNavOpen ? "is-open" : ""}`}
        aria-label="Main navigation"
      >
        <div className="saas-sidebar-brand">
          <Link to="/" className="saas-brand-link" onClick={() => setMobileNavOpen(false)}>
            <span className="saas-brand-mark">
              <Gem aria-hidden="true" />
            </span>
            <span>
              <strong>Studio Vault</strong>
              <small>Media &amp; Forensic Portal</small>
            </span>
          </Link>
          <button
            type="button"
            className="saas-mobile-close"
            aria-label="Close navigation"
            onClick={() => setMobileNavOpen(false)}
          >
            <X aria-hidden="true" />
          </button>
        </div>

        <nav className="saas-nav-groups" aria-label="Workspace sections">
          <div className="saas-nav-group">
            <span className="saas-nav-heading">Overview</span>
            <Link
              to="/"
              className={`saas-nav-item ${activeSection === "catalog" ? "is-active" : ""}`}
              aria-current={activeSection === "catalog" ? "page" : undefined}
              onClick={() => setMobileNavOpen(false)}
            >
              <LayoutDashboard aria-hidden="true" />
              <span>Shopify Catalog</span>
            </Link>
            <Link
              to="/non-shopify"
              className={`saas-nav-item ${activeSection === "non-shopify" ? "is-active" : ""}`}
              aria-current={activeSection === "non-shopify" ? "page" : undefined}
              onClick={() => setMobileNavOpen(false)}
            >
              <Globe aria-hidden="true" />
              <span>Non-Shopify Catalog</span>
            </Link>
          </div>

          <div className="saas-nav-group">
            <span className="saas-nav-heading">Media &amp; Forensics</span>
            <Link
              to="/inspect"
              className={`saas-nav-item ${activeSection === "inspect" ? "is-active" : ""}`}
              aria-current={activeSection === "inspect" ? "page" : undefined}
              onClick={() => setMobileNavOpen(false)}
            >
              <ScanSearch aria-hidden="true" />
              <span>Image Details (A–Z)</span>
            </Link>
            <Link
              to="/folder-clean"
              className={`saas-nav-item ${activeSection === "folder-clean" ? "is-active" : ""}`}
              aria-current={activeSection === "folder-clean" ? "page" : undefined}
              onClick={() => setMobileNavOpen(false)}
            >
              <FolderTree aria-hidden="true" />
              <span>Folder Tree Cleaner</span>
            </Link>
            <Link
              to="/rank-studio"
              className={`saas-nav-item ${activeSection === "rank-studio" ? "is-active" : ""}`}
              aria-current={activeSection === "rank-studio" ? "page" : undefined}
              onClick={() => setMobileNavOpen(false)}
            >
              <Flame aria-hidden="true" />
              <span>Viral &amp; Rank Studio</span>
            </Link>
          </div>

          <div className="saas-nav-group">
            <span className="saas-nav-heading">Security &amp; Help</span>
            <Popover>
              <PopoverTrigger asChild>
                <button type="button" className="saas-nav-item">
                  <KeyRound aria-hidden="true" />
                  <span>Access PIN Settings</span>
                </button>
              </PopoverTrigger>
              <PopoverContent side="right" align="start" className="pin-settings-popover">
                <h3>Workspace Access PIN</h3>
                <p>
                  {customPinActive
                    ? "Custom PIN is active on this browser."
                    : "Default workspace PIN (9652) is active."}
                </p>
                <form className="pin-settings-form" onSubmit={handlePinUpdate}>
                  <Input
                    type="password"
                    inputMode="numeric"
                    placeholder="Current PIN"
                    aria-label="Current PIN"
                    value={currentPin}
                    onChange={(event) => setCurrentPin(event.target.value.replace(/\D/g, ""))}
                  />
                  <Input
                    type="password"
                    inputMode="numeric"
                    placeholder="New 4–8 digit PIN"
                    aria-label="New PIN"
                    value={nextPin}
                    onChange={(event) => setNextPin(event.target.value.replace(/\D/g, ""))}
                  />
                  {pinError && <p className="pin-settings-error">{pinError}</p>}
                  {pinMessage && <p className="pin-settings-success">{pinMessage}</p>}
                  <div className="pin-settings-actions">
                    <Button type="submit" size="sm" disabled={!currentPin || nextPin.length < 4}>
                      Save PIN
                    </Button>
                    {customPinActive && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          resetVaultPinToDefault();
                          setCustomPinActive(false);
                          setPinError("");
                          setPinMessage("Reset to default PIN (9652).");
                        }}
                      >
                        Reset default
                      </Button>
                    )}
                  </div>
                </form>
              </PopoverContent>
            </Popover>

            <Popover>
              <PopoverTrigger asChild>
                <button type="button" className="saas-nav-item">
                  <CircleHelp aria-hidden="true" />
                  <span>How Studio Vault Works</span>
                </button>
              </PopoverTrigger>
              <PopoverContent side="right" align="start" className="help-popover">
                <h3>How Studio Vault works</h3>
                <ul>
                  <li>
                    <FolderArchive aria-hidden="true" />
                    <span>
                      <strong>Dynamic Naming &amp; Clean A–Z:</strong> Customize your image starting
                      prefix dynamically, strip EXIF/XMP/IPTC/GPS/history, and export organized
                      Shopify ZIPs.
                    </span>
                  </li>
                  <li>
                    <FolderTree aria-hidden="true" />
                    <span>
                      <strong>Folder Tree Cleaner:</strong> Upload any nested local folder tree or
                      ZIP to wipe all history/metadata while keeping the exact folder structure.
                    </span>
                  </li>
                  <li>
                    <Video aria-hidden="true" />
                    <span>
                      <strong>A–Z PDF Audits &amp; HD Video:</strong> Inspect full metadata, editing
                      timelines, and export multi-page PDF reports locally.
                    </span>
                  </li>
                  <li>
                    <LockKeyhole aria-hidden="true" />
                    <span>
                      <strong>100% Browser-Local Scrubbing:</strong> Uploaded files never leave your
                      device.
                    </span>
                  </li>
                </ul>
              </PopoverContent>
            </Popover>
          </div>
        </nav>

        <div className="saas-sidebar-footer">
          <ShieldCheck aria-hidden="true" />
          <span>Local-first · SSRF safe</span>
        </div>
      </aside>

      <div className="saas-main-wrap">
        <header className="saas-topbar">
          <div className="saas-topbar-left">
            <button
              type="button"
              className="saas-mobile-menu-btn"
              aria-label="Open navigation menu"
              onClick={() => setMobileNavOpen(true)}
            >
              <Menu aria-hidden="true" />
            </button>
            <div className="saas-breadcrumb" aria-label="Breadcrumb">
              <span>{breadcrumbGroup}</span>
              <span className="saas-breadcrumb-sep">&rsaquo;</span>
              <strong>{breadcrumbPage}</strong>
            </div>
          </div>

          <div className="saas-topbar-right">
            <span className="saas-live-pill">
              <span className="saas-live-dot" aria-hidden="true" />
              <span>Live</span>
              <span className="saas-live-sub">· {statusText}</span>
            </span>

            <Link
              to={activeSection === "rank-studio" ? "/folder-clean" : "/rank-studio"}
              className="saas-accent-pill"
            >
              {activeSection === "rank-studio" ? (
                <FolderTree aria-hidden="true" />
              ) : (
                <Flame aria-hidden="true" />
              )}
              <span>
                {activeSection === "rank-studio" ? "Tree Cleaner" : "Rank & Viral Studio"}
              </span>
            </Link>

            <div className="saas-user-chip">
              <span className="saas-user-avatar">SV</span>
              <span className="saas-user-name">Vault Admin</span>
              <span className="saas-role-badge">admin</span>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="saas-logout-btn"
              onClick={triggerVaultLock}
            >
              <LogOut aria-hidden="true" />
              <span>Log out</span>
            </Button>
          </div>
        </header>

        <div className="saas-content">{children}</div>
      </div>
    </div>
  );
}
