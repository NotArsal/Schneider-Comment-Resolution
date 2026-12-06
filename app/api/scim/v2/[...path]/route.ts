// Account provisioning for the identity provider. The rules are in lib/scim.ts; there is no session here, only its token.
import { scim } from '@/lib/scim.ts';
import { clientIp } from '@/lib/session.ts';

const MAX = 256 * 1024;

async function handle(req: Request): Promise<Response> {
  const authorization = req.headers.get('authorization');
  const length = Number(req.headers.get('content-length') ?? NaN);
  const body = req.method === 'GET' || req.method === 'DELETE' || !authorization || !(length <= MAX) ? undefined : await req.json().catch(() => undefined);
  const r = await scim(req.method, new URL(req.url), body, authorization, await clientIp());
  return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/scim+json', 'Cache-Control': 'no-store' } });
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
