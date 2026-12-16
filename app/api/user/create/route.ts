import { NextResponse } from 'next/server'
import { forwardCrowdApi, isSameOriginRequest } from '@/lib/crowd-api'

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json(
      { error: 'Cross-origin request denied.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json(
      { error: 'Invalid request body.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json(
      { error: 'A name and email are required.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const values = body as Record<string, unknown>
  const name = typeof values.name === 'string' ? values.name.trim() : ''
  const email = typeof values.email === 'string' ? values.email.trim() : ''
  if (
    name.length < 2 ||
    name.length > 100 ||
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    return NextResponse.json(
      { error: 'Enter a valid name and email address.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  try {
    return await forwardCrowdApi(
      '/api/user/create',
      {
        method: 'POST',
        body: JSON.stringify({ name, email }),
      },
      true,
    )
  } catch (err) {
    console.error('[user/create] Failed to create user:', err)
    return NextResponse.json(
      { error: 'Unable to reach user creation service.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}