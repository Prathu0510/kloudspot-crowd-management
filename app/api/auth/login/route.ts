import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { CROWD_API_BASE, isSameOriginRequest } from '@/lib/crowd-api'

const TOKEN_COOKIE = 'crowd_session'

function findToken(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const record = payload as Record<string, unknown>
  for (const key of [
    'accessToken',
    'access_token',
    'token',
    'jwt',
    'idToken',
    'id_token',
    'sessionToken',
    'session_token',
  ]) {
    if (typeof record[key] === 'string' && record[key]) return record[key] as string
  }
  for (const key of ['data', 'result', 'user', 'session']) {
    const found = findToken(record[key])
    if (found) return found
  }
  return null
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'Cross-origin request denied.' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Enter a valid email and password.' }, { status: 400 })
  }

  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Enter a valid email and password.' }, { status: 400 })
  }

  const values = body as Record<string, unknown>
  const email = typeof values.email === 'string' ? values.email.trim() : ''
  const password = typeof values.password === 'string' ? values.password : ''
  if (!email || !password || email.length > 254 || password.length > 256) {
    return NextResponse.json({ error: 'Enter a valid email and password.' }, { status: 400 })
  }

  try {
    const upstream = await fetch(`${CROWD_API_BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ email, password }),
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    })

    const result = await upstream.json().catch(() => ({}))
    if (!upstream.ok) {
      const message =
        typeof result?.message === 'string'
          ? result.message
          : typeof result?.error === 'string'
            ? result.error
            : 'Unable to sign in. Check your email and password.'
      return NextResponse.json(
        { error: message.slice(0, 180) },
        { status: upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502 },
      )
    }

    const token = findToken(result)
    if (!token || token.length > 8192) {
      return NextResponse.json(
        { error: 'The sign-in service returned an invalid session.' },
        { status: 502 },
      )
    }

    const cookieStore = await cookies()
    cookieStore.set(TOKEN_COOKIE, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 8,
    })

    return NextResponse.json({ authenticated: true })
  } catch (err) {
    console.error('[auth/login] Failed calling upstream login:', err)
    return NextResponse.json(
      { error: 'The sign-in service is unavailable. Please try again.' },
      { status: 503 },
    )
  }
}