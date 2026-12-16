# Crowd Management System

Next.js frontend for Kloudspot’s crowd analytics staging APIs. Shows today’s occupancy, footfall, dwell, demographics, visitor entry/exit records, and live alerts for a selected venue.

The browser talks only to our own `/api` routes (BFF). Auth uses an httpOnly cookie; analytics are proxied to staging.

**Live Deployment:** [https://kloudspot-crowd-management-henna.vercel.app/](https://kloudspot-crowd-management-henna.vercel.app/)
**Source Repository:** [https://github.com/Prathu0510/kloudspot-crowd-management](https://github.com/Prathu0510/kloudspot-crowd-management)

## Quick start

```bash
pnpm install
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000).

| Script | Purpose |
|---|---|
| `pnpm dev` | Local development |
| `pnpm build` | Production build |
| `pnpm start` | Run the production build |

Optional:

```bash
NEXT_PUBLIC_CROWD_SOCKET_URL=https://hiring-dev.internal.kloudspot.com
```

## Test accounts

| Email | Password |
|---|---|
| `test@test.com` | `1234567890` |
| `dummy@example.com` | `1234567890` |

Both accounts see the same sites. Numbers differ by venue activity, not by account.

## What’s in the app

**Login** — email/password, show/hide password, clear errors. Sets `crowd_session` cookie.

**Overview (today)** — live occupancy, footfall, avg dwell (vs yesterday when available), occupancy and gender charts, recent alerts.

**Crowd Entries (today)** — paginated visitors, search on the filtered list, All / In venue / Exited. Switching a filter goes back to page 1.

Also: venue prefetch, retry on failed loads, Live/Offline + last updated in the top bar. No fake sample data after login.

## Alerts (simple)

Alerts come from Socket.IO (`alert` events), not from the REST analytics APIs. There is no “load old alerts” call — the list only fills while you are logged in and connected.

**When an alert shows**
- You are logged in and the top bar says **Live**
- Staging sends an `alert` for movement (usually entry/exit), with action, zone, site, severity
- The message is real content (not empty / ping / occupancy-only noise)

**When you may see nothing**
- Socket is **Offline**
- The venue is quiet (no entry/exit events right now) — empty list is normal
- Heartbeats or occupancy ticks arrive on the alert channel — those update **Live Occupancy**, not the alert list

**How the UI stays readable**
- Same alert (same text + zone + site) within a short window updates one card (`×N`) instead of flooding the list
- A sudden burst of many updates may show a short summary like “12 movement updates just now”
- Bell badge = unread since you last opened Alerts; it clears when you open the drawer

`live_occupancy` only changes the occupancy number. It does not create alert cards.

## Architecture

```
Browser (UI + SWR + Socket.IO)
  → Next.js /api (auth, sites, crowd)
      → https://hiring-dev.internal.kloudspot.com
  → Socket.IO (token from /api/auth/socket-token)
      alert, live_occupancy
```

- Cookie: httpOnly `crowd_session`
- Middleware guards protected `/api/*` (public: login, logout, session, health)
- Metrics use `siteId`, `fromUtc`, `toUtc` for today

### Upstream APIs

| Need | Upstream |
|---|---|
| Login | `POST /api/auth/login` |
| Sites | `GET /api/sites` |
| Occupancy | `POST /api/analytics/occupancy` |
| Footfall | `POST /api/analytics/footfall` |
| Dwell | `POST /api/analytics/dwell` |
| Demographics | `POST /api/analytics/demographics` |
| Entries | `POST /api/analytics/entry-exit` |
| Realtime | Socket.IO `alert`, `live_occupancy` |

## Layout

```
app/api/            BFF routes
app/globals.css
components/crowd-management-dashboard.tsx
lib/crowd-api.ts
lib/crowd-dashboard-data.ts
middleware.ts
```

## Notes for reviewers

1. Range is today only (no date picker).
2. Venue picker is in the top bar; overview and entries load separately.
3. “In venue” means no exit time yet.
4. Comparison % is today vs yesterday for the same metric.
5. Sim/user-create style endpoints return 403 for these test accounts and are not in the UI.



