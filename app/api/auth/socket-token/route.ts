import { NextResponse } from 'next/server'
import { getCrowdSessionToken, isSameOriginRequest } from '@/lib/crowd-api'

export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'Cross-origin request denied.' }, { status: 403 })
  }

  const token = await getCrowdSessionToken()
  if (!token) {
    return NextResponse.json(
      { error: 'Authentication required.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  return NextResponse.json(
    { token },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
