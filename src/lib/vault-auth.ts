export const DEFAULT_VAULT_PIN =
  typeof import.meta !== "undefined" &&
  typeof import.meta.env?.["VITE_VAULT_PIN"] === "string" &&
  /^\d{4,12}$/.test(import.meta.env["VITE_VAULT_PIN"].trim())
    ? import.meta.env["VITE_VAULT_PIN"].trim()
    : "9652";

export const VAULT_SESSION_KEY = "studio-vault-unlocked";
const CUSTOM_PIN_STORAGE_KEY = "studio-vault-pin";

export function getActiveVaultPin(): string {
  if (typeof window === "undefined") return DEFAULT_VAULT_PIN;
  try {
    const custom = window.localStorage.getItem(CUSTOM_PIN_STORAGE_KEY);
    if (custom && /^\d{4,12}$/.test(custom)) return custom;
  } catch {
    // Fall back to configured default PIN.
  }
  return DEFAULT_VAULT_PIN;
}

export function hasCustomVaultPin(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const custom = window.localStorage.getItem(CUSTOM_PIN_STORAGE_KEY);
    return Boolean(custom && /^\d{4,12}$/.test(custom));
  } catch {
    return false;
  }
}

export function verifyVaultPin(candidate: string): boolean {
  return candidate.trim() === getActiveVaultPin();
}

export function updateVaultPin(currentPin: string, nextPin: string): void {
  if (!verifyVaultPin(currentPin)) {
    throw new Error("Current PIN is incorrect.");
  }
  const normalized = nextPin.trim();
  if (!/^\d{4,8}$/.test(normalized)) {
    throw new Error("New PIN must be 4 to 8 digits.");
  }
  if (typeof window !== "undefined") {
    window.localStorage.setItem(CUSTOM_PIN_STORAGE_KEY, normalized);
  }
}

export function resetVaultPinToDefault(): void {
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(CUSTOM_PIN_STORAGE_KEY);
  }
}

export function isVaultUnlocked(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return (
      window.sessionStorage.getItem(VAULT_SESSION_KEY) === "1" ||
      window.localStorage.getItem(VAULT_SESSION_KEY) === "1"
    );
  } catch {
    return false;
  }
}

export function unlockVaultSession(rememberDevice = true): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(VAULT_SESSION_KEY, "1");
    if (rememberDevice) {
      window.localStorage.setItem(VAULT_SESSION_KEY, "1");
    } else {
      window.localStorage.removeItem(VAULT_SESSION_KEY);
    }
  } catch {
    // Ignore storage unavailability.
  }
}

export function lockVaultSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(VAULT_SESSION_KEY);
    window.localStorage.removeItem(VAULT_SESSION_KEY);
  } catch {
    // Ignore storage unavailability.
  }
}

export function triggerVaultLock(): void {
  lockVaultSession();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("studio-vault:auth-changed"));
  }
}
