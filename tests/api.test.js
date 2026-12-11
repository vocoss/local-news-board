import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createDatabase } from '../src/db.js';
import { createRequestHandler } from '../src/server.js';

describe('Local News Board API', () => {
  let db;
  let handler;

  before(() => {
    db = createDatabase(':memory:', { seedSample: false });
    handler = createRequestHandler({ db });
  });

  after(() => {
    db.close();
  });

  async function api(urlPath, { method = 'GET', token, body } = {}) {
    const req = new EventEmitter();
    req.url = urlPath;
    req.method = method;
    req.headers = {};
    if (token) req.headers.authorization = `Bearer ${token}`;

    const chunks = [];
    let statusCode = 200;
    const resHeaders = {};

    return new Promise((resolve) => {
      const res = {
        writeHead(status, headers = {}) {
          statusCode = status;
          Object.assign(resHeaders, headers);
        },
        end(chunk) {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          const raw = Buffer.concat(chunks).toString('utf8');
          let data = null;
          try {
            data = raw ? JSON.parse(raw) : null;
          } catch {
            data = raw;
          }
          resolve({ status: statusCode, headers: resHeaders, data });
        },
      };

      handler(req, res);

      queueMicrotask(() => {
        if (body !== undefined) {
          req.emit('data', Buffer.from(JSON.stringify(body)));
        }
        req.emit('end');
      });
    });
  }

  it('registers users, prevents duplicates, and handles login', async () => {
    const reg = await api('/api/auth/register', {
      method: 'POST',
      body: { username: '홍길동', password: 'secret', region_id: 'seoul-mapo' },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.data.user.username, '홍길동');
    assert.equal(reg.data.user.rank, '새싹 이웃');
    assert.ok(reg.data.token);

    const dup = await api('/api/auth/register', {
      method: 'POST',
      body: { username: '홍길동', password: 'secret', region_id: 'seoul-mapo' },
    });
    assert.equal(dup.status, 409);

    const login = await api('/api/auth/login', {
      method: 'POST',
      body: { username: '홍길동', password: 'secret' },
    });
    assert.equal(login.status, 200);
    assert.ok(login.data.token);
  });

  it('supports draft -> publish flow, scoring, voting, and comments', async () => {
    const author = await api('/api/auth/register', {
      method: 'POST',
      body: { username: '작성자', password: 'pass1234', region_id: 'seoul-gangnam' },
    });
    const reader = await api('/api/auth/register', {
      method: 'POST',
      body: { username: '독자', password: 'pass1234', region_id: 'seoul-gangnam' },
    });

    // 1. Create draft
    const draftRes = await api('/api/posts', {
      method: 'POST',
      token: author.data.token,
      body: {
        title: '강남역 신분당선 출구 에스컬레이터 점검',
        content: '이번 주 수요일 야간에 점검이 진행될 예정입니다.',
        region_id: 'seoul-gangnam',
        category: 'life',
        status: 'draft',
      },
    });
    assert.equal(draftRes.status, 201);
    const postId = draftRes.data.post.id;

    // Draft should not be visible to reader
    const readerDraftCheck = await api(`/api/posts/${postId}`, {
      token: reader.data.token,
    });
    assert.equal(readerDraftCheck.status, 403);

    // Author score still 0
    let authorMe = await api('/api/auth/me', { token: author.data.token });
    assert.equal(authorMe.data.user.score, 0);

    // 2. Publish draft
    const pubRes = await api(`/api/posts/${postId}`, {
      method: 'PATCH',
      token: author.data.token,
      body: { status: 'published' },
    });
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.data.post.status, 'published');

    // Author receives +15 points
    authorMe = await api('/api/auth/me', { token: author.data.token });
    assert.equal(authorMe.data.user.score, 15);

    // 3. Self-vote should fail
    const selfVote = await api(`/api/posts/${postId}/vote`, {
      method: 'POST',
      token: author.data.token,
    });
    assert.equal(selfVote.status, 400);

    // 4. Reader upvotes (+10 post, +5 author, +1 reader)
    const voteRes = await api(`/api/posts/${postId}/vote`, {
      method: 'POST',
      token: reader.data.token,
    });
    assert.equal(voteRes.status, 200);
    assert.equal(voteRes.data.voted, true);
    assert.equal(voteRes.data.upvotes_count, 1);

    // 5. Reader comments (+3 post, +2 reader)
    const commentRes = await api(`/api/posts/${postId}/comments`, {
      method: 'POST',
      token: reader.data.token,
      body: { content: '유용한 정보 감사합니다!' },
    });
    assert.equal(commentRes.status, 201);
    assert.equal(commentRes.data.comments_count, 1);
    assert.equal(commentRes.data.base_score, 13);

    authorMe = await api('/api/auth/me', { token: author.data.token });
    assert.equal(authorMe.data.user.score, 20); // 15 + 5

    const readerMe = await api('/api/auth/me', { token: reader.data.token });
    assert.equal(readerMe.data.user.score, 3); // 1 + 2

    // 6. Region filtering
    const mapoPosts = await api('/api/posts?region_id=seoul-mapo');
    assert.equal(mapoPosts.data.posts.length, 0);

    const gangnamPosts = await api('/api/posts?region_id=seoul-gangnam');
    assert.equal(gangnamPosts.data.posts.length, 1);

    // 7. Toggle vote off
    const unvoteRes = await api(`/api/posts/${postId}/vote`, {
      method: 'POST',
      token: reader.data.token,
    });
    assert.equal(unvoteRes.data.voted, false);
    assert.equal(unvoteRes.data.upvotes_count, 0);
  });

  it('serves frontend static files (index.html and styles.css)', async () => {
    const htmlRes = await api('/');
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers['Content-Type'], /text\/html/);
    assert.match(htmlRes.data, /동네뉴스/);

    const cssRes = await api('/styles.css');
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers['Content-Type'], /text\/css/);
  });

  it('enforces daily post limits by rank and allows editor moderation (hide + warn)', async () => {
    // 1. 새싹 이웃 (0점 -> 하루 1개 제한)
    const rookie = await api('/api/auth/register', {
      method: 'POST',
      body: { username: '새싹유저', password: 'pass1234', region_id: 'seoul-mapo' },
    });
    assert.equal(rookie.data.user.daily_post_limit, 1);
    assert.equal(rookie.data.user.can_moderate, false);

    const firstPost = await api('/api/posts', {
      method: 'POST',
      token: rookie.data.token,
      body: {
        title: '첫 번째 동네 소식',
        content: '오늘 마포구 공원 정비 소식입니다.',
        region_id: 'seoul-mapo',
        category: 'local',
        status: 'published',
      },
    });
    assert.equal(firstPost.status, 201);
    const targetPostId = firstPost.data.post.id;

    // Second post on the same day should hit limit (429)
    const secondPost = await api('/api/posts', {
      method: 'POST',
      token: rookie.data.token,
      body: {
        title: '두 번째 동네 소식',
        content: '하루 제한 초과 테스트입니다.',
        region_id: 'seoul-mapo',
        category: 'local',
        status: 'published',
      },
    });
    assert.equal(secondPost.status, 429);

    // Non-editor cannot moderate
    const nonEditorHide = await api(`/api/posts/${targetPostId}/moderate`, {
      method: 'POST',
      token: rookie.data.token,
      body: { action: 'hide', reason: '테스트 사유' },
    });
    assert.equal(nonEditorHide.status, 403);

    // 2. 수석 편집자 (260점 -> 하루 8개 제한, 글 내리기/경고 권한 보유)
    const editor = await api('/api/auth/register', {
      method: 'POST',
      body: { username: '수석편집자', password: 'pass1234', region_id: 'seoul-mapo' },
    });
    db.prepare('UPDATE users SET score = 260 WHERE id = ?').run(editor.data.user.id);

    const editorMe = await api('/api/auth/me', { token: editor.data.token });
    assert.equal(editorMe.data.user.rank, '수석 편집자');
    assert.equal(editorMe.data.user.daily_post_limit, 8);
    assert.equal(editorMe.data.user.can_moderate, true);

    // Editor hides the post
    const hideRes = await api(`/api/posts/${targetPostId}/moderate`, {
      method: 'POST',
      token: editor.data.token,
      body: { action: 'hide', reason: '허위 사실 확인 필요' },
    });
    assert.equal(hideRes.status, 200);
    assert.equal(hideRes.data.post.is_hidden, true);

    // Hidden post is excluded from public feed
    const publicFeed = await api('/api/posts?region_id=seoul-mapo');
    assert.equal(
      publicFeed.data.posts.some((p) => p.id === targetPostId),
      false
    );

    // Editor warns the author (-10 points)
    const warnRes = await api(`/api/posts/${targetPostId}/warn`, {
      method: 'POST',
      token: editor.data.token,
      body: { reason: '출처 없는 루머 게시' },
    });
    assert.equal(warnRes.status, 201);
    assert.equal(warnRes.data.warned, true);
    assert.equal(warnRes.data.target_user_score, 5); // 15 - 10

    const rookieMe = await api('/api/auth/me', { token: rookie.data.token });
    assert.equal(rookieMe.data.warnings.length, 1);
    assert.equal(rookieMe.data.warnings[0].reason, '출처 없는 루머 게시');

    // Editor restores the post
    const restoreRes = await api(`/api/posts/${targetPostId}/moderate`, {
      method: 'POST',
      token: editor.data.token,
      body: { action: 'restore' },
    });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.data.post.is_hidden, false);
  });

  it('supports verification badges (verified/checking/misinfo) and improved scoring', async () => {
    const writer = await api('/api/auth/register', {
      method: 'POST',
      body: { username: '검증작성자', password: 'pass1234', region_id: 'seoul-gangnam' },
    });
    const editor = await api('/api/auth/register', {
      method: 'POST',
      body: { username: '검증편집장', password: 'pass1234', region_id: 'seoul-gangnam' },
    });
    db.prepare('UPDATE users SET score = 420 WHERE id = ?').run(editor.data.user.id);

    const postRes = await api('/api/posts', {
      method: 'POST',
      token: writer.data.token,
      body: {
        title: '강남구 도서관 연장 운영 안내',
        content: '평일 밤 10시까지 자료실이 연장 운영됩니다.',
        region_id: 'seoul-gangnam',
        category: 'local',
        source_url: 'https://gangnam.go.kr',
        status: 'published',
      },
    });
    assert.equal(postRes.status, 201);
    const postId = postRes.data.post.id;
    assert.equal(postRes.data.post.verification_status, 'unverified');
    assert.equal(postRes.data.post.base_score, 5); // source bonus +5

    // Non-editor cannot verify
    const denied = await api(`/api/posts/${postId}/verify`, {
      method: 'POST',
      token: writer.data.token,
      body: { status: 'verified', note: '셀프 확인' },
    });
    assert.equal(denied.status, 403);

    // Editor verifies post (+10 author bonus, post score (5 + 10) * 1.25 = 18.8)
    const verifyRes = await api(`/api/posts/${postId}/verify`, {
      method: 'POST',
      token: editor.data.token,
      body: { status: 'verified', note: '구청 공지 확인 완료' },
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.data.post.verification_status, 'verified');
    assert.equal(verifyRes.data.post.verification_label, '확인됨');
    assert.equal(verifyRes.data.post.base_score, 18.8);

    const writerMe = await api('/api/auth/me', { token: writer.data.token });
    assert.equal(writerMe.data.user.score, 25); // 15 publish + 10 verified

    // Filter by verification_status
    const verifiedList = await api('/api/posts?verification_status=verified');
    assert.equal(verifiedList.data.posts.some((p) => p.id === postId), true);

    // Detail endpoint includes score_breakdown
    const detail = await api(`/api/posts/${postId}`);
    assert.equal(detail.data.post.score_breakdown.sourceBonus, 5);
    assert.equal(detail.data.post.score_breakdown.verificationMultiplier, 1.25);

    // Editor marks as misinfo (-15 penalty to author, score drops)
    const misinfoRes = await api(`/api/posts/${postId}/verify`, {
      method: 'POST',
      token: editor.data.token,
      body: { status: 'misinfo', note: '날짜 오기재 확인' },
    });
    assert.equal(misinfoRes.status, 200);
    assert.equal(misinfoRes.data.post.verification_status, 'misinfo');
    assert.ok(misinfoRes.data.post.base_score < 5);

    const writerAfterMisinfo = await api('/api/auth/me', { token: writer.data.token });
    assert.equal(writerAfterMisinfo.data.user.score, 10); // 25 - 15
  });

  it('loads full Korean administrative regions and filters posts by city (광역시/도)', async () => {
    const meta = await api('/api/regions');
    assert.equal(meta.status, 200);
    assert.equal(meta.data.cities.length, 17);
    assert.ok(meta.data.regions.length >= 220);

    const busanPosts = await api('/api/posts?city=' + encodeURIComponent('부산광역시'));
    assert.equal(busanPosts.status, 200);

    const seoulPosts = await api('/api/posts?city=' + encodeURIComponent('서울특별시'));
    assert.equal(seoulPosts.status, 200);
    assert.ok(seoulPosts.data.posts.length >= 1);
    assert.ok(seoulPosts.data.posts.every((p) => p.region_name.startsWith('서울특별시')));

    const seoulLeaders = await api('/api/leaderboard?city=' + encodeURIComponent('서울특별시'));
    assert.equal(seoulLeaders.status, 200);
    assert.ok(seoulLeaders.data.leaderboard.length >= 1);
  });
});
