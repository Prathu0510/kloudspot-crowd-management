import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'

export async function POST() {
  try {
    const cookieStore = await cookies()
    cookieStore.delete('crowd_session')
    return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    console.error('[auth/logout] Failed to clear session cookie:', err)
    return NextResponse.json(
      { ok: false, error: 'Unable to clear session.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}