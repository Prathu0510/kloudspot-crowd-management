import { NextResponse } from 'next/server'
import { forwardCrowdApi } from '@/lib/crowd-api'

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(id)) {
    return NextResponse.json(
      { error: 'Invalid site ID.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  try {
    return await forwardCrowdApi(`/api/sites/${encodeURIComponent(id)}`, { method: 'GET' }, true)
  } catch (err) {
    console.error(`[sites/${id}] Failed to load site details:`, err)
    return NextResponse.json(
      { error: 'Unable to reach site details service.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}