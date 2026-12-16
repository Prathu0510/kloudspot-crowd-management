import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'

export async function GET() {
  try {
    const session = (await cookies()).get('crowd_session')
    return NextResponse.json(
      { authenticated: Boolean(session?.value) },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (err) {
    console.error('[auth/session] Failed to read session cookie:', err)
    return NextResponse.json(
      { authenticated: false, error: 'Unable to read session.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}