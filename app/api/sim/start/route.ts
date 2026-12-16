import { NextResponse } from 'next/server'
import { forwardCrowdApi, isSameOriginRequest } from '@/lib/crowd-api'

export async function GET(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json(
      { error: 'Cross-origin request denied.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  try {
    return await forwardCrowdApi('/api/sim/start', { method: 'GET' }, true)
  } catch (err) {
    console.error('[sim/start] Failed to start simulation:', err)
    return NextResponse.json(
      { error: 'Unable to reach simulation service.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}