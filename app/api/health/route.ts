import { NextResponse } from 'next/server'
import { forwardCrowdApi } from '@/lib/crowd-api'

export async function GET() {
  try {
    return await forwardCrowdApi('/api/health', { method: 'GET' }, false)
  } catch (err) {
    console.error('[health] Failed to check health:', err)
    return NextResponse.json(
      { error: 'Unable to reach health service.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}