# Studio Vault Engineering Guidelines

- Keep image inspection and metadata removal strictly local to the browser so source photos never leave the user's device or pass through any server.
- Keep local image auditing (`/inspect`) separate from storefront collection exports (`/`).
- Persist the selected storefront address in browser storage so refreshes stay on that store; use the configured default only when no valid address is saved.
- All server-side storefront and media proxy routes (`/api/shopify`, `/api/media`) must enforce HTTPS-only public host validation and SSRF protection.
- Keep Lovable's `build:dev` output in `dist/` while preserving the standard `build` output, so deployment checks pass without changing Vercel's build path.
