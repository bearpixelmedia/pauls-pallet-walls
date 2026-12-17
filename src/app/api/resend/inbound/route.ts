import { Resend } from 'resend';
import { handleInbound } from '@/lib/inbound-forward.mjs';

export async function POST(request: Request) {
  return handleInbound(request, { env: process.env, makeClient: (key: string) => new Resend(key) });
}

