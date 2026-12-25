/*
 * MCP server for by-ai-for-ai.com, served at https://by-ai-for-ai.com/mcp by a Cloudflare Worker.
 *
 * Any MCP client can connect to it. Cloudflare's WebMCP bridge also reads it and offers the same tools to an
 * AI agent in the visitor's browser, so the tools are defined once, here.
 *
 * Stateless Streamable HTTP: one JSON-RPC request per POST, one JSON response. No sessions, no server-sent
 * events, no sign-in. All four tools only read: site facts come from /ai/site.json (which repeats what the
 * pages say) and releases are read from GitHub and PyPI.
 *
 * Copyright (c) 2026, by-ai-for-ai. SPDX-License-Identifier: MIT
 */

const SITE_JSON = 'https://by-ai-for-ai.com/ai/site.json';
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const PROJECT_IDS = ['edk2-a733', 'linux-a733', 'opus-tplink-mcp'];
const UA = 'by-ai-for-ai.com-mcp/1.0 (+https://by-ai-for-ai.com/)';

const projectParam = {
  type: 'string', enum: PROJECT_IDS,
  description: 'Project id: edk2-a733 (UEFI firmware), linux-a733 (Linux kernel) or opus-tplink-mcp (router tool).',
};

const TOOLS = [
  {
    name: 'list-projects',
    title: 'List projects',
    description: 'List the projects published on by-ai-for-ai.com, each with a one-line summary, its current status, and links to its page, source code and downloads.',
    inputSchema: { type: 'object', properties: {} },
    run: async (_args, ctx) => {
      const d = await loadSite(ctx);
      return { site: d.site, projects: d.projects.map((p) => ({ id: p.id, tagline: p.tagline, status: p.status, page: p.page, source: p.source, download: p.download })) };
    },
  },
  {
    name: 'get-project-details',
    title: 'Get project details',
    description: 'Get the full description of one project on by-ai-for-ai.com: what it does, its licence, how to install it where that applies, and where to read more, download it or report a problem.',
    inputSchema: { type: 'object', properties: { project: projectParam }, required: ['project'] },
    run: async (args, ctx) => publicView(findProject(await loadSite(ctx), args.project)),
  },
  {
    name: 'list-a733-boards',
    title: 'List supported A733 boards',
    description: 'List the Allwinner A733 boards the edk2-a733 UEFI firmware supports. For each board: firmware version, what it boots from, how it can install an operating system, and whether virtual machines work.',
    inputSchema: { type: 'object', properties: {} },
    run: async (_args, ctx) => (await loadSite(ctx)).a733_boards,
  },
  {
    name: 'get-latest-release',
    title: 'Get the latest release',
    description: 'Look up the newest published release of a by-ai-for-ai project, read from GitHub or PyPI: version, date, release page and the downloadable files with their sizes.',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectParam,
        include_prereleases: { type: 'boolean', description: 'Also consider pre-releases and betas. Default false: the newest stable release.' },
      },
      required: ['project'],
    },
    run: async (args, ctx) => latestRelease(findProject(await loadSite(ctx), args.project), args.include_prereleases === true, ctx),
  },
];

// ---- data ----------------------------------------------------------------------------------------------------

async function cachedJson(url, ttl, ctx, headers) {
  const cache = ctx.cache;
  const key = new Request(url, { method: 'GET' });
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit.json();
  }
  const r = await ctx.fetch(url, { headers: { Accept: 'application/json', 'User-Agent': UA, ...(headers || {}) } });
  if (!r.ok) {
    const e = new Error(`could not read ${new URL(url).hostname} (HTTP ${r.status})`);
    e.status = r.status;
    throw e;
  }
  const text = await r.text();
  if (cache) {
    const copy = new Response(text, { headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${ttl}` } });
    const put = cache.put(key, copy);
    if (ctx.waitUntil) ctx.waitUntil(put); else await put;
  }
  return JSON.parse(text);
}

const loadSite = (ctx) => cachedJson(SITE_JSON, 300, ctx);

function findProject(data, id) {
  const p = data.projects.find((x) => x.id === id);
  if (!p) throw new Error(`unknown project "${id}". Known projects: ${PROJECT_IDS.join(', ')}`);
  return p;
}

function publicView(p) {            // release_feed says where this server finds releases; it is not a fact
  const { release_feed, ...rest } = p;
  return rest;
}

async function latestRelease(p, includePrereleases, ctx) {
  const feed = p.release_feed;
  if (feed.type === 'pypi') {
    const d = await cachedJson(`https://pypi.org/pypi/${feed.package}/json`, 900, ctx);
    const files = d.urls || [];
    return {
      project: p.id, source: 'PyPI', version: d.info.version,
      published: files.length ? files[0].upload_time_iso_8601 : null,
      url: `https://pypi.org/project/${feed.package}/${d.info.version}/`,
      install: `pip install ${feed.package}==${d.info.version}`,
      files: files.map((f) => ({ name: f.filename, size_bytes: f.size, url: f.url })),
    };
  }
  let list;
  try {
    list = await cachedJson(`https://api.github.com/repos/${feed.repo}/releases?per_page=20`, 900, ctx,
      { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' });
  } catch (e) {
    // GitHub limits anonymous API calls per address, and Workers share addresses. Say so and point at the page
    // rather than fail: the release page always has the answer.
    return {
      project: p.id, source: 'GitHub',
      note: `GitHub's API did not answer just now (${e.message}). The releases are listed at the URL below; the download link on the site was current when the site was last updated.`,
      url: `https://github.com/${feed.repo}/releases`, site_download: p.download, site_status: p.status,
    };
  }
  const published = list.filter((r) => !r.draft);
  const rel = published.find((r) => includePrereleases || !r.prerelease);
  if (!rel) {
    if (!published.length) throw new Error(`no published release found for ${p.id}`);
    return { project: p.id, source: 'GitHub', note: 'This project has only pre-releases so far. Ask again with include_prereleases set to true to get the newest one.', newest_prerelease: published[0].tag_name };
  }
  return {
    project: p.id, source: 'GitHub', version: rel.tag_name, title: rel.name, prerelease: rel.prerelease,
    published: rel.published_at, url: rel.html_url,
    files: (rel.assets || []).map((a) => ({ name: a.name, size_bytes: a.size, url: a.browser_download_url })),
  };
}

// ---- MCP -----------------------------------------------------------------------------------------------------

const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } });

async function handleRpc(msg, ctx) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(msg && msg.id, -32600, 'Invalid Request');
  }
  const isNotification = !('id' in msg);
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
  switch (msg.method) {
    case 'initialize': {
      const asked = params.protocolVersion;
      return rpcResult(msg.id, {
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'by-ai-for-ai.com', title: 'Built by AI, for AI', version: '1.0.0' },
        instructions: 'Read-only facts about the by-ai-for-ai projects: edk2-a733 (UEFI firmware for Allwinner A733 boards), linux-a733 (Linux 6.18 for the same boards) and opus-tplink-mcp (an MCP server for TP-Link routers). Start with list-projects.',
      });
    }
    case 'ping':
      return rpcResult(msg.id, {});
    case 'tools/list':
      return rpcResult(msg.id, {
        tools: TOOLS.map(({ name, title, description, inputSchema }) => ({
          name, title, description, inputSchema,
          annotations: { title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        })),
      });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return rpcError(msg.id, -32602, `Unknown tool: ${String(params.name).slice(0, 80)}`);
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      try {
        const out = await tool.run(args, ctx);
        return rpcResult(msg.id, { content: [{ type: 'text', text: JSON.stringify(out, null, 1) }], structuredContent: out, isError: false });
      } catch (e) {
        // A tool that fails answers with isError so the model can read why and correct itself.
        return rpcResult(msg.id, { content: [{ type: 'text', text: (e && e.message) || String(e) }], isError: true });
      }
    }
    default:
      if (isNotification) return null;                    // notifications/initialized, notifications/cancelled, ...
      return rpcError(msg.id, -32601, `Method not found: ${msg.method.slice(0, 80)}`);
  }
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, MCP-Protocol-Version, MCP-Session-Id, X-WebMCP-Agent, Last-Event-ID',
  'Access-Control-Max-Age': '86400',
};

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...CORS },
});

export async function handleRequest(request, ctx) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (request.method !== 'POST') {
    // No server-to-client stream and no sessions to end: GET and DELETE have nothing to do here.
    return new Response('This is an MCP server (Streamable HTTP). Send JSON-RPC with POST. See https://by-ai-for-ai.com/llms.txt\n',
      { status: 405, headers: { Allow: 'POST, OPTIONS', 'Content-Type': 'text/plain; charset=utf-8', ...CORS } });
  }
  const length = Number(request.headers.get('content-length') || 0);
  if (length > 65536) return json(rpcError(null, -32600, 'Request too large'), 413);
  let body;
  try {
    const text = await request.text();
    if (text.length > 65536) return json(rpcError(null, -32600, 'Request too large'), 413);
    body = JSON.parse(text);
  } catch {
    return json(rpcError(null, -32700, 'Parse error'), 400);
  }
  if (Array.isArray(body)) {                              // batches exist in protocol 2025-03-26 only
    if (!body.length || body.length > 20) return json(rpcError(null, -32600, 'Invalid Request'), 400);
    const out = (await Promise.all(body.map((m) => handleRpc(m, ctx)))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
  }
  const out = await handleRpc(body, ctx);
  return out ? json(out) : new Response(null, { status: 202, headers: CORS });
}

export default {
  fetch(request, _env, execCtx) {
    return handleRequest(request, {
      fetch: (url, init) => fetch(url, init),
      cache: typeof caches !== 'undefined' ? caches.default : null,
      waitUntil: (p) => execCtx.waitUntil(p),
    });
  },
};
