import { NextRequest } from 'next/server';
import { neonAuth } from '@/lib/neon-compat';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const body = await req.text();
  return neonAuth('token?grant_type=refresh_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
}
