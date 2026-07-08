// Cloudflare Pages Function — production equivalent of the vite dev proxy
// (see vite.config.js). NMDB (nmdb.eu) does not send Access-Control-Allow-Origin,
// so a static-hosted build cannot fetch it directly from the browser; this
// function re-hosts /api/nmdb/* as a same-origin passthrough to
// https://www.nmdb.eu/nest/*. Deploy target must support Pages Functions
// (Cloudflare Pages) — plain static hosts (GitHub Pages, S3, etc.) cannot
// run this and the app will honestly fall back to SIMULATION mode instead.
export async function onRequest(context) {
  const { request, params } = context;
  const pathSegs = Array.isArray(params.path) ? params.path.join('/') : (params.path || '');
  const incoming = new URL(request.url);
  const target = new URL(`https://www.nmdb.eu/nest/${pathSegs}`);
  target.search = incoming.search;

  const upstreamReq = new Request(target.toString(), {
    method: request.method,
    headers: { 'User-Agent': 'cosmic-ray-globe/1.0 (+https://earthsensing.co.jp/)' },
  });

  try {
    const resp = await fetch(upstreamReq, { cf: { cacheTtl: 30 } });
    const body = await resp.text();
    return new Response(body, {
      status: resp.status,
      headers: {
        'Content-Type': resp.headers.get('Content-Type') || 'text/plain; charset=UTF-8',
        'Cache-Control': 'public, max-age=30',
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch (err) {
    return new Response(`Upstream NMDB fetch failed: ${err.message}`, { status: 502 });
  }
}
