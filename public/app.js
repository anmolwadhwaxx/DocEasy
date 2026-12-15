const state = {
  documents: [],
  activeSlug: null,
  activeVersion: null,
  versions: [],
  comments: [],
  filter: 'all',
  selectedText: '',
};

const el = {
  docList: document.getElementById('docList'),
  docCount: document.getElementById('docCount'),
  docTitle: document.getElementById('docTitle'),
  versionSelect: document.getElementById('versionSelect'),
  docFrame: document.getElementById('docFrame'),
  selectionBar: document.getElementById('selectionBar'),
  selectionPreview: document.getElementById('selectionPreview'),
  commentOnSelectionBtn: document.getElementById('commentOnSelectionBtn'),
  selectedQuoteBox: document.getElementById('selectedQuoteBox'),
  selectedQuoteText: document.getElementById('selectedQuoteText'),
  clearSelectionBtn: document.getElementById('clearSelectionBtn'),
  commentForm: document.getElementById('commentForm'),
  commentAuthor: document.getElementById('commentAuthor'),
  commentBody: document.getElementById('commentBody'),
  commentList: document.getElementById('commentList'),
  simulateAgentBtn: document.getElementById('simulateAgentBtn'),
  themeToggle: document.getElementById('themeToggle'),
  newDocBtn: document.getElementById('newDocBtn'),
  publishModal: document.getElementById('publishModal'),
  closeModalBtn: document.getElementById('closeModalBtn'),
  cancelModalBtn: document.getElementById('cancelModalBtn'),
  publishForm: document.getElementById('publishForm'),
  copyLinkBtn: document.getElementById('copyLinkBtn'),
  toast: document.getElementById('toast'),
};

function showToast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.remove('hidden');
  setTimeout(() => el.toast.classList.add('hidden'), 2600);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

async function loadDocuments(selectSlug = null) {
  const { documents } = await api('/api/docs');
  state.documents = documents;
  el.docCount.textContent = String(documents.length);

  const hashSlug = location.hash ? location.hash.slice(1) : null;
  const targetSlug =
    selectSlug ||
    state.activeSlug ||
    (documents.some((d) => d.slug === hashSlug) ? hashSlug : null) ||
    documents[0]?.slug ||
    null;

  renderDocList();
  if (targetSlug) {
    await selectDocument(targetSlug);
  }
}

function renderDocList() {
  el.docList.innerHTML = '';
  for (const doc of state.documents) {
    const item = document.createElement('div');
    item.className = `doc-item ${doc.slug === state.activeSlug ? 'active' : ''}`;
    item.innerHTML = `
      <div class="doc-item-title">${escapeHtml(doc.title)}</div>
      <div class="doc-item-meta">
        <span>v${doc.current_version}</span>
        <span>${doc.open_comments > 0 ? `${doc.open_comments} open` : 'clean'}</span>
      </div>
    `;
    item.addEventListener('click', () => selectDocument(doc.slug));
    el.docList.appendChild(item);
  }
}

async function selectDocument(slug, versionOverride = null) {
  state.activeSlug = slug;
  location.hash = slug;
  renderDocList();

  const data = await api(`/api/docs/${encodeURIComponent(slug)}`);
  state.versions = data.versions;
  state.comments = data.comments;
  state.activeVersion = versionOverride || data.document.current_version;

  el.docTitle.textContent = data.document.title;
  el.versionSelect.innerHTML = data.versions
    .map(
      (v) =>
        `<option value="${v.version_number}" ${
          v.version_number === state.activeVersion ? 'selected' : ''
        }>v${v.version_number} · ${escapeHtml(v.published_by)}</option>`
    )
    .join('');

  el.docFrame.src = `/render/${encodeURIComponent(slug)}/${state.activeVersion}`;
  renderComments();
}

function renderComments() {
  const topLevel = state.comments.filter((c) => !c.parent_id);
  const repliesByParent = new Map();
  for (const c of state.comments) {
    if (c.parent_id) {
      if (!repliesByParent.has(c.parent_id)) repliesByParent.set(c.parent_id, []);
      repliesByParent.get(c.parent_id).push(c);
    }
  }

  const filtered = topLevel.filter((c) =>
    state.filter === 'all' ? true : c.status === state.filter
  );

  el.commentList.innerHTML = '';
  if (filtered.length === 0) {
    el.commentList.innerHTML = `<p style="font-size:0.8rem;color:var(--muted);text-align:center;margin-top:20px;">No comments.</p>`;
    return;
  }

  for (const c of filtered) {
    const card = document.createElement('div');
    card.className = 'comment-card';
    const replies = repliesByParent.get(c.id) || [];
    const nextStatus = c.status === 'open' ? 'resolved' : 'open';

    card.innerHTML = `
      <div class="comment-header">
        <strong>${escapeHtml(c.author_name)} <span style="color:var(--muted);font-weight:400;">· v${c.version_number}</span></strong>
        <span class="status-badge status-${c.status}">${c.status}</span>
      </div>
      ${c.selected_text ? `<div class="comment-quote">"${escapeHtml(c.selected_text)}"</div>` : ''}
      <div class="comment-body">${escapeHtml(c.body)}</div>
      <div class="comment-actions">
        <button class="btn btn-ghost btn-sm toggle-status-btn">${c.status === 'open' ? 'Resolve' : 'Reopen'}</button>
      </div>
      ${replies
        .map(
          (r) =>
            `<div class="comment-reply"><strong>${escapeHtml(r.author_name)}:</strong> ${escapeHtml(r.body)}</div>`
        )
        .join('')}
    `;

    card.querySelector('.toggle-status-btn').addEventListener('click', async () => {
      await api(`/api/comments/${c.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await loadDocuments(state.activeSlug);
    });

    el.commentList.appendChild(card);
  }
}

function setSelectionQuote(text) {
  state.selectedText = text;
  if (text) {
    el.selectedQuoteText.textContent = `"${text.slice(0, 100)}${text.length > 100 ? '...' : ''}"`;
    el.selectedQuoteBox.classList.remove('hidden');
  } else {
    el.selectedQuoteBox.classList.add('hidden');
  }
}

window.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'agentdocs:selection') {
    const text = (event.data.text || '').trim();
    if (text.length > 2) {
      el.selectionPreview.textContent = `"${text.slice(0, 60)}${text.length > 60 ? '...' : ''}"`;
      el.selectionBar.dataset.text = text;
      el.selectionBar.classList.remove('hidden');
    } else {
      el.selectionBar.classList.add('hidden');
    }
  }
});

el.commentOnSelectionBtn.addEventListener('click', () => {
  setSelectionQuote(el.selectionBar.dataset.text || '');
  el.selectionBar.classList.add('hidden');
  el.commentBody.focus();
});

el.clearSelectionBtn.addEventListener('click', () => setSelectionQuote(''));

el.versionSelect.addEventListener('change', () => {
  selectDocument(state.activeSlug, Number(el.versionSelect.value));
});

el.commentForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.activeSlug) return;
  await api(`/api/docs/${encodeURIComponent(state.activeSlug)}/comments`, {
    method: 'POST',
    body: JSON.stringify({
      versionNumber: state.activeVersion,
      selectedText: state.selectedText,
      authorName: el.commentAuthor.value.trim() || 'Reviewer',
      body: el.commentBody.value.trim(),
    }),
  });
  el.commentBody.value = '';
  setSelectionQuote('');
  showToast('Comment posted');
  await loadDocuments(state.activeSlug);
});

el.simulateAgentBtn.addEventListener('click', async () => {
  if (!state.activeSlug) return;
  try {
    el.simulateAgentBtn.disabled = true;
    const res = await api('/api/demo/simulate-agent', {
      method: 'POST',
      body: JSON.stringify({ slug: state.activeSlug }),
    });
    showToast(`Published v${res.version} · resolved ${res.resolvedCount}`);
    await loadDocuments(state.activeSlug);
  } catch (err) {
    showToast(err.message);
  } finally {
    el.simulateAgentBtn.disabled = false;
  }
});

document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.filter = btn.dataset.filter;
    renderComments();
  });
});

el.themeToggle.addEventListener('click', () => {
  document.body.classList.toggle('dark');
});

el.copyLinkBtn.addEventListener('click', async () => {
  await navigator.clipboard.writeText(location.href);
  showToast('Link copied');
});

el.newDocBtn.addEventListener('click', () => el.publishModal.classList.remove('hidden'));
el.closeModalBtn.addEventListener('click', () => el.publishModal.classList.add('hidden'));
el.cancelModalBtn.addEventListener('click', () => el.publishModal.classList.add('hidden'));

el.publishForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = document.getElementById('pubTitle').value.trim();
  const contentType = document.getElementById('pubType').value;
  const authorName = document.getElementById('pubAuthor').value.trim() || 'Agent';
  const content = document.getElementById('pubContent').value.trim();

  const out = await api('/api/docs', {
    method: 'POST',
    body: JSON.stringify({ title, contentType, authorName, content }),
  });
  el.publishModal.classList.add('hidden');
  el.publishForm.reset();
  showToast(`Published v${out.version}`);
  await loadDocuments(out.slug);
});

function escapeHtml(str) {
  return String(str || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

loadDocuments();
