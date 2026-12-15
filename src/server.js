import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import db from './db.js';
import { markdownToHtml } from './markdown.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, '..', 'public');
const PORT = Number(process.env.PORT || 3456);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function slugify(input) {
  return String(input || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || `doc-${Date.now()}`;
}

const SELECTION_BRIDGE_SCRIPT = `
<script>
  (function() {
    function notifySelection() {
      var sel = window.getSelection ? window.getSelection().toString().trim() : '';
      window.parent.postMessage({ type: 'agentdocs:selection', text: sel }, '*');
    }
    document.addEventListener('mouseup', notifySelection);
    document.addEventListener('keyup', notifySelection);
  })();
</script>
`;

function injectSelectionBridge(html) {
  if (html.includes('</body>')) {
    return html.replace('</body>', `${SELECTION_BRIDGE_SCRIPT}</body>`);
  }
  return `${html}\n${SELECTION_BRIDGE_SCRIPT}`;
}

function getDocumentBySlug(slug) {
  return db.prepare('SELECT * FROM documents WHERE slug = ?').get(slug);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const method = req.method || 'GET';

  try {
    // 1. Sandboxed document render endpoint
    const renderMatch = pathname.match(/^\/render\/([^/]+)\/(\d+)$/);
    if (method === 'GET' && renderMatch) {
      const slug = decodeURIComponent(renderMatch[1]);
      const versionNumber = Number(renderMatch[2]);
      const doc = getDocumentBySlug(slug);
      if (!doc) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Document not found');
      }
      const ver = db
        .prepare('SELECT * FROM versions WHERE document_id = ? AND version_number = ?')
        .get(doc.id, versionNumber);
      if (!ver) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Version not found');
      }

      const rawHtml =
        ver.content_type === 'markdown' ? markdownToHtml(ver.content_html) : ver.content_html;
      const htmlWithBridge = injectSelectionBridge(rawHtml);

      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; script-src 'unsafe-inline';",
      });
      return res.end(htmlWithBridge);
    }

    // 2. API: List documents
    if (method === 'GET' && pathname === '/api/docs') {
      const docs = db
        .prepare(`
          SELECT d.*,
            (SELECT COUNT(*) FROM comments c WHERE c.document_id = d.id AND c.status = 'open') AS open_comments
          FROM documents d
          ORDER BY d.updated_at DESC, d.id DESC
        `)
        .all();
      return sendJson(res, 200, { documents: docs });
    }

    // 3. API: Create/publish document
    if (method === 'POST' && pathname === '/api/docs') {
      const body = await readJsonBody(req);
      const title = String(body.title || '').trim();
      const content = String(body.content || '').trim();
      if (!title || !content) {
        return sendJson(res, 400, { error: 'Both title and content are required.' });
      }
      const slug = slugify(body.slug || title);
      const contentType = body.contentType === 'markdown' ? 'markdown' : 'html';
      const authorType = body.authorType === 'human' ? 'human' : 'agent';
      const authorName = String(body.authorName || (authorType === 'agent' ? 'AI Agent' : 'Author'));
      const summary = String(body.summary || 'Initial version');

      const existing = getDocumentBySlug(slug);
      if (existing) {
        const nextVersion = existing.current_version + 1;
        db.prepare(`
          INSERT INTO versions (document_id, version_number, content_html, content_type, summary, published_by)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(existing.id, nextVersion, content, contentType, summary, authorName);

        db.prepare(`
          UPDATE documents SET title = ?, current_version = ?, updated_at = datetime('now')
          WHERE id = ?
        `).run(title, nextVersion, existing.id);

        return sendJson(res, 200, { slug, version: nextVersion });
      }

      const result = db
        .prepare(`
          INSERT INTO documents (slug, title, author_type, author_name, current_version)
          VALUES (?, ?, ?, ?, 1)
        `)
        .run(slug, title, authorType, authorName);

      db.prepare(`
        INSERT INTO versions (document_id, version_number, content_html, content_type, summary, published_by)
        VALUES (?, 1, ?, ?, ?, ?)
      `).run(result.lastInsertRowid, content, contentType, summary, authorName);

      return sendJson(res, 201, { slug, version: 1 });
    }

    // 4. API: Get single document + versions + comments
    const docMatch = pathname.match(/^\/api\/docs\/([^/]+)$/);
    if (method === 'GET' && docMatch) {
      const slug = decodeURIComponent(docMatch[1]);
      const doc = getDocumentBySlug(slug);
      if (!doc) return sendJson(res, 404, { error: 'Document not found' });

      const versions = db
        .prepare(`
          SELECT id, version_number, content_type, summary, published_by, created_at
          FROM versions WHERE document_id = ? ORDER BY version_number DESC
        `)
        .all(doc.id);

      const comments = db
        .prepare(`
          SELECT * FROM comments WHERE document_id = ? ORDER BY created_at ASC, id ASC
        `)
        .all(doc.id);

      return sendJson(res, 200, { document: doc, versions, comments });
    }

    // 5. API: Get specific version raw content
    const verGetMatch = pathname.match(/^\/api\/docs\/([^/]+)\/versions\/(\d+)$/);
    if (method === 'GET' && verGetMatch) {
      const slug = decodeURIComponent(verGetMatch[1]);
      const versionNumber = Number(verGetMatch[2]);
      const doc = getDocumentBySlug(slug);
      if (!doc) return sendJson(res, 404, { error: 'Document not found' });

      const ver = db
        .prepare('SELECT * FROM versions WHERE document_id = ? AND version_number = ?')
        .get(doc.id, versionNumber);
      if (!ver) return sendJson(res, 404, { error: 'Version not found' });

      return sendJson(res, 200, { version: ver });
    }

    // 6. API: Publish new version (optionally resolve comments)
    const verPostMatch = pathname.match(/^\/api\/docs\/([^/]+)\/versions$/);
    if (method === 'POST' && verPostMatch) {
      const slug = decodeURIComponent(verPostMatch[1]);
      const doc = getDocumentBySlug(slug);
      if (!doc) return sendJson(res, 404, { error: 'Document not found' });

      const body = await readJsonBody(req);
      const content = String(body.content || '').trim();
      if (!content) return sendJson(res, 400, { error: 'content is required.' });

      const contentType = body.contentType === 'markdown' ? 'markdown' : 'html';
      const publishedBy = String(body.publishedBy || 'AI Agent');
      const summary = String(body.summary || 'Agent revision');
      const nextVersion = doc.current_version + 1;

      db.prepare(`
        INSERT INTO versions (document_id, version_number, content_html, content_type, summary, published_by)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(doc.id, nextVersion, content, contentType, summary, publishedBy);

      db.prepare(`
        UPDATE documents SET current_version = ?, updated_at = datetime('now') WHERE id = ?
      `).run(nextVersion, doc.id);

      const resolveIds = Array.isArray(body.resolveCommentIds) ? body.resolveCommentIds : [];
      if (resolveIds.length > 0) {
        const updateStmt = db.prepare(
          `UPDATE comments SET status = 'resolved' WHERE id = ? AND document_id = ?`
        );
        for (const id of resolveIds) {
          updateStmt.run(Number(id), doc.id);
        }
      }

      return sendJson(res, 201, { slug, version: nextVersion, resolvedCommentIds: resolveIds });
    }

    // 7. API: List comments for document
    const commentsMatch = pathname.match(/^\/api\/docs\/([^/]+)\/comments$/);
    if (method === 'GET' && commentsMatch) {
      const slug = decodeURIComponent(commentsMatch[1]);
      const doc = getDocumentBySlug(slug);
      if (!doc) return sendJson(res, 404, { error: 'Document not found' });

      const statusFilter = url.searchParams.get('status');
      const comments = statusFilter
        ? db
            .prepare(
              'SELECT * FROM comments WHERE document_id = ? AND status = ? ORDER BY created_at ASC, id ASC'
            )
            .all(doc.id, statusFilter)
        : db
            .prepare('SELECT * FROM comments WHERE document_id = ? ORDER BY created_at ASC, id ASC')
            .all(doc.id);

      return sendJson(res, 200, { comments });
    }

    // 8. API: Add comment or reply
    if (method === 'POST' && commentsMatch) {
      const slug = decodeURIComponent(commentsMatch[1]);
      const doc = getDocumentBySlug(slug);
      if (!doc) return sendJson(res, 404, { error: 'Document not found' });

      const body = await readJsonBody(req);
      const commentBody = String(body.body || '').trim();
      if (!commentBody) return sendJson(res, 400, { error: 'Comment body is required.' });

      const versionNumber = Number(body.versionNumber || doc.current_version);
      const selectedText = String(body.selectedText || '').trim();
      const authorName = String(body.authorName || 'Reviewer');
      const authorType = body.authorType === 'agent' ? 'agent' : 'human';
      const parentId = body.parentId ? Number(body.parentId) : null;

      const resInsert = db
        .prepare(`
          INSERT INTO comments (document_id, version_number, selected_text, body, author_name, author_type, parent_id)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .run(doc.id, versionNumber, selectedText, commentBody, authorName, authorType, parentId);

      const created = db
        .prepare('SELECT * FROM comments WHERE id = ?')
        .get(resInsert.lastInsertRowid);

      return sendJson(res, 201, { comment: created });
    }

    // 9. API: Update comment status (resolve / reopen)
    const commentPatchMatch = pathname.match(/^\/api\/comments\/(\d+)$/);
    if (method === 'PATCH' && commentPatchMatch) {
      const commentId = Number(commentPatchMatch[1]);
      const body = await readJsonBody(req);
      const status = body.status === 'resolved' ? 'resolved' : 'open';

      const existing = db.prepare('SELECT * FROM comments WHERE id = ?').get(commentId);
      if (!existing) return sendJson(res, 404, { error: 'Comment not found' });

      db.prepare('UPDATE comments SET status = ? WHERE id = ?').run(status, commentId);
      const updated = db.prepare('SELECT * FROM comments WHERE id = ?').get(commentId);
      return sendJson(res, 200, { comment: updated });
    }

    // 10. API: Workshop Demo — Simulate an AI Agent reading open comments & shipping v(N+1)
    if (method === 'POST' && pathname === '/api/demo/simulate-agent') {
      const body = await readJsonBody(req);
      const slug = String(body.slug || '').trim();
      const doc = getDocumentBySlug(slug);
      if (!doc) return sendJson(res, 404, { error: 'Document not found' });

      const currentVer = db
        .prepare('SELECT * FROM versions WHERE document_id = ? AND version_number = ?')
        .get(doc.id, doc.current_version);

      const openComments = db
        .prepare(
          `SELECT * FROM comments WHERE document_id = ? AND status = 'open' AND parent_id IS NULL ORDER BY id ASC`
        )
        .all(doc.id);

      if (openComments.length === 0) {
        return sendJson(res, 400, {
          error: 'No open comments to address. Highlight text and add a comment first!',
        });
      }

      const nextVersion = doc.current_version + 1;
      const addressedNotes = openComments
        .map(
          (c) =>
            `<li><strong>Feedback from ${c.author_name}:</strong> "${c.body}"${
              c.selected_text ? ` <em>(on: "${c.selected_text.slice(0, 80)}...")</em>` : ''
            }</li>`
        )
        .join('\n');

      let updatedContent = currentVer.content_html;
      if (currentVer.content_type === 'markdown') {
        updatedContent += `\n\n## Revision Notes (v${nextVersion})\nAddressed ${openComments.length} reviewer comment(s):\n${openComments
          .map((c) => `- **${c.author_name}**: ${c.body} -> *Updated with collision-handling & retry strategy.*`)
          .join('\n')}`;
      } else {
        const revisionBlock = `
  <div style="background:#ecfdf5;border:1px solid #6ee7b7;border-radius:8px;padding:14px 18px;margin:18px 0;">
    <strong style="color:#065f46;">Agent Revision (v${nextVersion}) — Reviewer Feedback Addressed</strong>
    <p style="margin:6px 0 8px;color:#064e3b;">Updated to handle Base62 collisions using optimistic unique-index retries (up to 3 attempts) backed by a pre-allocated counter range fallback.</p>
    <ul style="margin:0;padding-left:18px;color:#065f46;font-size:0.9rem;">
      ${addressedNotes}
    </ul>
  </div>`;

        updatedContent = updatedContent
          .replace(`v${doc.current_version}`, `v${nextVersion}`)
          .includes('</body>')
          ? updatedContent
              .replace(`v${doc.current_version}`, `v${nextVersion}`)
              .replace('</body>', `${revisionBlock}\n</body>`)
          : `${updatedContent}\n${revisionBlock}`;
      }

      db.prepare(`
        INSERT INTO versions (document_id, version_number, content_html, content_type, summary, published_by)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        doc.id,
        nextVersion,
        updatedContent,
        currentVer.content_type,
        `Addressed ${openComments.length} open comment(s) via Agent`,
        'Claude (Agent)'
      );

      db.prepare(`
        UPDATE documents SET current_version = ?, updated_at = datetime('now') WHERE id = ?
      `).run(nextVersion, doc.id);

      const resolveStmt = db.prepare(`UPDATE comments SET status = 'resolved' WHERE id = ?`);
      const replyStmt = db.prepare(`
        INSERT INTO comments (document_id, version_number, selected_text, body, author_name, author_type, status, parent_id)
        VALUES (?, ?, '', ?, 'Claude (Agent)', 'agent', 'resolved', ?)
      `);

      for (const c of openComments) {
        resolveStmt.run(c.id);
        replyStmt.run(
          doc.id,
          nextVersion,
          `Addressed in v${nextVersion}. Updated the document based on your feedback.`,
          c.id
        );
      }

      return sendJson(res, 200, {
        slug,
        version: nextVersion,
        resolvedCount: openComments.length,
      });
    }

    // 11. Static files from public/
    const safePath = pathname === '/' ? '/index.html' : pathname;
    const filePath = join(PUBLIC_DIR, safePath.replace(/^\/+/, ''));
    if (filePath.startsWith(PUBLIC_DIR) && existsSync(filePath)) {
      const ext = extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      return res.end(readFileSync(filePath));
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { error: err.message || 'Internal server error' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`DocEasy running at http://localhost:${PORT}`);
});
