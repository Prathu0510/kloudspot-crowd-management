export type CrowdEntry = {
  id: string
  name: string
  gender: string
  entryTime: string
  exitTime: string
  dwell: string
}

export type Comparison = {
  percent: number
  direction: 'up' | 'down' | 'flat'
  label: string
}

export type ChartPoint = {
  value: number
  label: string
}

export type OverviewMetrics = {
  siteId: string
  occupancy: number | null
  occupancyTrend: ChartPoint[]
  maleTrend: ChartPoint[]
  femaleTrend: ChartPoint[]
  footfall: number | null
  dwell: string | null
  dwellMinutes: number | null
  demographics: { female: number; male: number } | null
  comparisons: {
    occupancy: Comparison | null
    footfall: Comparison | null
    dwell: Comparison | null
  }
  hasLiveData: boolean
}

export type EntryPage = {
  siteId: string
  entries: CrowdEntry[]
  entryTotal: number
  entryPages: number
  hasLiveData: boolean
}

export type DashboardMetrics = OverviewMetrics & {
  entries: CrowdEntry[] | null
  entryTotal: number
  entryPages: number
}

function asRecord(data: unknown): Record<string, unknown> {
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {}
}

function normalizeList(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) {
    return data.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
  }
  const record = asRecord(data)
  for (const key of ['records', 'buckets', 'data', 'items', 'results', 'rows', 'visitors']) {
    if (Array.isArray(record[key])) return normalizeList(record[key])
  }
  return []
}

function readNumber(...values: unknown[]) {
  for (const value of values) {
    const number = Number(value)
    if (value !== undefined && value !== null && value !== '' && Number.isFinite(number)) return number
  }
  return null
}

function formatClock(local?: string | null, utc?: number | null) {
  if (local) {
    const timePart = local.split(' ').pop()
    if (timePart && /^\d{1,2}:\d{2}/.test(timePart)) {
      const [h, m] = timePart.split(':').map(Number)
      if (Number.isFinite(h) && Number.isFinite(m)) {
        const date = new Date()
        date.setHours(h, m, 0, 0)
        return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
      }
    }
  }
  if (typeof utc === 'number' && Number.isFinite(utc)) {
    return new Date(utc).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  }
  return '—'
}

function formatDwell(minutes: number | null) {
  if (minutes === null || !Number.isFinite(minutes)) return null
  const totalSeconds = Math.max(0, Math.round(minutes * 60))
  const mins = Math.floor(totalSeconds / 60)
  const secs = totalSeconds % 60
  return `${String(mins).padStart(2, '0')}min ${String(secs).padStart(2, '0')}sec`
}

function formatDwellShort(minutes: number | null) {
  if (minutes === null || !Number.isFinite(minutes)) return '—'
  const totalSeconds = Math.max(0, Math.round(minutes * 60))
  const mins = Math.floor(totalSeconds / 60)
  const secs = totalSeconds % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

function formatBucketClock(hours: number, minutes: number) {
  const date = new Date()
  date.setHours(hours, minutes, 0, 0)
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

function bucketLabel(row: Record<string, unknown>) {
  const local = typeof row.local === 'string' ? row.local : null
  if (local) {
    const timePart = local.split(' ').pop()
    if (timePart) {
      const [h, m] = timePart.split(':').map(Number)
      if (Number.isFinite(h) && Number.isFinite(m)) return formatBucketClock(h, m)
    }
  }
  const utc = readNumber(row.utc)
  if (utc !== null) {
    return new Date(utc).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  }
  return ''
}

function readOccupancySeries(data: unknown): ChartPoint[] {
  return normalizeList(data)
    .map((row) => {
      const value = readNumber(row.avg, row.occupancy, row.count, row.total, row.value)
      if (value === null) return null
      return { value, label: bucketLabel(row) }
    })
    .filter((point): point is ChartPoint => point !== null)
}

function readGenderSeries(data: unknown, gender: 'male' | 'female'): ChartPoint[] {
  return normalizeList(data)
    .map((row) => {
      const value = readNumber(row[gender], row[`${gender}Count`], row[`${gender}_count`])
      if (value === null) return null
      return { value, label: bucketLabel(row) }
    })
    .filter((point): point is ChartPoint => point !== null)
}

function latestSeriesValue(points: ChartPoint[]) {
  for (let i = points.length - 1; i >= 0; i -= 1) {
    if (Number.isFinite(points[i].value)) return points[i].value
  }
  return null
}

function compareValues(today: number | null, yesterday: number | null): Comparison | null {
  if (today === null || yesterday === null || yesterday === 0) return null
  const raw = ((today - yesterday) / Math.abs(yesterday)) * 100
  const percent = Math.round(Math.abs(raw))
  if (percent === 0) return { percent: 0, direction: 'flat', label: 'Same as yesterday' }
  return {
    percent,
    direction: raw > 0 ? 'up' : 'down',
    label: `${percent}% ${raw > 0 ? 'More' : 'Less'} than yesterday`,
  }
}

function capitalizeGender(value: string) {
  const lower = value.toLowerCase()
  if (lower.startsWith('f')) return 'Female'
  if (lower.startsWith('m')) return 'Male'
  return value || '—'
}

async function postMetric(metric: string, payload: Record<string, string | number>) {
  const response = await fetch(`/api/crowd/${metric}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    cache: 'no-store',
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(
      typeof data?.error === 'string'
        ? data.error
        : `Analytics request failed (${response.status}).`,
    )
  }
  return data
}

function dayBounds(now = Date.now()) {
  const toUtc = now
  const start = new Date(toUtc)
  start.setUTCHours(0, 0, 0, 0)
  const fromUtc = start.getTime()
  const yesterdayTo = fromUtc - 1
  const yesterdayFrom = fromUtc - 24 * 60 * 60 * 1000
  return { fromUtc, toUtc, yesterdayFrom, yesterdayTo }
}

function parseDemographics(demographicsData: unknown): OverviewMetrics['demographics'] {
  const maleTrend = readGenderSeries(demographicsData, 'male')
  const femaleTrend = readGenderSeries(demographicsData, 'female')
  if (maleTrend.length || femaleTrend.length) {
    const male = maleTrend.reduce((sum, point) => sum + point.value, 0)
    const female = femaleTrend.reduce((sum, point) => sum + point.value, 0)
    if (male + female > 0) {
      const femalePercent = Math.round((female / (male + female)) * 100)
      return { female: femalePercent, male: 100 - femalePercent }
    }
  }
  if (demographicsData) {
    const summary = asRecord(demographicsData)
    const female = readNumber(summary.female, summary.femaleCount) ?? 0
    const male = readNumber(summary.male, summary.maleCount) ?? 0
    if (female + male > 0) {
      const femalePercent = Math.round((female / (female + male)) * 100)
      return { female: femalePercent, male: 100 - femalePercent }
    }
  }
  return null
}

function parseEntries(entryData: unknown, effectivePageSize: number): Omit<EntryPage, 'siteId' | 'hasLiveData'> {
  const entryRecord = asRecord(entryData)
  const entryRows = normalizeList(entryData)
  const entries = entryRows.map((row, index) => {
    const dwellValue = readNumber(row.dwellMinutes, row.dwellTime, row.dwell_time, row.duration)
    return {
      id: String(row.personId ?? row.id ?? row.visitorId ?? `visitor-${index + 1}`),
      name: String(row.personName ?? row.visitorName ?? row.name ?? 'Visitor'),
      gender: capitalizeGender(String(row.gender ?? row.sex ?? '—')),
      entryTime: formatClock(
        typeof row.entryLocal === 'string' ? row.entryLocal : null,
        readNumber(row.entryUtc, row.entryTime),
      ),
      exitTime:
        row.exitUtc == null && row.exitLocal == null && row.exit == null
          ? '—'
          : formatClock(
              typeof row.exitLocal === 'string' ? row.exitLocal : null,
              readNumber(row.exitUtc, row.exitTime),
            ),
      dwell:
        row.exitUtc == null && row.exitLocal == null && dwellValue === null
          ? '—'
          : formatDwellShort(dwellValue),
    }
  })
  const entryTotal =
    readNumber(entryRecord.totalRecords, entryRecord.totalCount, entryRecord.total) ?? entryRows.length
  const entryPages =
    readNumber(entryRecord.totalPages) ?? Math.max(1, Math.ceil(entryTotal / effectivePageSize))
  return { entries, entryTotal, entryPages }
}

export async function loadOverviewMetrics(siteId: string): Promise<OverviewMetrics> {
  const { fromUtc, toUtc, yesterdayFrom, yesterdayTo } = dayBounds()
  const today = { siteId, fromUtc, toUtc }
  const yesterday = { siteId, fromUtc: yesterdayFrom, toUtc: yesterdayTo }

  const results = await Promise.allSettled([
    postMetric('occupancy', today),
    postMetric('footfall', today),
    postMetric('dwell', today),
    postMetric('demographics', today),
    postMetric('occupancy', yesterday),
    postMetric('footfall', yesterday),
    postMetric('dwell', yesterday),
  ])

  const valueAt = (index: number) =>
    results[index].status === 'fulfilled' ? results[index].value : null

  const hasPrimary = results.slice(0, 4).some((result) => result.status === 'fulfilled')
  if (!hasPrimary) {
    const firstError = results.find((result) => result.status === 'rejected') as
      | PromiseRejectedResult
      | undefined
    throw new Error(
      firstError?.reason instanceof Error
        ? firstError.reason.message
        : 'Unable to load analytics from the backend.',
    )
  }

  const occupancyData = valueAt(0)
  const footfallData = valueAt(1)
  const dwellData = valueAt(2)
  const demographicsData = valueAt(3)

  const occupancyTrend = readOccupancySeries(occupancyData)
  const occupancy = latestSeriesValue(occupancyTrend)
  const footfall = readNumber(asRecord(footfallData).footfall, asRecord(footfallData).count)
  const dwellMinutes = readNumber(
    asRecord(dwellData).avgDwellMinutes,
    asRecord(dwellData).averageDwellTime,
    asRecord(dwellData).average,
  )

  const occupancyY = latestSeriesValue(readOccupancySeries(valueAt(4)))
  const footfallY = readNumber(asRecord(valueAt(5)).footfall, asRecord(valueAt(5)).count)
  const dwellYMinutes = readNumber(
    asRecord(valueAt(6)).avgDwellMinutes,
    asRecord(valueAt(6)).averageDwellTime,
    asRecord(valueAt(6)).average,
  )

  return {
    siteId,
    occupancy,
    occupancyTrend,
    maleTrend: readGenderSeries(demographicsData, 'male'),
    femaleTrend: readGenderSeries(demographicsData, 'female'),
    footfall,
    dwell: formatDwell(dwellMinutes),
    dwellMinutes,
    demographics: parseDemographics(demographicsData),
    comparisons: {
      occupancy: compareValues(occupancy, occupancyY),
      footfall: compareValues(footfall, footfallY),
      dwell: compareValues(dwellMinutes, dwellYMinutes),
    },
    hasLiveData: true,
  }
}

export async function loadEntryPage(
  siteId: string,
  pageNumber = 1,
  pageSize = 10,
): Promise<EntryPage> {
  const { fromUtc, toUtc } = dayBounds()
  const effectivePageSize = Math.min(Math.max(pageSize, 1), 20)
  const entryData = await postMetric('entry-exit', {
    siteId,
    fromUtc,
    toUtc,
    pageSize: effectivePageSize,
    pageNumber,
  })
  const parsed = parseEntries(entryData, effectivePageSize)
  return {
    siteId,
    ...parsed,
    hasLiveData: true,
  }
}

export async function loadAllEntries(siteId: string): Promise<EntryPage> {
  const { fromUtc, toUtc } = dayBounds()
  const pageSize = 200
  const maxPages = 10

  const firstData = await postMetric('entry-exit', {
    siteId,
    fromUtc,
    toUtc,
    pageSize,
    pageNumber: 1,
  })
  const firstPage = parseEntries(firstData, pageSize)
  const totalPages = Math.min(Math.max(1, firstPage.entryPages), maxPages)

  const restPages =
    totalPages <= 1
      ? []
      : await Promise.all(
          Array.from({ length: totalPages - 1 }, (_, index) =>
            postMetric('entry-exit', {
              siteId,
              fromUtc,
              toUtc,
              pageSize,
              pageNumber: index + 2,
            }).then((data) => parseEntries(data, pageSize).entries),
          ),
        )

  const collected = [...firstPage.entries, ...restPages.flat()]
  const seen = new Set<string>()
  const entries = collected.filter((entry) => {
    const key = `${entry.id}|${entry.entryTime}|${entry.exitTime}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })

  return {
    siteId,
    entries,
    entryTotal: entries.length,
    entryPages: Math.max(1, Math.ceil(entries.length / 10)),
    hasLiveData: true,
  }
}

export async function loadDashboardMetrics(
  siteId: string,
  pageNumber = 1,
  pageSize = 10,
): Promise<DashboardMetrics> {
  const [overview, entries] = await Promise.all([
    loadOverviewMetrics(siteId),
    loadEntryPage(siteId, pageNumber, pageSize),
  ])
  return {
    ...overview,
    entries: entries.entries,
    entryTotal: entries.entryTotal,
    entryPages: entries.entryPages,
  }
}
