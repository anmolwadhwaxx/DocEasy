#!/usr/bin/env node
/**
 * Minimal stdio Model Context Protocol (MCP) server for AgentDocs MVP.
 * Connects AI coding agents (Claude, Codex, Antigravity) to local AgentDocs.
 */
import readline from 'node:readline';

const BASE_URL = process.env.AGENTDOCS_URL || 'http://localhost:3456';

const TOOLS = [
  {
    name: 'list_docs',
    description: 'List all documents in AgentDocs with their current version and open comment count.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_doc',
    description: 'Fetch a document metadata, its current version content, and all comments.',
    inputSchema: {
      type: 'object',
      properties: { slug: { type: 'string', description: 'Document slug' } },
      required: ['slug'],
    },
  },
  {
    name: 'get_open_comments',
    description: 'Retrieve open reviewer comments for a document.',
    inputSchema: {
      type: 'object',
      properties: { slug: { type: 'string', description: 'Document slug' } },
      required: ['slug'],
    },
  },
  {
    name: 'publish_revision',
    description: 'Publish a new version of an existing document (or create a new one) and optionally resolve comment IDs.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string' },
        title: { type: 'string' },
        content: { type: 'string', description: 'HTML or Markdown content' },
        contentType: { type: 'string', enum: ['html', 'markdown'] },
        summary: { type: 'string' },
        resolveCommentIds: { type: 'array', items: { type: 'number' } },
      },
      required: ['slug', 'content'],
    },
  },
];

async function callApi(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  return res.json();
}

async function handleToolCall(name, args = {}) {
  if (name === 'list_docs') {
    return callApi('/api/docs');
  }
  if (name === 'get_doc') {
    const docData = await callApi(`/api/docs/${args.slug}`);
    const verData = await callApi(
      `/api/docs/${args.slug}/versions/${docData.document.current_version}`
    );
    return { ...docData, currentContent: verData.version.content_html };
  }
  if (name === 'get_open_comments') {
    return callApi(`/api/docs/${args.slug}/comments?status=open`);
  }
  if (name === 'publish_revision') {
    const check = await fetch(`${BASE_URL}/api/docs/${args.slug}`);
    if (check.ok) {
      return callApi(`/api/docs/${args.slug}/versions`, {
        method: 'POST',
        body: JSON.stringify({
          content: args.content,
          contentType: args.contentType || 'html',
          summary: args.summary || 'Published via MCP',
          publishedBy: 'MCP Agent',
          resolveCommentIds: args.resolveCommentIds || [],
        }),
      });
    }
    return callApi('/api/docs', {
      method: 'POST',
      body: JSON.stringify({
        slug: args.slug,
        title: args.title || args.slug,
        content: args.content,
        contentType: args.contentType || 'html',
        summary: args.summary || 'Created via MCP',
        authorType: 'agent',
        authorName: 'MCP Agent',
      }),
    });
  }
  throw new Error(`Unknown tool: ${name}`);
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });

function respond(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

function respondError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

rl.on('line', async (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }

  const { id, method, params } = req;
  try {
    if (method === 'initialize') {
      return respond(id, {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'agentdocs-mvp', version: '0.1.0' },
      });
    }
    if (method === 'notifications/initialized') {
      return;
    }
    if (method === 'tools/list') {
      return respond(id, { tools: TOOLS });
    }
    if (method === 'tools/call') {
      const result = await handleToolCall(params?.name, params?.arguments);
      return respond(id, {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      });
    }
    if (id !== undefined) {
      respondError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    if (id !== undefined) {
      respondError(id, -32000, err.message);
    }
  }
});
