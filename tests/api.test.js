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
});
