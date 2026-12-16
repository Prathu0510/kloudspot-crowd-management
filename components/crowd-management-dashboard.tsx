'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import useSWR, { preload, useSWRConfig } from 'swr'
import { io, type Socket } from 'socket.io-client'
import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Bell,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Home,
  LayoutGrid,
  MapPin,
  Menu,
  Minus,
  Power,
  Search,
  X,
} from 'lucide-react'
import {
  loadAllEntries,
  loadOverviewMetrics,
  type ChartPoint,
  type Comparison,
  type EntryPage,
  type OverviewMetrics,
} from '@/lib/crowd-dashboard-data'

type AlertPriority = 'High' | 'Medium' | 'Low'
type AlertItem = {
  id: string
  action: string
  zone: string
  site: string
  severity: string
  priority: AlertPriority
  time: string
  timestamp: number
  fingerprint: string
  repeatCount?: number
  isDigest?: boolean
}
type Site = { id: string; name: string }
type View = 'overview' | 'entries'

function formatAlertStamp(date = new Date()) {
  const month = date.toLocaleString('en-US', { month: 'long' })
  const day = String(date.getDate()).padStart(2, '0')
  const year = date.getFullYear()
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${month} ${day} ${year} ${hours}:${minutes}`
}

function normalizePriority(value?: string): AlertPriority {
  const raw = String(value || '').toLowerCase()
  if (raw.includes('high') || raw.includes('elevat') || raw.includes('critical')) return 'High'
  if (raw.includes('med') || raw.includes('watch') || raw.includes('warn')) return 'Medium'
  return 'Low'
}

const ALERT_COLLAPSE_MS = 15_000
const ALERT_BURST_WINDOW_MS = 2_000
const ALERT_BURST_THRESHOLD = 5
const ALERT_LIST_CAP = 20
const OCCUPANCY_MIN_GAP_MS = 2_000
const ALERT_DIGEST_ID = 'alert-digest'

function alertFingerprint(action: string, zone: string, site: string) {
  return `${action.trim().toLowerCase()}|${zone.trim().toLowerCase()}|${site.trim().toLowerCase()}`
}

function isNoiseAlert(action: string) {
  const trimmed = action.trim()
  if (!trimmed) return true
  const lower = trimmed.toLowerCase()
  if (/^(ping|pong|heartbeat|alive|connected|ok|test)$/i.test(trimmed)) return true
  const looksLikeOccupancyTick =
    /occupancy|footfall|live.?count|status.?update|\btick\b|\bpoll\b/i.test(lower) &&
    !/enter|entry|exit|leave|arriv|depart|check.?in|check.?out/i.test(lower)
  return looksLikeOccupancyTick
}

function mergeAlertIntoList(current: AlertItem[], incoming: AlertItem, now: number): AlertItem[] {
  const existingIndex = current.findIndex(
    (item) => !item.isDigest && item.fingerprint === incoming.fingerprint,
  )
  if (existingIndex >= 0) {
    const existing = current[existingIndex]
    if (now - existing.timestamp < ALERT_COLLAPSE_MS) {
      const updated: AlertItem = {
        ...existing,
        ...incoming,
        id: existing.id,
        repeatCount: (existing.repeatCount ?? 1) + 1,
        time: incoming.time,
        timestamp: now,
      }
      return [updated, ...current.filter((_, index) => index !== existingIndex)].slice(0, ALERT_LIST_CAP)
    }
  }
  return [incoming, ...current].slice(0, ALERT_LIST_CAP)
}

function upsertDigest(
  current: AlertItem[],
  burstCount: number,
  zones: string[],
  now: number,
): AlertItem[] {
  const zoneLabel = zones.slice(0, 3).join(', ') || 'Multiple zones'
  const digest: AlertItem = {
    id: ALERT_DIGEST_ID,
    fingerprint: ALERT_DIGEST_ID,
    action: `${burstCount} movement updates just now`,
    zone: zoneLabel,
    site: zones.length > 1 ? 'Multiple sites' : 'Live feed',
    severity: 'Medium',
    priority: 'Medium',
    time: formatAlertStamp(new Date(now)),
    timestamp: now,
    isDigest: true,
    repeatCount: burstCount,
  }
  const without = current.filter((item) => item.id !== ALERT_DIGEST_ID)
  return [digest, ...without].slice(0, ALERT_LIST_CAP)
}

function makeLine(values: number[], width = 640, height = 220) {
  if (!values.length) return `0,${height}`
  const max = Math.max(...values, 1)
  const min = Math.min(...values, 0)
  const span = Math.max(max - min, 1)
  return values
    .map((value, i) => {
      const x = values.length === 1 ? width : (i / (values.length - 1)) * width
      const y = height - ((value - min) / span) * height
      return `${x},${y}`
    })
    .join(' ')
}

function axisTicks(values: number[], count = 5) {
  if (!values.length) return [0, 50, 100, 150, 200]
  const max = Math.max(...values, 1)
  const step = Math.ceil(max / (count - 1) / 10) * 10 || 10
  return Array.from({ length: count }, (_, i) => step * (count - 1 - i))
}

function normalizeList(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>
    for (const key of ['data', 'items', 'results', 'records', 'rows', 'sites']) {
      if (Array.isArray(record[key])) return normalizeList(record[key])
    }
  }
  return []
}

async function fetchJson(path: string) {
  const response = await fetch(path, { cache: 'no-store' })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(typeof data?.error === 'string' ? data.error : `Request failed (${response.status}).`)
  }
  return data
}

function readSite(row: Record<string, unknown>): Site | null {
  const id = row.siteId ?? row.site_id ?? row.id ?? row._id ?? row.code
  if (typeof id !== 'string' || !id.trim()) return null
  const name = row.name ?? row.siteName ?? row.site_name ?? row.label
  return { id: id.trim(), name: typeof name === 'string' && name.trim() ? name.trim() : id.trim() }
}

function formatLastUpdated(ts: number | null) {
  if (!ts) return null
  return new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

function formatMetric(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return Math.round(value).toLocaleString()
}

function ComparisonRow({ comparison }: { comparison: Comparison | null }) {
  if (!comparison) return <div className="compare flat">Waiting for yesterday comparison</div>
  const Icon =
    comparison.direction === 'up' ? ArrowUpRight : comparison.direction === 'down' ? ArrowDownRight : Minus
  return (
    <div className={`compare ${comparison.direction}`}>
      <Icon />
      {comparison.label}
    </div>
  )
}

function TrendChart({
  points,
  stroke = '#2aa89a',
  yLabel = 'People',
  xLabel = 'Time',
}: {
  points: ChartPoint[]
  stroke?: string
  yLabel?: string
  xLabel?: string
}) {
  const values = points.map((point) => point.value)
  const ticks = axisTicks(values)
  const labels = points.length
    ? [points[0]?.label, points[Math.floor(points.length / 2)]?.label, points.at(-1)?.label].filter(Boolean)
    : ['8:00 AM', '12:00 PM', '6:00 PM']

  if (points.length < 2) {
    return <div className="empty-state">No timeseries data for this range.</div>
  }

  return (
    <div className="chart-wrap">
      <div className="chart-with-axes">
        <span className="axis-title y" aria-hidden="true">
          {yLabel}
        </span>
        <div className="chart-frame">
          <div className="y-axis" aria-label={`Vertical axis: ${yLabel}`}>
            {ticks.map((tick) => (
              <span key={tick}>{tick}</span>
            ))}
          </div>
          <div className="chart-main">
            <div className="grid-lines">
              {ticks.map((tick) => (
                <i key={tick} />
              ))}
            </div>
            <svg className="line-chart" viewBox="0 0 640 220" preserveAspectRatio="none" role="img">
              <polyline
                points={makeLine(values)}
                fill="none"
                stroke={stroke}
                strokeWidth="3"
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </svg>
            <div className="x-axis" aria-label={`Horizontal axis: ${xLabel}`}>
              {labels.map((label) => (
                <span key={label}>{label}</span>
              ))}
            </div>
          </div>
        </div>
      </div>
      <span className="axis-title x">{xLabel}</span>
    </div>
  )
}

function DualTrendChart({
  male,
  female,
  yLabel = 'Visitors',
  xLabel = 'Time',
}: {
  male: ChartPoint[]
  female: ChartPoint[]
  yLabel?: string
  xLabel?: string
}) {
  const values = [...male.map((p) => p.value), ...female.map((p) => p.value)]
  const ticks = axisTicks(values)
  const labelsSource = male.length >= female.length ? male : female
  const labels = labelsSource.length
    ? [
        labelsSource[0]?.label,
        labelsSource[Math.floor(labelsSource.length / 2)]?.label,
        labelsSource.at(-1)?.label,
      ].filter(Boolean)
    : ['8:00 AM', '12:00 PM', '6:00 PM']

  if (male.length < 2 && female.length < 2) {
    return <div className="empty-state">No demographics timeseries for this range.</div>
  }

  return (
    <div className="chart-wrap dual-chart">
      <div className="chart-with-axes">
        <span className="axis-title y" aria-hidden="true">
          {yLabel}
        </span>
        <div className="chart-frame">
          <div className="y-axis" aria-label={`Vertical axis: ${yLabel}`}>
            {ticks.map((tick) => (
              <span key={tick}>{tick}</span>
            ))}
          </div>
          <div className="chart-main">
            <div className="grid-lines">
              {ticks.map((tick) => (
                <i key={tick} />
              ))}
            </div>
            <svg className="line-chart" viewBox="0 0 640 220" preserveAspectRatio="none" role="img">
              {male.length > 1 && (
                <polyline
                  points={makeLine(male.map((p) => p.value))}
                  fill="none"
                  stroke="#2aa89a"
                  strokeWidth="3"
                  vectorEffect="non-scaling-stroke"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              )}
              {female.length > 1 && (
                <polyline
                  points={makeLine(female.map((p) => p.value))}
                  fill="none"
                  stroke="#9fd5ce"
                  strokeWidth="3"
                  vectorEffect="non-scaling-stroke"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              )}
            </svg>
            <div className="x-axis" aria-label={`Horizontal axis: ${xLabel}`}>
              {labels.map((label) => (
                <span key={label}>{label}</span>
              ))}
            </div>
          </div>
        </div>
      </div>
      <span className="axis-title x">{xLabel}</span>
      <div className="demo-legend chart-series-legend">
        <span>
          <i className="swatch male" /> Male
        </span>
        <span>
          <i className="swatch female" /> Female
        </span>
      </div>
    </div>
  )
}

export default function CrowdManagementDashboard() {
  const { mutate: mutateCache } = useSWRConfig()
  const { data: session, isLoading: sessionLoading } = useSWR<{ authenticated: boolean }>(
    '/api/auth/session',
    fetchJson,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )
  const authenticated = Boolean(session?.authenticated)
  const [view, setView] = useState<View>('overview')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [loginError, setLoginError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [alertsOpen, setAlertsOpen] = useState(false)
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null)
  const [unreadAlerts, setUnreadAlerts] = useState(0)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [alerts, setAlerts] = useState<AlertItem[]>([])
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'inside' | 'exited'>('all')
  const [socketOccupancy, setSocketOccupancy] = useState<number | null>(null)
  const [liveConnected, setLiveConnected] = useState(false)
  const [lastUpdated, setLastUpdated] = useState<number | null>(null)
  const [siteSelection, setSiteSelection] = useState('')
  const [siteMenuOpen, setSiteMenuOpen] = useState(false)
  const sitePickerRef = useRef<HTMLDivElement>(null)
  const socketRef = useRef<Socket | null>(null)
  const alertsOpenRef = useRef(false)
  const alertBurstRef = useRef<{ startedAt: number; count: number; zones: Set<string> }>({
    startedAt: 0,
    count: 0,
    zones: new Set(),
  })
  const lastOccupancyAtRef = useRef(0)
  const lastOccupancyValueRef = useRef<number | null>(null)

  function openAlerts() {
    alertsOpenRef.current = true
    setAlertsOpen(true)
    setUnreadAlerts(0)
  }

  function closeAlerts() {
    alertsOpenRef.current = false
    setAlertsOpen(false)
  }

  const { data: sitesResponse } = useSWR(authenticated ? '/api/sites' : null, fetchJson, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  })
  const sites = useMemo(
    () => normalizeList(sitesResponse).map(readSite).filter((site): site is Site => site !== null),
    [sitesResponse],
  )
  const selectedSite = sites.find((site) => site.id === siteSelection) ?? sites[0]
  const siteId = authenticated ? selectedSite?.id ?? '' : ''
  const siteName = selectedSite?.name ?? 'Select site'

  const pageSize = 10
  const overviewKey = authenticated && siteId ? (['crowd-overview', siteId] as const) : null
  const entriesKey = authenticated && siteId ? (['crowd-entries', siteId] as const) : null

  const {
    data: overviewData,
    error: overviewError,
    isLoading: overviewLoading,
    isValidating: overviewValidating,
    mutate: mutateOverview,
  } = useSWR<OverviewMetrics>(
    overviewKey,
    (key: readonly [string, string]) => loadOverviewMetrics(key[1]),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      keepPreviousData: true,
      shouldRetryOnError: false,
      dedupingInterval: 30000,
    },
  )

  const {
    data: entriesData,
    error: entriesError,
    isLoading: entriesLoading,
    isValidating: entriesValidating,
    mutate: mutateEntries,
  } = useSWR<EntryPage>(
    entriesKey,
    (key: readonly [string, string]) => loadAllEntries(key[1]),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      keepPreviousData: true,
      shouldRetryOnError: false,
      dedupingInterval: 15000,
    },
  )

  const overview = overviewData?.siteId === siteId ? overviewData : undefined
  const entryPage = entriesData?.siteId === siteId ? entriesData : undefined
  const overviewRefreshing = Boolean(overviewKey) && (overviewLoading || overviewValidating || overviewData?.siteId !== siteId)
  const entriesRefreshing = Boolean(entriesKey) && (entriesLoading || entriesValidating || entriesData?.siteId !== siteId)

  const apiOccupancy = overview?.occupancy ?? null
  const currentOccupancy = socketOccupancy ?? apiOccupancy
  const footfall = overview?.footfall ?? null
  const dwell = overview?.dwell ?? null
  const demographics = overview?.demographics ?? null
  const occupancyTrend = overview?.occupancyTrend ?? []
  const maleTrend = overview?.maleTrend ?? []
  const femaleTrend = overview?.femaleTrend ?? []
  const entries = entryPage?.entries ?? []
  const comparisons = overview?.comparisons
  const metricsBusy = overviewRefreshing && !overview
  const entriesBusy = entriesRefreshing && !entryPage
  const showMetricsError = Boolean(overviewError) && !overview
  const showEntriesError = Boolean(entriesError) && !entryPage
  const venueLoading = view === 'entries' ? entriesRefreshing : overviewRefreshing

  useEffect(() => {
    if (!authenticated) return
    let cancelled = false

    async function connectSocket() {
      try {
        const tokenResponse = await fetch('/api/auth/socket-token', { cache: 'no-store' })
        const tokenPayload = await tokenResponse.json().catch(() => ({}))
        if (!tokenResponse.ok || typeof tokenPayload?.token !== 'string') {
          if (!cancelled) setLiveConnected(false)
          return
        }
        if (cancelled) return

        socketRef.current?.removeAllListeners()
        socketRef.current?.disconnect()
        socketRef.current = null

        const socketUrl = process.env.NEXT_PUBLIC_CROWD_SOCKET_URL || 'https://hiring-dev.internal.kloudspot.com'
        const socket = io(socketUrl, {
          transports: ['websocket'],
          withCredentials: true,
          reconnection: true,
          reconnectionAttempts: 3,
          reconnectionDelay: 2000,
          timeout: 5000,
          auth: { token: tokenPayload.token },
          query: { token: tokenPayload.token },
        })
        if (cancelled) {
          socket.disconnect()
          return
        }
        socketRef.current = socket

        socket.on('connect', () => {
          if (!cancelled) setLiveConnected(true)
        })
        socket.on('disconnect', () => {
          if (!cancelled) setLiveConnected(false)
        })
        socket.on('connect_error', () => {
          if (!cancelled) setLiveConnected(false)
        })
        socket.on('alert', (payload: Partial<AlertItem> & { priority?: string; message?: string }) => {
          if (cancelled) return

          const now = Date.now()
          const action = String(payload.action || payload.message || '').trim()
          if (isNoiseAlert(action)) return

          const zone = String(payload.zone || 'Venue').trim() || 'Venue'
          const site = String(payload.site || 'Main site').trim() || 'Main site'
          const priority = normalizePriority(payload.priority || payload.severity)
          const fingerprint = alertFingerprint(action, zone, site)
          const item: AlertItem = {
            id: `${now}-${fingerprint.slice(0, 24)}`,
            action,
            zone,
            site,
            severity: String(payload.severity || priority),
            priority,
            time: formatAlertStamp(new Date(now)),
            timestamp: now,
            fingerprint,
            repeatCount: 1,
          }

          const burst = alertBurstRef.current
          if (now - burst.startedAt > ALERT_BURST_WINDOW_MS) {
            alertBurstRef.current = { startedAt: now, count: 1, zones: new Set([zone]) }
          } else {
            burst.count += 1
            burst.zones.add(zone)
          }
          const burstCount = alertBurstRef.current.count
          const burstZones = Array.from(alertBurstRef.current.zones)

          setAlerts((current) => {
            let next = mergeAlertIntoList(current, item, now)
            if (burstCount >= ALERT_BURST_THRESHOLD) {
              next = upsertDigest(next, burstCount, burstZones, now)
            }
            return next
          })
          if (!alertsOpenRef.current) setUnreadAlerts((count) => count + 1)
        })
        socket.on('live_occupancy', (payload: { occupancy?: number; count?: number }) => {
          if (cancelled) return
          const value = Number(payload?.occupancy ?? payload?.count)
          if (!Number.isFinite(value)) return
          const now = Date.now()
          const previous = lastOccupancyValueRef.current
          const sameValue = previous !== null && Math.abs(previous - value) < 0.5
          if (sameValue && now - lastOccupancyAtRef.current < OCCUPANCY_MIN_GAP_MS) return
          lastOccupancyAtRef.current = now
          lastOccupancyValueRef.current = value
          setSocketOccupancy(value)
          setLastUpdated(now)
        })
      } catch {
        if (!cancelled) setLiveConnected(false)
      }
    }

    void connectSocket()
    return () => {
      cancelled = true
      socketRef.current?.removeAllListeners()
      socketRef.current?.disconnect()
      socketRef.current = null
      setLiveConnected(false)
    }
  }, [authenticated])

  useEffect(() => {
    setSocketOccupancy(null)
    setPage(1)
    setSearch('')
    setStatusFilter('all')
    setSiteMenuOpen(false)
  }, [siteId])

  useEffect(() => {
    setPage(1)
  }, [statusFilter, search])

  useEffect(() => {
    if (!siteMenuOpen) return
    function onPointerDown(event: MouseEvent) {
      if (!sitePickerRef.current?.contains(event.target as Node)) setSiteMenuOpen(false)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setSiteMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [siteMenuOpen])

  useEffect(() => {
    if (overview?.siteId === siteId || entryPage?.siteId === siteId) {
      setLastUpdated(Date.now())
    }
  }, [overview, entryPage, siteId])

  function prefetchSite(nextSiteId: string) {
    if (!nextSiteId || nextSiteId === siteId) return
    void preload(['crowd-overview', nextSiteId] as const, ([, id]: readonly [string, string]) =>
      loadOverviewMetrics(id),
    )
    void preload(['crowd-entries', nextSiteId] as const, ([, id]: readonly [string, string]) =>
      loadAllEntries(id),
    )
  }

  useEffect(() => {
    if (!authenticated || !sites[0]?.id) return
    prefetchSite(sites[0].id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authenticated, sites[0]?.id])

  async function handleLogin(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLoginError('')
    setIsSubmitting(true)
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Unable to sign in. Check your email and password.')
      setSiteSelection('')
      setPage(1)
      setView('overview')
    setAlerts([])
    setSelectedAlertId(null)
    setUnreadAlerts(0)
    setSocketOccupancy(null)
    setPassword('')
    await mutateCache('/api/auth/session', { authenticated: true }, false)
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : 'Unable to connect right now. Please try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined)
    await mutateCache('/api/auth/session', { authenticated: false }, false)
    setSiteSelection('')
    setPassword('')
    setAlerts([])
    setSelectedAlertId(null)
    setUnreadAlerts(0)
    setAlertsOpen(false)
    setSocketOccupancy(null)
    setPage(1)
    setSearch('')
    setStatusFilter('all')
    setLastUpdated(null)
    setView('overview')
  }

  const filteredEntries = useMemo(() => {
    const query = search.trim().toLowerCase()
    return entries.filter((entry) => {
      const inside = entry.exitTime === '—'
      if (statusFilter === 'inside' && !inside) return false
      if (statusFilter === 'exited' && inside) return false
      if (!query) return true
      return `${entry.name} ${entry.id} ${entry.gender}`.toLowerCase().includes(query)
    })
  }, [entries, search, statusFilter])

  const entryTotal = filteredEntries.length
  const entryPages = Math.max(1, Math.ceil(entryTotal / pageSize))
  const safePage = Math.min(page, entryPages)
  const pagedEntries = useMemo(() => {
    const start = (safePage - 1) * pageSize
    return filteredEntries.slice(start, start + pageSize)
  }, [filteredEntries, safePage, pageSize])

  useEffect(() => {
    if (page !== safePage) setPage(safePage)
  }, [page, safePage])

  const lastUpdatedLabel = formatLastUpdated(lastUpdated)

  const pageButtons = useMemo(() => {
    if (entryPages <= 5) return Array.from({ length: entryPages }, (_, i) => i + 1)
    if (safePage <= 3) return [1, 2, 3, '...', entryPages]
    if (safePage >= entryPages - 2) return [1, '...', entryPages - 2, entryPages - 1, entryPages]
    return [1, '...', safePage, '...', entryPages]
  }, [entryPages, safePage])

  if (sessionLoading) {
    return (
      <main className="session-loading">
        <div className="session-loading-card" role="status">
          <Activity className="spin-icon" aria-hidden="true" />
          <p>Checking secure session…</p>
        </div>
      </main>
    )
  }

  if (!authenticated) {
    return (
      <main className="login-shell" data-login-locked="true">
        <div className="login-content">
          <section className="login-hero">
            <h1>Welcome to the Crowd Management System</h1>
          </section>
          <section className="login-card" aria-label="Login">
            <div className="login-card-header">
              <img src="/kloudspot-logo.svg" alt="kloudspot" />
            </div>
            <form className="login-card-body" onSubmit={handleLogin}>
              <div className="field">
                <input
                  id="login-email"
                  type="text"
                  autoComplete="username"
                  required
                  placeholder=" "
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
                <label htmlFor="login-email">Username *</label>
              </div>
              <div className="field">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  placeholder=" "
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
                <label htmlFor="login-password">Password *</label>
                <button
                  type="button"
                  className="field-eye"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff /> : <Eye />}
                </button>
              </div>
              {loginError && (
                <p className="form-error" role="alert">
                  {loginError}
                </p>
              )}
              <button className="login-button" type="submit" disabled={isSubmitting}>
                {isSubmitting ? 'Connecting…' : 'Login'}
              </button>
            </form>
          </section>
        </div>
      </main>
    )
  }

  return (
    <main className="app-shell">
      <aside className={`sidebar ${mobileNavOpen ? 'sidebar-open' : ''}`}>
        <div className="sidebar-brand">
          <img src="/kloudspot-logo.svg" alt="kloudspot" />
          <button
            type="button"
            className="sidebar-toggle"
            aria-label="Close navigation"
            onClick={() => setMobileNavOpen(false)}
          >
            <X />
          </button>
        </div>
        <nav className="side-nav" aria-label="Main navigation">
          <button
            className={view === 'overview' ? 'nav-item active' : 'nav-item'}
            onClick={() => {
              setView('overview')
              setMobileNavOpen(false)
            }}
          >
            <Home />
            <span>Overview</span>
          </button>
          <button
            className={view === 'entries' ? 'nav-item active' : 'nav-item'}
            onClick={() => {
              setView('entries')
              setMobileNavOpen(false)
            }}
          >
            <LayoutGrid />
            <span>Crowd Entries</span>
          </button>
        </nav>
        <div className="sidebar-bottom">
          <button className="logout-item" onClick={logout}>
            <Power />
            <span>Logout</span>
          </button>
        </div>
      </aside>

      {mobileNavOpen && (
        <button className="mobile-scrim" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} />
      )}

      <section className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button className="mobile-menu" aria-label="Open navigation" onClick={() => setMobileNavOpen(true)}>
              <Menu />
            </button>
            <div className="product-title">Crowd Solutions</div>
            <div className={`site-picker ${siteMenuOpen ? 'is-open' : ''}`} ref={sitePickerRef}>
              <button
                type="button"
                className="site-picker-trigger"
                aria-label="Select venue"
                aria-haspopup="listbox"
                aria-expanded={siteMenuOpen}
                disabled={sites.length === 0}
                onClick={() => {
                  const next = !siteMenuOpen
                  setSiteMenuOpen(next)
                  if (next) {
                    for (const site of sites.slice(0, 5)) prefetchSite(site.id)
                  }
                }}
              >
                <MapPin />
                <span className="site-picker-value">
                  {sites.length === 0 ? 'No sites available' : siteName}
                </span>
                <ChevronDown className="site-picker-caret" />
              </button>
              {siteMenuOpen && sites.length > 0 && (
                <ul className="site-picker-menu" role="listbox" aria-label="Venues">
                  {sites.map((site) => {
                    const active = site.id === (selectedSite?.id ?? '')
                    return (
                      <li key={site.id} role="option" aria-selected={active}>
                        <button
                          type="button"
                          className={active ? 'is-active' : ''}
                          onMouseEnter={() => prefetchSite(site.id)}
                          onClick={() => {
                            setSiteSelection(site.id)
                            setSiteMenuOpen(false)
                          }}
                        >
                          <MapPin />
                          <span>{site.name}</span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </div>
          <div className="topbar-right">
            {venueLoading && (
              <div className="venue-loading-pill" role="status">
                <Activity className="spin-icon" aria-hidden="true" />
                Updating venue…
              </div>
            )}
            <div className="sync-meta" aria-live="polite">
              <span className={`live-dot ${liveConnected ? 'on' : ''}`} aria-hidden="true" />
              <span>{liveConnected ? 'Live' : 'Offline'}</span>
              {lastUpdatedLabel && <span className="sync-time">Updated {lastUpdatedLabel}</span>}
            </div>
            <button
              className="icon-btn"
              aria-label={unreadAlerts > 0 ? `Open alerts, ${unreadAlerts} new` : 'Open alerts'}
              onClick={openAlerts}
            >
              <Bell />
              {unreadAlerts > 0 && <span className="badge" />}
            </button>
            <div className="profile-avatar" aria-hidden="true">
              <img src="/placeholder-user.jpg" alt="" />
            </div>
          </div>
        </header>

        {showMetricsError && (
          <div className="data-banner" role="alert">
            <span>
              Unable to load analytics
              {overviewError instanceof Error ? `: ${overviewError.message}` : '.'}
            </span>
            <button type="button" className="retry-btn" onClick={() => void mutateOverview()}>
              Retry
            </button>
          </div>
        )}
        {showEntriesError && (
          <div className="data-banner" role="alert">
            <span>
              Unable to load crowd entries
              {entriesError instanceof Error ? `: ${entriesError.message}` : '.'}
            </span>
            <button type="button" className="retry-btn" onClick={() => void mutateEntries()}>
              Retry
            </button>
          </div>
        )}

        {view === 'overview' ? (
          <div key="overview" className={`content-area ${overviewRefreshing ? 'is-refreshing' : ''}`}>
            <div className="section-heading">
              <h1>Overview</h1>
              <p className="section-range">Showing today’s data</p>
            </div>

            <div className="metric-grid">
              <article className="metric-card">
                <div className="label">Live Occupancy</div>
                <div className="value">
                  {metricsBusy ? <span className="skeleton-value" /> : formatMetric(currentOccupancy)}
                </div>
                {!metricsBusy && <ComparisonRow comparison={comparisons?.occupancy ?? null} />}
              </article>
              <article className="metric-card">
                <div className="label">Today’s Footfall</div>
                <div className="value">
                  {metricsBusy ? <span className="skeleton-value" /> : formatMetric(footfall)}
                </div>
                {!metricsBusy && <ComparisonRow comparison={comparisons?.footfall ?? null} />}
              </article>
              <article className="metric-card">
                <div className="label">Avg Dwell Time</div>
                <div className="value" style={{ fontSize: 28 }}>
                  {metricsBusy ? <span className="skeleton-value short" /> : dwell ?? '—'}
                </div>
                {!metricsBusy && <ComparisonRow comparison={comparisons?.dwell ?? null} />}
              </article>
            </div>

            <section className="chart-card">
              <h3>Occupancy over time</h3>
              <p className="chart-sub">People in the venue across today (left → right)</p>
              {metricsBusy ? (
                <div className="empty-state">Loading occupancy timeline…</div>
              ) : (
                <TrendChart points={occupancyTrend} />
              )}
            </section>

            <h2 className="section-heading" style={{ display: 'block', marginTop: 18, marginBottom: 0 }}>
              Demographics
            </h2>
            <div className="demo-grid">
              <section className="demo-card">
                <h3>Gender split</h3>
                <p className="chart-sub">Share of male vs female visitors today</p>
                {metricsBusy ? (
                  <div className="empty-state">Loading demographics…</div>
                ) : demographics ? (
                  <>
                    <div className="donut-wrap">
                      <div
                        className="donut"
                        style={{
                          background: `conic-gradient(#2aa89a 0 ${demographics.male}%, #9fd5ce ${demographics.male}% 100%)`,
                        }}
                      >
                        <div className="donut-center">
                          <span>Total Crowd</span>
                          <strong>100%</strong>
                        </div>
                      </div>
                    </div>
                    <div className="demo-legend">
                      <span>
                        <i className="swatch male" /> {demographics.male}% Males
                      </span>
                      <span>
                        <i className="swatch female" /> {demographics.female}% Females
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="empty-state">No demographics data returned.</div>
                )}
              </section>
              <section className="demo-card">
                <h3>Male vs female over time</h3>
                <p className="chart-sub">Visitor counts by gender across today</p>
                {metricsBusy ? (
                  <div className="empty-state">Loading demographics timeline…</div>
                ) : (
                  <DualTrendChart male={maleTrend} female={femaleTrend} />
                )}
              </section>
            </div>

            <section className="demo-card" style={{ marginTop: 14 }}>
              <div className="panel-head-row">
                <h3>Recent Alerts</h3>
                <button className="text-link" type="button" onClick={openAlerts}>
                  See all <ArrowRight />
                </button>
              </div>
              <div className="alert-list">
                {alerts.length === 0 ? (
                  <div className="empty-state compact">No alerts yet. Waiting for live entry/exit events.</div>
                ) : (
                  alerts.slice(0, 3).map((alert) => (
                    <div className={`alert-row ${alert.isDigest ? 'is-digest' : ''}`} key={alert.id}>
                      <span className="alert-marker">
                        <Activity />
                      </span>
                      <div className="alert-copy">
                        <strong>
                          {alert.action}
                          {(alert.repeatCount ?? 1) > 1 && !alert.isDigest ? ` · ×${alert.repeatCount}` : ''}
                        </strong>
                        <span>
                          {alert.zone} · {alert.site}
                        </span>
                      </div>
                      <time>{alert.time}</time>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        ) : (
          <div key="entries" className={`content-area ${entriesRefreshing ? 'is-refreshing' : ''}`}>
            <section className="entries-card">
              <div className="entries-toolbar">
                <div>
                  <h1>Crowd Entries</h1>
                  <p className="entries-sub">
                    {entriesBusy
                      ? 'Loading records…'
                      : `${entryTotal.toLocaleString()} ${
                          statusFilter === 'inside'
                            ? 'in venue'
                            : statusFilter === 'exited'
                              ? 'exited'
                              : 'records'
                        } today`}
                    {!entriesBusy && entryPages > 1 ? ` · page ${safePage} of ${entryPages}` : ''}
                    {siteName ? ` · ${siteName}` : ''}
                  </p>
                </div>
                <div className="entries-tools">
                  <div className="status-filter" role="group" aria-label="Visitor status filter">
                    {(
                      [
                        ['all', 'All'],
                        ['inside', 'In venue'],
                        ['exited', 'Exited'],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        className={statusFilter === value ? 'active' : ''}
                        aria-pressed={statusFilter === value}
                        onClick={() => setStatusFilter(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <label className="search-box">
                    <Search />
                    <input
                      aria-label="Filter visitors on this page"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder="Filter this page"
                    />
                  </label>
                </div>
              </div>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Sex</th>
                      <th>Entry</th>
                      <th>Exit</th>
                      <th>Dwell Time</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!entriesBusy &&
                      pagedEntries.map((entry) => {
                        const inside = entry.exitTime === '—'
                        return (
                          <tr key={entry.id}>
                            <td>
                              <div className="visitor-cell">
                                <span className="visitor-avatar">
                                  {entry.name
                                    .split(' ')
                                    .map((part) => part[0])
                                    .join('')
                                    .slice(0, 2)
                                    .toUpperCase()}
                                </span>
                                <span>{entry.name}</span>
                              </div>
                            </td>
                            <td>{entry.gender}</td>
                            <td>{entry.entryTime}</td>
                            <td>{entry.exitTime}</td>
                            <td>{entry.dwell}</td>
                            <td>
                              <span className={`entry-status ${inside ? 'inside' : 'exited'}`}>
                                <i />
                                {inside ? 'In venue' : 'Exited'}
                              </span>
                            </td>
                          </tr>
                        )
                      })}
                  </tbody>
                </table>
                {entriesBusy && <div className="no-results">Loading visitor records for {siteName}…</div>}
                {!entriesBusy && pagedEntries.length === 0 && (
                  <div className="no-results">
                    {search.trim() || statusFilter !== 'all'
                      ? 'No visitor records match your filters.'
                      : 'No entry/exit records returned for this range.'}
                  </div>
                )}
              </div>
              <div className="pagination">
                <button
                  aria-label="Previous page"
                  disabled={safePage <= 1 || entriesBusy}
                  onClick={() => setPage((current) => Math.max(1, current - 1))}
                >
                  <ChevronLeft />
                </button>
                {pageButtons.map((item, index) =>
                  item === '...' ? (
                    <span key={`ellipsis-${index}`}>…</span>
                  ) : (
                    <button
                      key={item}
                      className={safePage === item ? 'active' : ''}
                      onClick={() => setPage(Number(item))}
                      disabled={entriesBusy}
                    >
                      {item}
                    </button>
                  ),
                )}
                <button
                  aria-label="Next page"
                  disabled={safePage >= entryPages || entriesBusy}
                  onClick={() => setPage((current) => Math.min(entryPages, current + 1))}
                >
                  <ChevronRight />
                </button>
              </div>
            </section>
          </div>
        )}
      </section>

      {alertsOpen && (
        <div
          className="drawer-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeAlerts()
          }}
        >
          <aside className="alerts-drawer" aria-label="Alerts">
            <div className="drawer-header">
              <h2>Alerts</h2>
              <button className="icon-btn" aria-label="Close alerts" onClick={closeAlerts}>
                <X />
              </button>
            </div>
            <div className="drawer-alert-list">
              {alerts.length === 0 ? (
                <div className="empty-state">No alerts yet. Waiting for live entry/exit events.</div>
              ) : (
                alerts.map((alert, index) => {
                  const active = selectedAlertId ? selectedAlertId === alert.id : index === 0
                  return (
                    <button
                      type="button"
                      className={`alert-card ${active ? 'is-active' : ''} ${alert.isDigest ? 'is-digest' : ''}`}
                      key={alert.id}
                      onClick={() => setSelectedAlertId(alert.id)}
                    >
                      <time>{alert.time}</time>
                      <strong>
                        {alert.action}
                        {(alert.repeatCount ?? 1) > 1 && !alert.isDigest ? ` · ×${alert.repeatCount}` : ''}
                      </strong>
                      <div className="alert-card-foot">
                        <span className="alert-location">
                          <MapPin />
                          {alert.zone}
                        </span>
                        <span className={`priority-badge ${alert.priority.toLowerCase()}`}>
                          {alert.isDigest ? 'Live' : alert.priority}
                        </span>
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </aside>
        </div>
      )}
    </main>
  )
}
