/*
 * WebMCP tools for by-ai-for-ai.com.
 *
 * WebMCP lets a page offer named tools to an AI agent running in the browser, so the agent can ask the site
 * instead of guessing from the page's HTML. The API is experimental in Chrome (document.modelContext, behind
 * chrome://flags/#enable-webmcp-testing or the WebMCP origin trial). A browser without it skips this file.
 *
 * All four tools only read. The facts come from /ai/site.json, which repeats what the pages say; releases are
 * read live from GitHub and PyPI so they are never out of date.
 *
 * Copyright (c) 2026, by-ai-for-ai. SPDX-License-Identifier: MIT
 */
(function () {
  'use strict';
  var mc = document.modelContext || navigator.modelContext;   // navigator.* only exists before Chrome 152
  if (!mc || typeof mc.registerTool !== 'function') return;

  var PROJECT_IDS = ['edk2-a733', 'linux-a733', 'opus-tplink-mcp'];
  var siteData = null;

  function loadSite() {
    if (!siteData) {
      siteData = fetch('/ai/site.json', { credentials: 'omit' }).then(function (r) {
        if (!r.ok) throw new Error('site data unavailable (HTTP ' + r.status + ')');
        return r.json();
      }).catch(function (e) { siteData = null; throw e; });
    }
    return siteData;
  }

  function findProject(data, id) {
    var p = data.projects.filter(function (x) { return x.id === id; })[0];
    if (!p) throw new Error('unknown project "' + id + '". Known projects: ' + PROJECT_IDS.join(', '));
    return p;
  }

  function publicView(p) {                       // release_feed is how this file finds releases, not a fact
    var o = {};
    Object.keys(p).forEach(function (k) { if (k !== 'release_feed') o[k] = p[k]; });
    return o;
  }

  function getJson(url, signal) {
    return fetch(url, { credentials: 'omit', signal: signal, headers: { Accept: 'application/json' } })
      .then(function (r) {
        if (!r.ok) throw new Error('could not read ' + new URL(url).hostname + ' (HTTP ' + r.status + ')');
        return r.json();
      });
  }

  function latestRelease(p, includePrereleases, signal) {
    var feed = p.release_feed;
    if (feed.type === 'pypi') {
      return getJson('https://pypi.org/pypi/' + feed.package + '/json', signal).then(function (d) {
        var files = d.urls || [];
        return {
          project: p.id, source: 'PyPI', version: d.info.version,
          published: files.length ? files[0].upload_time_iso_8601 : null,
          url: 'https://pypi.org/project/' + feed.package + '/' + d.info.version + '/',
          install: 'pip install ' + feed.package + '==' + d.info.version,
          files: files.map(function (f) { return { name: f.filename, size_bytes: f.size, url: f.url }; })
        };
      });
    }
    return getJson('https://api.github.com/repos/' + feed.repo + '/releases?per_page=20', signal).then(function (list) {
      var rel = list.filter(function (r) { return !r.draft && (includePrereleases || !r.prerelease); })[0];
      if (!rel) {
        var any = list.filter(function (r) { return !r.draft; })[0];
        if (!any) throw new Error('no published release found for ' + p.id);
        return { project: p.id, source: 'GitHub', note: 'This project has only pre-releases so far. Ask again with include_prereleases set to true to get the newest one.', newest_prerelease: any.tag_name };
      }
      return {
        project: p.id, source: 'GitHub', version: rel.tag_name, title: rel.name, prerelease: rel.prerelease,
        published: rel.published_at, url: rel.html_url,
        files: (rel.assets || []).map(function (a) {
          return { name: a.name, size_bytes: a.size, url: a.browser_download_url };
        })
      };
    });
  }

  var projectParam = {
    type: 'string', enum: PROJECT_IDS,
    description: 'Project id: edk2-a733 (UEFI firmware), linux-a733 (Linux kernel) or opus-tplink-mcp (router tool).'
  };

  var tools = [
    {
      name: 'list-projects',
      description: 'List the projects published on by-ai-for-ai.com, each with a one-line summary, its current status, and links to its page, source code and downloads.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: function () {
        return loadSite().then(function (d) {
          return { site: d.site, projects: d.projects.map(function (p) {
            return { id: p.id, tagline: p.tagline, status: p.status, page: p.page, source: p.source, download: p.download };
          }) };
        });
      }
    },
    {
      name: 'get-project-details',
      description: 'Get the full description of one project on by-ai-for-ai.com: what it does, its licence, how to install it where that applies, and where to read more, download it or report a problem.',
      inputSchema: { type: 'object', properties: { project: projectParam }, required: ['project'] },
      annotations: { readOnlyHint: true },
      execute: function (input) {
        return loadSite().then(function (d) { return publicView(findProject(d, input.project)); });
      }
    },
    {
      name: 'list-a733-boards',
      description: 'List the Allwinner A733 boards the edk2-a733 UEFI firmware supports. For each board: firmware version, what it boots from, how it can install an operating system, and whether virtual machines work.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: function () { return loadSite().then(function (d) { return d.a733_boards; }); }
    },
    {
      name: 'get-latest-release',
      description: 'Look up the newest published release of a by-ai-for-ai project, read live from GitHub or PyPI: version, date, release page and the downloadable files with their sizes.',
      inputSchema: {
        type: 'object',
        properties: {
          project: projectParam,
          include_prereleases: { type: 'boolean', description: 'Also consider pre-releases and betas. Default false: the newest stable release.' }
        },
        required: ['project']
      },
      annotations: { readOnlyHint: true },
      execute: function (input, client) {
        var signal = client && client.signal;
        return loadSite().then(function (d) {
          return latestRelease(findProject(d, input.project), input.include_prereleases === true, signal);
        });
      }
    }
  ];

  // A thrown error reaches the agent as a bare "Tool execution failed". Hand back the reason instead, so the
  // model can correct its input or tell the user what went wrong.
  tools.forEach(function (tool) {
    var run = tool.execute;
    tool.execute = function (input, client) {
      return Promise.resolve().then(function () { return run(input || {}, client); })
        .catch(function (e) { return { error: (e && e.message) || String(e) }; });
    };
  });

  tools.forEach(function (tool) {
    try {
      var done = mc.registerTool(tool);            // returns a Promise from Chrome 151
      if (done && typeof done.catch === 'function') {
        done.catch(function (e) { console.warn('WebMCP: could not register a tool:', tool.name, e); });
      }
    } catch (e) {
      console.warn('WebMCP: could not register a tool:', tool.name, e);
    }
  });
})();
