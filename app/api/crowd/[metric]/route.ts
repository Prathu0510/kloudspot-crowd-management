import { NextResponse } from 'next/server'
import { forwardCrowdApi, isSameOriginRequest } from '@/lib/crowd-api'

export const maxDuration = 60

const ENDPOINTS: Record<string, string> = {
  dwell: '/api/analytics/dwell',
  footfall: '/api/analytics/footfall',
  occupancy: '/api/analytics/occupancy',
  demographics: '/api/analytics/demographics',
  'entry-exit': '/api/analytics/entry-exit',
}

export async function POST(request: Request, context: { params: Promise<{ metric: string }> }) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: 'Cross-origin request denied.' }, { status: 403 })
  const { metric } = await context.params
  const endpoint = ENDPOINTS[metric]
  if (!endpoint) return NextResponse.json({ error: 'Unknown analytics metric.' }, { status: 404 })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 })
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 })
  }

  const values = body as Record<string, unknown>
  const siteId = typeof values.siteId === 'string' ? values.siteId.trim() : ''
  const fromUtc = values.fromUtc
  const toUtc = values.toUtc
  if (!siteId || siteId.length > 120 || typeof fromUtc !== 'number' || !Number.isFinite(fromUtc) || fromUtc < 0 || typeof toUtc !== 'number' || !Number.isFinite(toUtc) || toUtc < fromUtc) {
    return NextResponse.json({ error: 'A valid siteId, fromUtc, and toUtc are required.' }, { status: 400 })
  }

  const payload: Record<string, string | number> = { siteId, fromUtc, toUtc }
  if (metric === 'entry-exit') {
    const pageSize = values.pageSize ?? 50
    const pageNumber = values.pageNumber ?? 1
    if (!Number.isInteger(pageSize) || Number(pageSize) < 1 || Number(pageSize) > 200 || !Number.isInteger(pageNumber) || Number(pageNumber) < 1) {
      return NextResponse.json({ error: 'pageSize must be 1–200 and pageNumber must be positive.' }, { status: 400 })
    }
    payload.pageSize = Number(pageSize)
    payload.pageNumber = Number(pageNumber)
  }

  return forwardCrowdApi(endpoint, { method: 'POST', body: JSON.stringify(payload) })
}
