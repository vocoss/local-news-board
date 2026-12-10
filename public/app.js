const state = {
  token: localStorage.getItem('lp_token') || '',
  user: null,
  regions: [],
  categories: [],
  selectedRegion: 'all',
  selectedCategory: 'all',
  selectedSort: 'hot',
  searchQuery: '',
  viewMode: 'feed', // 'feed' | 'drafts'
  posts: [],
};

const el = {
  regionSelect: document.getElementById('regionSelect'),
  searchInput: document.getElementById('searchInput'),
  userActions: document.getElementById('userActions'),
  categoryChips: document.getElementById('categoryChips'),
  sortTabs: document.getElementById('sortTabs'),
  feedNotice: document.getElementById('feedNotice'),
  postList: document.getElementById('postList'),
  leaderboardList: document.getElementById('leaderboardList'),
  leaderboardRegionLabel: document.getElementById('leaderboardRegionLabel'),
  modalBackdrop: document.getElementById('modalBackdrop'),
  modalContent: document.getElementById('modalContent'),
  toast: document.getElementById('toast'),
  brandLink: document.getElementById('brandLink'),
};

function showToast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.toast.classList.add('hidden'), 2600);
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || '요청 처리 중 오류가 발생했습니다.');
  }
  return data;
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTimeAgo(iso) {
  if (!iso) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return '방금 전';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}분 전`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}시간 전`;
  return `${Math.floor(diffSec / 86400)}일 전`;
}

function categoryLabel(id) {
  return state.categories.find((c) => c.id === id)?.label || id;
}

async function init() {
  const meta = await api('/api/regions');
  state.regions = meta.regions;
  state.categories = meta.categories;

  renderRegionOptions();
  renderCategoryChips();

  if (state.token) {
    try {
      const me = await api('/api/auth/me');
      state.user = me.user;
      state.selectedRegion = me.user.region_id;
      el.regionSelect.value = state.selectedRegion;
    } catch {
      state.token = '';
      localStorage.removeItem('lp_token');
    }
  }

  renderUserActions();
  bindEvents();
  await Promise.all([loadPosts(), loadLeaderboard()]);
}

function renderRegionOptions() {
  const opts = ['<option value="all">전체 지역</option>'];
  for (const r of state.regions) {
    opts.push(`<option value="${escapeHtml(r.id)}">${escapeHtml(r.full_name)}</option>`);
  }
  el.regionSelect.innerHTML = opts.join('');
  el.regionSelect.value = state.selectedRegion;
}

function renderCategoryChips() {
  const chips = [{ id: 'all', label: '전체' }, ...state.categories];
  el.categoryChips.innerHTML = chips
    .map(
      (c) =>
        `<button class="chip ${state.selectedCategory === c.id ? 'active' : ''}" data-cat="${escapeHtml(c.id)}">${escapeHtml(c.label)}</button>`
    )
    .join('');
}

function renderUserActions() {
  if (!state.user) {
    el.userActions.innerHTML = `
      <button class="btn btn-primary" id="openAuthBtn">로그인 / 간편가입</button>
    `;
    document.getElementById('openAuthBtn').onclick = () => openAuthModal('register');
    return;
  }

  el.userActions.innerHTML = `
    <button class="btn btn-outline btn-sm" id="profileBtn" title="내 점수 및 초안 보기">
      <span>${escapeHtml(state.user.username)}</span>
      <span class="rank-pill badge-${escapeHtml(state.user.rank_badge)}">${escapeHtml(state.user.rank)} · ${state.user.score}점</span>
    </button>
    <button class="btn btn-primary btn-sm" id="writeBtn">+ 뉴스 쓰기</button>
    <button class="btn btn-ghost btn-sm" id="logoutBtn">로그아웃</button>
  `;

  document.getElementById('profileBtn').onclick = openProfileModal;
  document.getElementById('writeBtn').onclick = () => openEditorModal();
  document.getElementById('logoutBtn').onclick = () => {
    state.token = '';
    state.user = null;
    state.viewMode = 'feed';
    localStorage.removeItem('lp_token');
    renderUserActions();
    loadPosts();
    showToast('로그아웃되었습니다.');
  };
}

function bindEvents() {
  el.brandLink.onclick = (e) => {
    e.preventDefault();
    state.viewMode = 'feed';
    state.selectedRegion = 'all';
    state.selectedCategory = 'all';
    el.regionSelect.value = 'all';
    renderCategoryChips();
    loadPosts();
    loadLeaderboard();
  };

  el.regionSelect.onchange = () => {
    state.selectedRegion = el.regionSelect.value;
    loadPosts();
    loadLeaderboard();
  };

  let searchTimer;
  el.searchInput.oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.searchQuery = el.searchInput.value.trim();
      loadPosts();
    }, 220);
  };

  el.categoryChips.onclick = (e) => {
    const btn = e.target.closest('[data-cat]');
    if (!btn) return;
    state.selectedCategory = btn.dataset.cat;
    renderCategoryChips();
    loadPosts();
  };

  el.sortTabs.onclick = (e) => {
    const btn = e.target.closest('[data-sort]');
    if (!btn) return;
    state.selectedSort = btn.dataset.sort;
    for (const b of el.sortTabs.querySelectorAll('.sort-btn')) {
      b.classList.toggle('active', b === btn);
    }
    loadPosts();
  };

  el.modalBackdrop.onclick = (e) => {
    if (e.target === el.modalBackdrop) closeModal();
  };
}

async function loadPosts() {
  const params = new URLSearchParams({
    region_id: state.selectedRegion,
    category: state.selectedCategory,
    sort: state.selectedSort,
  });
  if (state.searchQuery) params.set('q', state.searchQuery);
  if (state.viewMode === 'drafts') params.set('status', 'draft');

  if (state.viewMode === 'drafts') {
    el.feedNotice.classList.remove('hidden');
    el.feedNotice.innerHTML = `
      <span>임시저장(초안) 목록을 보고 있습니다. 발행 버튼을 누르면 동네 게시판에 공개됩니다.</span>
      <button class="btn btn-outline btn-sm" id="backToFeedBtn">공개 피드로 돌아가기</button>
    `;
    document.getElementById('backToFeedBtn').onclick = () => {
      state.viewMode = 'feed';
      loadPosts();
    };
  } else {
    el.feedNotice.classList.add('hidden');
  }

  try {
    const data = await api(`/api/posts?${params.toString()}`);
    state.posts = data.posts;
    renderPosts();
  } catch (err) {
    el.postList.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
  }
}

function renderPosts() {
  if (!state.posts.length) {
    el.postList.innerHTML = `
      <div class="empty-state">
        아직 등록된 지역 뉴스가 없습니다. 첫 번째 동네 소식을 전해보세요!
      </div>
    `;
    return;
  }

  el.postList.innerHTML = state.posts
    .map((p) => {
      const timeText = formatTimeAgo(p.published_at || p.updated_at);
      return `
        <article class="post-card" data-post-id="${p.id}">
          <div class="post-meta">
            <span class="tag tag-region">${escapeHtml(p.region_name)}</span>
            <span class="tag tag-category">${escapeHtml(categoryLabel(p.category))}</span>
            ${p.status === 'draft' ? '<span class="tag tag-draft">임시저장</span>' : ''}
            <span>${escapeHtml(p.author_name)} (${escapeHtml(p.author_rank)})</span>
            <span>·</span>
            <span>${timeText}</span>
          </div>
          <h2 class="post-title" data-open-id="${p.id}">${escapeHtml(p.title)}</h2>
          <p class="post-summary">${escapeHtml(p.summary)}</p>
          <div class="post-footer">
            <div class="post-stats">
              ${
                p.status === 'published'
                  ? `<button class="vote-btn ${p.voted_by_me ? 'voted' : ''}" data-vote-id="${p.id}">
                      ▲ 추천 ${p.upvotes_count}
                    </button>`
                  : ''
              }
              <span>댓글 ${p.comments_count}</span>
              <span>조회 ${p.views}</span>
            </div>
            <div class="score-pill">뉴스 점수 ${p.base_score}점</div>
          </div>
        </article>
      `;
    })
    .join('');

  el.postList.onclick = async (e) => {
    const voteBtn = e.target.closest('[data-vote-id]');
    if (voteBtn) {
      await handleVote(Number(voteBtn.dataset.voteId));
      return;
    }
    const titleEl = e.target.closest('[data-open-id]');
    if (titleEl) {
      await openDetailModal(Number(titleEl.dataset.openId));
    }
  };
}

async function handleVote(postId) {
  if (!state.user) {
    openAuthModal('login');
    showToast('추천하려면 먼저 로그인해주세요.');
    return;
  }
  try {
    const res = await api(`/api/posts/${postId}/vote`, { method: 'POST' });
    showToast(res.voted ? '뉴스를 추천했습니다! (+1점)' : '추천을 취소했습니다.');
    await refreshMeSilently();
    await Promise.all([loadPosts(), loadLeaderboard()]);
  } catch (err) {
    showToast(err.message);
  }
}

async function refreshMeSilently() {
  if (!state.token) return;
  try {
    const me = await api('/api/auth/me');
    state.user = me.user;
    renderUserActions();
  } catch {
    // ignore
  }
}

async function loadLeaderboard() {
  const regionName =
    state.selectedRegion === 'all'
      ? '전체 지역'
      : state.regions.find((r) => r.id === state.selectedRegion)?.full_name || '선택 지역';
  el.leaderboardRegionLabel.textContent = `${regionName} TOP 기여자`;

  try {
    const data = await api(`/api/leaderboard?region_id=${encodeURIComponent(state.selectedRegion)}`);
    if (!data.leaderboard.length) {
      el.leaderboardList.innerHTML = `<li class="side-subtitle">아직 활동 중인 주민이 없습니다.</li>`;
      return;
    }
    el.leaderboardList.innerHTML = data.leaderboard
      .slice(0, 5)
      .map(
        (u, idx) => `
        <li class="leaderboard-item">
          <div class="leaderboard-left">
            <span class="rank-num">${idx + 1}</span>
            <strong>${escapeHtml(u.username)}</strong>
            <span class="rank-pill badge-${escapeHtml(u.rank_badge)}">${escapeHtml(u.rank)}</span>
          </div>
          <span>${u.score}점</span>
        </li>
      `
      )
      .join('');
  } catch {
    el.leaderboardList.innerHTML = '';
  }
}

function openModal(html) {
  el.modalContent.innerHTML = html;
  el.modalBackdrop.classList.remove('hidden');
}

function closeModal() {
  el.modalBackdrop.classList.add('hidden');
  el.modalContent.innerHTML = '';
}

function openAuthModal(mode = 'register') {
  const regionOptions = state.regions
    .map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.full_name)}</option>`)
    .join('');

  openModal(`
    <div class="modal-header">
      <h2 class="modal-title">${mode === 'register' ? '동네뉴스 간편 가입' : '로그인'}</h2>
      <button class="btn btn-ghost btn-sm" id="closeModalBtn">닫기</button>
    </div>
    <div class="tabs-inline">
      <button class="btn btn-sm ${mode === 'register' ? 'btn-primary' : 'btn-outline'}" id="tabRegister">간편 가입</button>
      <button class="btn btn-sm ${mode === 'login' ? 'btn-primary' : 'btn-outline'}" id="tabLogin">로그인</button>
    </div>
    <form id="authForm">
      <div class="form-group">
        <label for="authUsername">닉네임</label>
        <input id="authUsername" required minlength="2" maxlength="20" placeholder="예: 마포주민" />
      </div>
      <div class="form-group">
        <label for="authPassword">비밀번호</label>
        <input id="authPassword" type="password" required minlength="4" placeholder="4자 이상 입력" />
      </div>
      ${
        mode === 'register'
          ? `
        <div class="form-group">
          <label for="authRegion">내 활동 지역</label>
          <select id="authRegion">${regionOptions}</select>
        </div>`
          : `<p class="side-subtitle">체험 계정: <strong>마포지기</strong> / <strong>demo1234</strong></p>`
      }
      <div class="modal-actions">
        <button type="submit" class="btn btn-primary">${mode === 'register' ? '가입하고 시작하기' : '로그인'}</button>
      </div>
    </form>
  `);

  document.getElementById('closeModalBtn').onclick = closeModal;
  document.getElementById('tabRegister').onclick = () => openAuthModal('register');
  document.getElementById('tabLogin').onclick = () => openAuthModal('login');

  document.getElementById('authForm').onsubmit = async (e) => {
    e.preventDefault();
    const username = document.getElementById('authUsername').value.trim();
    const password = document.getElementById('authPassword').value;
    const regionId = document.getElementById('authRegion')?.value;

    try {
      const endpoint = mode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const payload = mode === 'register' ? { username, password, region_id: regionId } : { username, password };
      const res = await api(endpoint, { method: 'POST', body: payload });

      state.token = res.token;
      state.user = res.user;
      state.selectedRegion = res.user.region_id;
      localStorage.setItem('lp_token', res.token);
      el.regionSelect.value = state.selectedRegion;

      closeModal();
      renderUserActions();
      showToast(`${res.user.username}님, 환영합니다!`);
      await Promise.all([loadPosts(), loadLeaderboard()]);
    } catch (err) {
      showToast(err.message);
    }
  };
}

function openEditorModal(post = null) {
  const isEdit = Boolean(post);
  const defaultRegion = post?.region_id || state.user?.region_id || state.regions[0]?.id;
  const regionOptions = state.regions
    .map(
      (r) =>
        `<option value="${escapeHtml(r.id)}" ${r.id === defaultRegion ? 'selected' : ''}>${escapeHtml(r.full_name)}</option>`
    )
    .join('');
  const categoryOptions = state.categories
    .map(
      (c) =>
        `<option value="${escapeHtml(c.id)}" ${c.id === (post?.category || 'local') ? 'selected' : ''}>${escapeHtml(c.label)}</option>`
    )
    .join('');

  openModal(`
    <div class="modal-header">
      <h2 class="modal-title">${isEdit ? '뉴스 수정' : '새 동네뉴스 작성'}</h2>
      <button class="btn btn-ghost btn-sm" id="closeModalBtn">닫기</button>
    </div>
    <form id="editorForm">
      <div class="form-row">
        <div class="form-group">
          <label for="postRegion">지역</label>
          <select id="postRegion">${regionOptions}</select>
        </div>
        <div class="form-group">
          <label for="postCategory">카테고리</label>
          <select id="postCategory">${categoryOptions}</select>
        </div>
      </div>
      <div class="form-group">
        <label for="postTitle">제목</label>
        <input id="postTitle" required maxlength="120" value="${escapeHtml(post?.title || '')}" placeholder="동네 소식 제목을 입력하세요" />
      </div>
      <div class="form-group">
        <label for="postSummary">한 줄 요약 (선택)</label>
        <input id="postSummary" maxlength="160" value="${escapeHtml(post?.summary || '')}" placeholder="비워두면 본문 앞부분이 자동 요약됩니다" />
      </div>
      <div class="form-group">
        <label for="postContent">본문</label>
        <textarea id="postContent" required placeholder="지역 주민들에게 전할 소식을 자세히 작성해주세요">${escapeHtml(post?.content || '')}</textarea>
      </div>
      <div class="form-group">
        <label for="postSource">출처 링크 (선택)</label>
        <input id="postSource" type="url" value="${escapeHtml(post?.source_url || '')}" placeholder="https://..." />
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" id="saveDraftBtn">임시저장</button>
        <button type="submit" class="btn btn-primary">발행하기 (+15점)</button>
      </div>
    </form>
  `);

  document.getElementById('closeModalBtn').onclick = closeModal;

  async function submitPost(status) {
    const payload = {
      region_id: document.getElementById('postRegion').value,
      category: document.getElementById('postCategory').value,
      title: document.getElementById('postTitle').value.trim(),
      summary: document.getElementById('postSummary').value.trim(),
      content: document.getElementById('postContent').value.trim(),
      source_url: document.getElementById('postSource').value.trim(),
      status,
    };

    try {
      if (isEdit) {
        await api(`/api/posts/${post.id}`, { method: 'PATCH', body: payload });
      } else {
        await api('/api/posts', { method: 'POST', body: payload });
      }
      closeModal();
      state.viewMode = status === 'draft' ? 'drafts' : 'feed';
      showToast(status === 'published' ? '뉴스가 발행되었습니다!' : '임시저장되었습니다.');
      await refreshMeSilently();
      await Promise.all([loadPosts(), loadLeaderboard()]);
    } catch (err) {
      showToast(err.message);
    }
  }

  document.getElementById('saveDraftBtn').onclick = () => submitPost('draft');
  document.getElementById('editorForm').onsubmit = (e) => {
    e.preventDefault();
    submitPost('published');
  };
}

async function openDetailModal(postId) {
  try {
    const data = await api(`/api/posts/${postId}`);
    const p = data.post;
    const comments = data.comments || [];

    openModal(`
      <div class="modal-header">
        <div class="post-meta" style="margin:0">
          <span class="tag tag-region">${escapeHtml(p.region_name)}</span>
          <span class="tag tag-category">${escapeHtml(categoryLabel(p.category))}</span>
          ${p.status === 'draft' ? '<span class="tag tag-draft">임시저장</span>' : ''}
        </div>
        <button class="btn btn-ghost btn-sm" id="closeModalBtn">닫기</button>
      </div>
      <h2 class="modal-title" style="margin-bottom:8px">${escapeHtml(p.title)}</h2>
      <div class="post-meta">
        <span>${escapeHtml(p.author_name)} (${escapeHtml(p.author_rank)})</span>
        <span>·</span>
        <span>${formatTimeAgo(p.published_at || p.created_at)}</span>
        <span>·</span>
        <span>조회 ${p.views}</span>
        <span>·</span>
        <span class="score-pill">뉴스 점수 ${p.base_score}점</span>
      </div>
      <div class="detail-body">${escapeHtml(p.content)}</div>
      ${
        p.source_url
          ? `<p class="side-subtitle">출처: <a href="${escapeHtml(p.source_url)}" target="_blank" rel="noopener">${escapeHtml(p.source_url)}</a></p>`
          : ''
      }
      <div class="modal-actions" style="justify-content: space-between;">
        <div>
          ${
            p.status === 'published'
              ? `<button class="vote-btn ${p.voted_by_me ? 'voted' : ''}" id="detailVoteBtn">▲ 추천 ${p.upvotes_count}</button>`
              : ''
          }
        </div>
        <div style="display:flex; gap:8px;">
          ${
            p.is_mine
              ? `
            <button class="btn btn-outline btn-sm" id="editPostBtn">수정</button>
            <button class="btn btn-danger btn-sm" id="deletePostBtn">삭제</button>
          `
              : ''
          }
        </div>
      </div>

      ${
        p.status === 'published'
          ? `
        <div class="comments-section">
          <h4 style="margin:0 0 10px">댓글 ${comments.length}개</h4>
          <div id="detailComments">
            ${
              comments.length
                ? comments
                    .map(
                      (c) => `
                <div class="comment-item">
                  <div class="comment-meta">
                    <strong>${escapeHtml(c.author_name)}</strong> (${escapeHtml(c.author_rank)}) · ${formatTimeAgo(c.created_at)}
                  </div>
                  <div>${escapeHtml(c.content)}</div>
                </div>
              `
                    )
                    .join('')
                : '<p class="side-subtitle">첫 댓글을 남겨보세요.</p>'
            }
          </div>
          <form id="commentForm" style="margin-top:12px; display:flex; gap:8px;">
            <input id="commentInput" style="flex:1; padding:8px 12px; border:1px solid var(--border-strong); border-radius:8px;" placeholder="${state.user ? '댓글을 입력하세요 (+2점)' : '로그인 후 댓글을 작성할 수 있습니다'}" ${state.user ? '' : 'disabled'} />
            <button type="submit" class="btn btn-primary btn-sm" ${state.user ? '' : 'disabled'}>등록</button>
          </form>
        </div>`
          : ''
      }
    `);

    document.getElementById('closeModalBtn').onclick = closeModal;

    const detailVoteBtn = document.getElementById('detailVoteBtn');
    if (detailVoteBtn) {
      detailVoteBtn.onclick = async () => {
        await handleVote(p.id);
        await openDetailModal(p.id);
      };
    }

    const editBtn = document.getElementById('editPostBtn');
    if (editBtn) {
      editBtn.onclick = () => openEditorModal(p);
    }

    const deleteBtn = document.getElementById('deletePostBtn');
    if (deleteBtn) {
      deleteBtn.onclick = async () => {
        await api(`/api/posts/${p.id}`, { method: 'DELETE' });
        closeModal();
        showToast('뉴스가 삭제되었습니다.');
        await loadPosts();
      };
    }

    const commentForm = document.getElementById('commentForm');
    if (commentForm) {
      commentForm.onsubmit = async (e) => {
        e.preventDefault();
        const content = document.getElementById('commentInput').value.trim();
        if (!content) return;
        try {
          await api(`/api/posts/${p.id}/comments`, {
            method: 'POST',
            body: { content },
          });
          showToast('댓글이 등록되었습니다.');
          await refreshMeSilently();
          await Promise.all([openDetailModal(p.id), loadPosts(), loadLeaderboard()]);
        } catch (err) {
          showToast(err.message);
        }
      };
    }
  } catch (err) {
    showToast(err.message);
  }
}

async function openProfileModal() {
  try {
    const data = await api('/api/auth/me');
    const u = data.user;
    const events = data.scoreEvents || [];

    openModal(`
      <div class="modal-header">
        <h2 class="modal-title">내 활동 및 점수</h2>
        <button class="btn btn-ghost btn-sm" id="closeModalBtn">닫기</button>
      </div>
      <div class="side-card" style="margin-bottom:16px">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div>
            <strong style="font-size:1.05rem">${escapeHtml(u.username)}</strong>
            <span class="rank-pill badge-${escapeHtml(u.rank_badge)}">${escapeHtml(u.rank)}</span>
            <div class="side-subtitle" style="margin:4px 0 0">활동 지역: ${escapeHtml(u.region_name)}</div>
          </div>
          <div style="font-size:1.3rem; font-weight:800; color:var(--primary)">${u.score}점</div>
        </div>
      </div>
      <div style="display:flex; gap:8px; margin-bottom:16px;">
        <button class="btn btn-outline btn-sm" id="viewDraftsBtn">내 임시저장(초안) 보기</button>
      </div>
      <h4 style="margin:0 0 8px">최근 점수 기록</h4>
      <div style="max-height:220px; overflow-y:auto;">
        ${
          events.length
            ? events
                .map(
                  (ev) => `
            <div class="comment-item" style="display:flex; justify-content:space-between; font-size:0.86rem;">
              <span>${escapeHtml(ev.reason)}${ev.post_title ? ` · ${escapeHtml(ev.post_title)}` : ''}</span>
              <strong style="color:${ev.delta >= 0 ? 'var(--primary)' : 'var(--danger)'}">${ev.delta >= 0 ? '+' : ''}${ev.delta}점</strong>
            </div>
          `
                )
                .join('')
            : '<p class="side-subtitle">아직 점수 기록이 없습니다.</p>'
        }
      </div>
    `);

    document.getElementById('closeModalBtn').onclick = closeModal;
    document.getElementById('viewDraftsBtn').onclick = () => {
      closeModal();
      state.viewMode = 'drafts';
      loadPosts();
    };
  } catch (err) {
    showToast(err.message);
  }
}

init();
