// System Health heartbeats for edge functions that otherwise log nothing.
// Spec: Product Spec/system-health-spec.md §5.2. Schema: add_system_health_phase2.sql.
//
//   import { beatOk, beatError } from '../_shared/heartbeat.ts';
//   beatOk('monday-webhook');               // after real work succeeded
//   beatError('monday-webhook', err);       // in the catch
//
// One RPC (integration_beat) per call, sent in the background with the service
// role key. It never throws and never delays the response: a heartbeat that
// fails to record only costs a gap on the System Health page.

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

function send(source: string, error: string | null): void {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return;
  const p = fetch(`${url}/rest/v1/rpc/integration_beat`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_source: source, p_error: error }),
    signal: AbortSignal.timeout(5_000),
  })
    .then((res) => res.body?.cancel())
    .catch((e) => console.warn(`[heartbeat] ${source}:`, e instanceof Error ? e.message : e));
  if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(p);
}

export function beatOk(source: string): void {
  send(source, null);
}

export function beatError(source: string, err: unknown): void {
  const msg = (err instanceof Error ? err.message : String(err)).slice(0, 500) || 'Unknown error';
  send(source, msg);
}

/**
 * Wrap a serve() handler: a 2xx response records a success, a 5xx response or a
 * thrown error records an error (with the response's error text when it has one).
 * Preflights and 4xx client errors record nothing.
 *
 *   serve(withHeartbeat('dtools-list-projects', async (req) => { ... }));
 */
export function withHeartbeat(
  source: string,
  handler: (req: Request) => Response | Promise<Response>,
): (req: Request) => Promise<Response> {
  return async (req: Request) => {
    if (req.method === 'OPTIONS') return handler(req);
    let res: Response;
    try {
      res = await handler(req);
    } catch (e) {
      beatError(source, e);
      throw e;
    }
    if (res.status >= 500) {
      const text = await res.clone().text().catch(() => '');
      let msg = `HTTP ${res.status}`;
      try {
        const j = JSON.parse(text);
        if (j?.error) msg += `: ${typeof j.error === 'string' ? j.error : JSON.stringify(j.error)}`;
      } catch { if (text) msg += `: ${text.slice(0, 300)}`; }
      beatError(source, msg);
    } else if (res.status < 300) {
      beatOk(source);
    }
    return res;
  };
}
