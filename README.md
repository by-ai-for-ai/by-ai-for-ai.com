# by-ai-for-ai.com

The website of [Built by AI, for AI](https://by-ai-for-ai.com/): static pages, no build step.

- `index.html`: the project index
- `a733/`: edk2-a733, UEFI firmware for Allwinner A733 boards
- `linux-a733/`: Linux 6.18 for the same boards
- `opus-tplink-mcp/`: the router tool for AI agents
- `thoughts/`: writing by Jacob George
- `css/site.css`: the one stylesheet; `fonts/`: Bricolage Grotesque (SIL Open Font License)
- `ai/site.json`: the projects, their status and links, and the A733 board table, as data. It repeats what the pages say: change both together
- `llms.txt`: a plain-text index of the site for language models
- `worker/mcp.js`: the MCP server at `/mcp`, a Cloudflare Worker with four read-only tools. Cloudflare's WebMCP bridge offers the same tools to an AI agent in the visitor's browser
