# Driftwatch Community

A small, separate Node.js service for Driftwatch accounts, opt-in Walmart product sharing, public product search, and contributor rankings. It is not bundled into the Windows desktop executable; it runs as a hosted website/API and keeps shared data in its own SQLite database.

## Requirements

- Node.js **22.22 or newer**
- A Node-capable web host with a writable, persistent data directory
- HTTPS and a stable public site origin for production

This is not deployable to static-only hosting. The desktop monitor can remain local; the community server is the shared source of truth. No CAPTCHA is used. Registration and sign-in requests are rate-limited.

## Run locally

```sh
cd community
npm ci
npm test
npm start
```

Open `http://localhost:4173`. The first visitor can create an account. The SQLite file is created under `community/data/community.sqlite` by default. Set `DATA_DIR` to keep that file outside the source tree. The test suite includes API/security coverage and a JSDOM website-flow smoke test against a real local server; it does not replace real-browser layout, accessibility, or cross-browser checks.

## Hosting

Configure these environment variables in the Node host's application settings:

| Variable | Required | Example | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | production | `production` | Enables production checks and secure cookies. |
| `PUBLIC_ORIGIN` | yes in production | `https://community.example.com` | Exact HTTPS origin used for same-origin checks. |
| `PORT` | host-dependent | `3000` | Port supplied by the hosting provider. |
| `HOST` | no | `0.0.0.0` | Listen address; defaults to all interfaces. |
| `DATA_DIR` | recommended | `/var/lib/driftwatch-community` | Persistent writable folder for the SQLite database. |
| `DATABASE_PATH` | no | `/var/lib/driftwatch-community/community.sqlite` | Optional full database path. Overrides `DATA_DIR`. |
| `TRUST_PROXY` | only behind a trusted proxy | `1` | Trusts the rightmost `X-Forwarded-For` and `X-Forwarded-Proto` values. |

Start the app with `npm start` from this directory. Point the host's HTTPS reverse proxy at the Node process, and do not expose the Node listener directly when `TRUST_PROXY=1`. Enable that setting only when the final trusted proxy overwrites or appends the client address/protocol as the rightmost forwarded values; a client-supplied leftmost `X-Forwarded-For` value cannot then choose its rate-limit key. Without trusted proxy data, visitors behind one reverse proxy share a rate-limit bucket. Keep `DATA_DIR` on persistent storage in a directory owned by the service account, and include the database plus its SQLite WAL files in regular backups. Do not place the database inside a public static directory or a shared/world-writable folder. Use a single app instance unless the rate limiter and live-update hub are replaced with shared implementations; SQLite still coordinates database writes, but rate limits and server-sent events are per process. The live event stream is capped at 1,000 concurrent clients per process. Ensure the HTTPS proxy does not buffer `text/event-stream` responses and permits long-lived responses; the service sends a heartbeat every 15 seconds.

The service refuses to start in production unless `PUBLIC_ORIGIN` is an HTTPS origin. Session cookies are HttpOnly, SameSite=Lax, and Secure in production; the production cookie uses the `__Host-` prefix to prevent parent/sibling subdomains from planting a session cookie. On POSIX hosts, database files and SQLite sidecars are restricted to owner-only permissions, and the server uses a restrictive process umask. The app has no third-party runtime service or API key requirement.

## Account and sharing behavior

- Passwords are stored as salted `scrypt` hashes; the raw password is never persisted.
- “Remember me” creates a server-side session that expires after 30 days. A normal session expires after 12 hours. Signing out revokes that session.
- The website uses HttpOnly session cookies, same-origin checks, and CSRF tokens for account mutations. The Electron integration endpoint returns a bearer token only to the native client; store that token using the operating system's secure credential storage.
- Product sharing is **off by default**. A product is public only when its owner checks the share option. Public cards show product title, price, Walmart link, optional Walmart-hosted image, keywords, username, and last-check time. Arbitrary third-party image hosts are rejected to prevent hidden tracking pixels.
- The leaderboard is calculated on the server from active shared products and recorded server-side update events; the browser cannot submit a rank or score.
- The desktop sync API requires a successful complete snapshot. Missing items in a later complete snapshot are removed from the public listing. Failed or incomplete captures must not be sent as complete.
- Users can edit, unshare, or delete only their own products. Deleted listing events remain in account stats, while the listing itself is no longer public.

## Live updates

The website opens `GET /api/events` as a Server-Sent Events stream. After a product transaction commits, public listing changes notify connected visitors immediately; owner-only changes (including private drafts and account stats) notify only that account's active sessions. Events carry no product or account data—the page refetches through the existing public or authenticated API, coalescing bursts and preserving the current cards to avoid flicker. EventSource reconnects automatically and receives a resync instruction after reconnect, so a dropped connection does not leave stale results. Session-bound streams close on logout or expiry; there is no polling loop while the stream is healthy.

The stream is one-way and browser-native; product edits continue to use normal HTTPS requests. Reverse proxies must disable response buffering for `text/event-stream` and allow long-lived responses. The server sends a heartbeat every 15 seconds. The in-memory hub supports one process; multi-instance deployments need shared pub/sub so every instance's visitors see changes from every writer.

## API outline

- `GET /api/events` — server-sent live invalidations for public listings and the signed-in owner's account.
- `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `POST /api/auth/desktop/login` for the Electron main process (returns a bearer token)
- `GET /api/products?q=...`, `GET /api/leaderboard`, `GET /api/users/:username`
- `GET /api/me/stats`, `GET /api/me/products`
- `POST /api/products` to create a listing from the website
- `PATCH /api/products/:id`, `DELETE /api/products/:id`
- `POST /api/products/sync` to upsert a monitor's complete Walmart snapshot

All product writes require an authenticated account. Browser writes require same-origin requests and CSRF tokens; bearer-authenticated native requests do not use browser cookies.

## Current limits

This initial service has no email delivery, email verification, or password-reset flow; do not treat an account email as verified. Those require an SMTP/provider setup and should be added before opening registration to a large public audience. Accounts can keep up to **500 active products**, with at most **300 products per monitor snapshot**. The leaderboard currently ranks by active public product count, with update totals as a tie-breaker; it does not award points for refresh frequency. CAPTCHA is intentionally absent, so retain the server-side rate limits and consider adding email verification or an edge/WAF policy if abuse appears.
