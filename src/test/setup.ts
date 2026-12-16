import "@testing-library/jest-dom/vitest";
import { beforeEach } from "vitest";

import { VAULT_SESSION_KEY } from "@/lib/vault-auth";

beforeEach(() => {
  if (typeof window !== "undefined") {
    window.sessionStorage.setItem(VAULT_SESSION_KEY, "1");
  }
});

Object.defineProperty(window, "scrollTo", {
  writable: true,
  value: () => {},
});

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
  }),
});
