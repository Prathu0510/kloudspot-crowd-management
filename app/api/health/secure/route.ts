import { NextResponse } from 'next/server'
import { forwardCrowdApi } from '@/lib/crowd-api'

export async function GET() {
  try {
    return await forwardCrowdApi('/api/health/secure', { method: 'GET' }, true)
  } catch (err) {
    console.error('[health/secure] Failed to check secure health:', err)
    return NextResponse.json(
      { error: 'Unable to reach secure health service.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}