import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'

export const CROWD_API_BASE = 'https://hiring-dev.internal.kloudspot.com'

export async function getCrowdSessionToken() {
  return (await cookies()).get('crowd_session')?.value ?? null
}

export function isSameOriginRequest(request: Request) {
  const fetchSite = request.headers.get('sec-fetch-site')
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false
  const source = request.headers.get('origin') ?? request.headers.get('referer')
  if (!source) return true
  try {
    return new URL(source).origin === new URL(request.url).origin
  } catch {
    return false
  }
}

export async function forwardCrowdApi(
  path: string,
  init: RequestInit = {},
  requiresSession = true,
  timeoutMs = 60000,
) {
  const token = await getCrowdSessionToken()
  if (requiresSession && !token) {
    return NextResponse.json(
      { error: 'Authentication required.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`)
  }

  try {
    const upstream = await fetch(`${CROWD_API_BASE}${path}`, {
      ...init,
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    })
    const responseBody = await upstream.text()
    const responseHeaders = new Headers({
      'Cache-Control': 'no-store',
      'Content-Type': upstream.headers.get('content-type') || 'application/json',
    })
    return new NextResponse(responseBody || null, {
      status: upstream.status,
      headers: responseHeaders,
    })
  } catch (err) {
    const isTimeout =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    console.error(`[forwardCrowdApi] Failed calling ${CROWD_API_BASE}${path}:`, err)
    return NextResponse.json(
      {
        error: isTimeout
          ? 'Upstream analytics query timed out.'
          : 'Crowd service is unavailable.',
      },
      { status: isTimeout ? 504 : 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}