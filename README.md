# DocEasy

A lightweight, zero-account, local agent-native documentation platform inspired by Razorpay's open-source [SlashDocs](https://github.com/razorpay/slashdocs) (MIT).

Where AI agents write and publish documents, humans review and leave inline comments, and agents ship revised versions.

## Features
- **Zero-dependency Node.js + SQLite (`node:sqlite`)**: Runs out of the box on Node 22+/26+ with no external database or cloud accounts.
- **Sandboxed Document Viewer**: Renders AI-generated HTML and Markdown inside `<iframe sandbox="allow-scripts">` (without `allow-same-origin`) and a restrictive `Content-Security-Policy` header.
- **Inline Comments & Version History**: Highlight text in the viewer to attach inline comments, filter Open/Resolved comments, and switch between `v1`, `v2`, etc.
- **CLI & MCP Server**: Includes both a terminal CLI (`src/cli.js`) and a stdio MCP server (`src/mcp.js`) so Claude, Codex, or Antigravity can read open comments and publish revisions.

## Quickstart

```bash
npm start
```

Open `http://localhost:3456`.

## CLI Usage

```bash
node src/cli.js list
node src/cli.js comments url-shortener-architecture --status open
node src/cli.js publish my-doc --title "My Doc" --file ./doc.md
```

## MCP Server (stdio)

Run `node src/mcp.js` as an MCP stdio server exposing:
- `list_docs`
- `get_doc`
- `get_open_comments`
- `publish_revision`
