export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/api/social/status") {
      if (request.method !== "GET") return new Response(null, {status: 405, headers: {Allow: "GET"}});
      return Response.json({runtime: true, configured: Boolean(env.META_PAGE_ACCESS_TOKEN)}, {headers: {"Cache-Control": "no-store"}});
    }
    if (path.startsWith("/api/")) return new Response("Not found", {status: 404});
    return env.ASSETS.fetch(request);
  }
};
