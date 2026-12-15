#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const BASE_URL = process.env.AGENTDOCS_URL || 'http://localhost:3456';
const [, , command, ...args] = process.argv;

async function api(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) {
    console.error(`Error (${res.status}):`, data.error || data);
    process.exit(1);
  }
  return data;
}

function getFlag(name) {
  const idx = args.indexOf(name);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : null;
}

async function main() {
  if (!command || command === 'help') {
    console.log(`AgentDocs CLI (${BASE_URL})
Commands:
  list
  read <slug>
  comments <slug> [--status open|resolved]
  publish <slug> --title "Title" --file path/to/doc.html [--type html|markdown] [--summary "..."] [--resolve 1,2]
`);
    return;
  }

  if (command === 'list') {
    const { documents } = await api('/api/docs');
    for (const d of documents) {
      console.log(`- ${d.slug} (v${d.current_version}, open comments: ${d.open_comments}) — ${d.title}`);
    }
    return;
  }

  if (command === 'read') {
    const slug = args[0];
    if (!slug) throw new Error('Usage: read <slug>');
    const { document } = await api(`/api/docs/${slug}`);
    const { version } = await api(`/api/docs/${slug}/versions/${document.current_version}`);
    console.log(`# ${document.title} (v${document.current_version})\n`);
    console.log(version.content_html);
    return;
  }

  if (command === 'comments') {
    const slug = args[0];
    if (!slug) throw new Error('Usage: comments <slug>');
    const status = getFlag('--status');
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    const { comments } = await api(`/api/docs/${slug}/comments${qs}`);
    if (comments.length === 0) {
      console.log('No comments found.');
      return;
    }
    for (const c of comments) {
      console.log(`[#${c.id}] (${c.status}) ${c.author_name} on v${c.version_number}: ${c.body}`);
      if (c.selected_text) console.log(`    Selected: "${c.selected_text}"`);
    }
    return;
  }

  if (command === 'publish') {
    const slug = args[0];
    const file = getFlag('--file');
    if (!slug || !file) {
      throw new Error('Usage: publish <slug> --file <path> [--title "..."] [--type html|markdown]');
    }
    const content = readFileSync(file, 'utf8');
    const title = getFlag('--title') || slug;
    const contentType = getFlag('--type') || (file.endsWith('.md') ? 'markdown' : 'html');
    const summary = getFlag('--summary') || 'Published via AgentDocs CLI';
    const resolveRaw = getFlag('--resolve');
    const resolveCommentIds = resolveRaw
      ? resolveRaw.split(',').map((s) => Number(s.trim())).filter(Boolean)
      : [];

    const check = await fetch(`${BASE_URL}/api/docs/${slug}`);
    if (check.ok) {
      const out = await api(`/api/docs/${slug}/versions`, {
        method: 'POST',
        body: JSON.stringify({
          content,
          contentType,
          summary,
          publishedBy: 'Agent CLI',
          resolveCommentIds,
        }),
      });
      console.log(`Published ${out.slug} v${out.version}`);
    } else {
      const out = await api('/api/docs', {
        method: 'POST',
        body: JSON.stringify({
          slug,
          title,
          content,
          contentType,
          summary,
          authorType: 'agent',
          authorName: 'Agent CLI',
        }),
      });
      console.log(`Created ${out.slug} v${out.version}`);
    }
    return;
  }

  console.error(`Unknown command: ${command}`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
