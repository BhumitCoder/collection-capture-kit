import { useState, type FormEvent } from "react";
import { Delete, Gem, KeyRound, LockKeyhole, ShieldCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getActiveVaultPin, unlockVaultSession, verifyVaultPin } from "@/lib/vault-auth";

type PinLoginProps = {
  onUnlock: () => void;
};

export function PinLogin({ onUnlock }: PinLoginProps) {
  const [pin, setPin] = useState("");
  const [rememberDevice, setRememberDevice] = useState(true);
  const [error, setError] = useState("");

  const maxLength = Math.max(4, getActiveVaultPin().length);

  const attemptUnlock = (candidate: string) => {
    if (verifyVaultPin(candidate)) {
      setError("");
      unlockVaultSession(rememberDevice);
      onUnlock();
      return true;
    }
    setError("Invalid access PIN. Please try again.");
    return false;
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    attemptUnlock(pin);
  };

  const pressDigit = (digit: string) => {
    setError("");
    if (pin.length >= maxLength) return;
    const next = `${pin}${digit}`;
    setPin(next);
    if (next.length === getActiveVaultPin().length && verifyVaultPin(next)) {
      unlockVaultSession(rememberDevice);
      onUnlock();
    }
  };

  const backspace = () => {
    setError("");
    setPin((curr) => curr.slice(0, -1));
  };

  return (
    <div className="pin-auth-screen">
      <div className="pin-auth-card" role="region" aria-label="Studio Vault PIN Access">
        <div className="pin-auth-brand">
          <span className="pin-auth-logo">
            <Gem aria-hidden="true" />
          </span>
          <div>
            <h1>Studio Vault</h1>
            <p>Media, Forensics &amp; Clean Export Portal</p>
          </div>
        </div>

        <div className="pin-auth-intro">
          <div className="pin-auth-badge">
            <LockKeyhole aria-hidden="true" />
            <span>Protected Workspace</span>
          </div>
          <h2>Enter Access PIN</h2>
          <p>
            Enter your workspace PIN to access Shopify collections, A–Z forensics, and cleaner
            tools.
          </p>
        </div>

        <form className="pin-auth-form" onSubmit={handleSubmit}>
          <div className="pin-dots" aria-hidden="true">
            {Array.from({ length: maxLength }).map((_, idx) => (
              <span key={idx} className={`pin-dot ${idx < pin.length ? "is-filled" : ""}`} />
            ))}
          </div>

          <label className="sr-only" htmlFor="vault-pin-input">
            Access PIN
          </label>
          <Input
            id="vault-pin-input"
            type="password"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={12}
            value={pin}
            onChange={(event) => {
              const cleaned = event.target.value.replace(/\D/g, "");
              setError("");
              setPin(cleaned);
            }}
            placeholder="Enter PIN (default 9652)"
            aria-label="Enter Access PIN"
            className="pin-text-input"
          />

          <div className="pin-keypad" aria-label="Numeric PIN pad">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((digit) => (
              <button
                key={digit}
                type="button"
                className="pin-key"
                onClick={() => pressDigit(digit)}
              >
                {digit}
              </button>
            ))}
            <button
              type="button"
              className="pin-key pin-key-muted"
              onClick={() => {
                setError("");
                setPin("");
              }}
            >
              Clear
            </button>
            <button type="button" className="pin-key" onClick={() => pressDigit("0")}>
              0
            </button>
            <button
              type="button"
              className="pin-key pin-key-muted"
              aria-label="Backspace"
              onClick={backspace}
            >
              <Delete aria-hidden="true" />
            </button>
          </div>

          {error && (
            <p className="pin-auth-error" role="alert">
              {error}
            </p>
          )}

          <label className="pin-remember-row">
            <input
              type="checkbox"
              checked={rememberDevice}
              onChange={(event) => setRememberDevice(event.target.checked)}
            />
            <span>Keep workspace unlocked on this browser</span>
          </label>

          <Button type="submit" className="pin-submit-btn" disabled={pin.length < 4}>
            <KeyRound aria-hidden="true" /> Unlock Studio Vault
          </Button>
        </form>

        <div className="pin-auth-footer">
          <ShieldCheck aria-hidden="true" />
          <span>Browser-local forensics &amp; SSRF-protected Shopify proxy</span>
        </div>
      </div>
    </div>
  );
}
