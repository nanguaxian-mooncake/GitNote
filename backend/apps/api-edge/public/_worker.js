// Fixed ingress -> gitnote-api only. Keep forwarding generic: no API logic, caching, CORS rewriting, or external proxy fetches.
const ERROR_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function errorResponse(status, code, message) {
  const requestId = `edge_${crypto.randomUUID()}`;
  return new Response(
    JSON.stringify({ error: { code, message, request_id: requestId } }),
    { status, headers: { ...ERROR_HEADERS, 'X-Request-Id': requestId } },
  );
}

export default {
  async fetch(request, env) {
    if (!env.API) {
      return errorResponse(503, 'API_BINDING_UNAVAILABLE', '服务暂时不可用，请稍后重试');
    }
    try {
      return await env.API.fetch(request);
    } catch (error) {
      console.error('api-edge: service binding request failed', error instanceof Error ? error.name : 'unknown');
      return errorResponse(502, 'API_UPSTREAM_ERROR', '服务暂时不可用，请稍后重试');
    }
  },
};
