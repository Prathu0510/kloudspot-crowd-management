import { NextResponse } from 'next/server'
import { forwardCrowdApi } from '@/lib/crowd-api'

export async function GET() {
  try {
    return await forwardCrowdApi('/api/sites', { method: 'GET' }, true)
  } catch (err) {
    console.error('[sites] Failed to load sites:', err)
    return NextResponse.json(
      { error: 'Unable to reach sites service.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}