import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CATEGORIES,
  KOREA_CITIES,
  applyUserScore,
  getTodayPostCount,
  recalculatePostMetrics,
} from './db.js';
import { hashPassword, signToken, verifyPassword, verifyToken } from './auth.js';
import {
  calculateHotScore,
  getPostScoreBreakdown,
  getUserRank,
  getVerificationMeta,
  SCORE_WEIGHTS,
  USER_RANKS,
  VERIFICATION_STATUSES,
} from './scoring.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function formatUser(row, todayPostCount = null) {
  if (!row) return null;
  const rank = getUserRank(row.score);
  const result = {
    id: row.id,
    username: row.username,
    region_id: row.region_id,
    region_name: row.region_name || '',
    score: row.score,
    rank: rank.name,
    rank_level: rank.level,
    rank_badge: rank.badge,
    daily_post_limit: rank.dailyPostLimit,
    can_moderate: rank.canModerate,
    permissions_label: rank.permissionsLabel,
    created_at: row.created_at,
  };
  if (todayPostCount !== null) {
    result.today_post_count = todayPostCount;
  }
  return result;
}

function formatPost(row, currentUserId = null, votedSet = null, breakdown = null) {
  const authorRank = getUserRank(row.author_score);
  const vStatus = row.verification_status || 'unverified';
  const vMeta = getVerificationMeta(vStatus);
  const hotScore =
    row.status === 'published' && !row.is_hidden
      ? calculateHotScore(row.base_score, row.published_at, Date.now(), vStatus)
      : 0;
  return {
    id: row.id,
    author_id: row.author_id,
    author_name: row.author_name,
    author_score: row.author_score,
    author_rank: authorRank.name,
    author_rank_level: authorRank.level,
    author_rank_badge: authorRank.badge,
    region_id: row.region_id,
    region_name: row.region_name,
    category: row.category,
    title: row.title,
    summary: row.summary,
    content: row.content,
    source_url: row.source_url || '',
    status: row.status,
    is_hidden: Boolean(row.is_hidden),
    moderation_reason: row.moderation_reason || '',
    verification_status: vStatus,
    verification_label: vMeta.label,
    verification_note: row.verification_note || '',
    verified_at: row.verified_at || null,
    views: row.views,
    upvotes_count: row.upvotes_count,
    comments_count: row.comments_count,
    base_score: row.base_score,
    hot_score: hotScore,
    score_breakdown: breakdown,
    voted_by_me: votedSet ? votedSet.has(row.id) : false,
    is_mine: currentUserId ? row.author_id === currentUserId : false,
    created_at: row.created_at,
    published_at: row.published_at,
    updated_at: row.updated_at,
  };
}

function getAuthenticatedUser(db, req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  const payload = verifyToken(token);
  if (!payload || !payload.userId) return null;

  const row = db
    .prepare(
      `SELECT u.*, r.full_name as region_name
       FROM users u
       JOIN regions r ON r.id = u.region_id
       WHERE u.id = ?`
    )
    .get(payload.userId);
  return row || null;
}

export function createRequestHandler({ db, publicDir = DEFAULT_PUBLIC_DIR } = {}) {
  const validCategoryIds = new Set(CATEGORIES.map((c) => c.id));

  return async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;
      const method = req.method || 'GET';

      // Static file serving for non-API routes
      if (!pathname.startsWith('/api/')) {
        return serveStatic(publicDir, pathname, res);
      }

      const currentUser = getAuthenticatedUser(db, req);

      // Health check
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true });
      }

      // Regions, Categories, Ranks & Verification metadata
      if (method === 'GET' && pathname === '/api/regions') {
        const regions = db.prepare('SELECT * FROM regions ORDER BY rowid ASC').all();
        return sendJson(res, 200, {
          cities: KOREA_CITIES,
          regions,
          categories: CATEGORIES,
          ranks: USER_RANKS,
          verificationStatuses: Object.values(VERIFICATION_STATUSES),
        });
      }

      // Register (초기 간단한 가입)
      if (method === 'POST' && pathname === '/api/auth/register') {
        const body = await readJsonBody(req);
        const username = String(body.username || '').trim();
        const password = String(body.password || '');
        const regionId = String(body.region_id || '').trim();

        if (username.length < 2 || username.length > 20) {
          return sendJson(res, 400, { error: '닉네임은 2~20자 사이여야 합니다.' });
        }
        if (password.length < 4) {
          return sendJson(res, 400, { error: '비밀번호는 최소 4자 이상이어야 합니다.' });
        }
        const region = db.prepare('SELECT * FROM regions WHERE id = ?').get(regionId);
        if (!region) {
          return sendJson(res, 400, { error: '유효한 활동 지역을 선택해주세요.' });
        }

        const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
        if (existing) {
          return sendJson(res, 409, { error: '이미 사용 중인 닉네임입니다.' });
        }

        const now = new Date().toISOString();
        const passwordHash = hashPassword(password);
        const result = db
          .prepare(
            'INSERT INTO users (username, password_hash, region_id, score, created_at) VALUES (?, ?, ?, 0, ?)'
          )
          .run(username, passwordHash, regionId, now);

        const userRow = db
          .prepare(
            `SELECT u.*, r.full_name as region_name
             FROM users u JOIN regions r ON r.id = u.region_id
             WHERE u.id = ?`
          )
          .get(result.lastInsertRowid);

        const token = signToken({ userId: userRow.id, username: userRow.username });
        return sendJson(res, 201, { token, user: formatUser(userRow, 0) });
      }

      // Login
      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const username = String(body.username || '').trim();
        const password = String(body.password || '');

        const userRow = db
          .prepare(
            `SELECT u.*, r.full_name as region_name
             FROM users u JOIN regions r ON r.id = u.region_id
             WHERE u.username = ?`
          )
          .get(username);

        if (!userRow || !verifyPassword(password, userRow.password_hash)) {
          return sendJson(res, 401, { error: '닉네임 또는 비밀번호가 올바르지 않습니다.' });
        }

        const token = signToken({ userId: userRow.id, username: userRow.username });
        const todayCount = getTodayPostCount(db, userRow.id);
        return sendJson(res, 200, { token, user: formatUser(userRow, todayCount) });
      }

      // Current User Profile, Score Events & Warnings
      if (method === 'GET' && pathname === '/api/auth/me') {
        if (!currentUser) return sendJson(res, 401, { error: '로그인이 필요합니다.' });
        const scoreEvents = db
          .prepare(
            `SELECT se.*, p.title as post_title
             FROM score_events se
             LEFT JOIN posts p ON p.id = se.post_id
             WHERE se.user_id = ?
             ORDER BY se.id DESC
             LIMIT 20`
          )
          .all(currentUser.id);
        const warnings = db
          .prepare(
            `SELECT w.*, u.username as moderator_name, p.title as post_title
             FROM warnings w
             LEFT JOIN users u ON u.id = w.moderator_id
             LEFT JOIN posts p ON p.id = w.post_id
             WHERE w.user_id = ?
             ORDER BY w.id DESC
             LIMIT 20`
          )
          .all(currentUser.id);
        const todayCount = getTodayPostCount(db, currentUser.id);
        return sendJson(res, 200, {
          user: formatUser(currentUser, todayCount),
          scoreEvents,
          warnings,
        });
      }

      // Update Home Region
      if (method === 'PATCH' && pathname === '/api/auth/region') {
        if (!currentUser) return sendJson(res, 401, { error: '로그인이 필요합니다.' });
        const body = await readJsonBody(req);
        const regionId = String(body.region_id || '').trim();
        const region = db.prepare('SELECT * FROM regions WHERE id = ?').get(regionId);
        if (!region) {
          return sendJson(res, 400, { error: '유효한 지역을 선택해주세요.' });
        }
        db.prepare('UPDATE users SET region_id = ? WHERE id = ?').run(regionId, currentUser.id);
        const updated = db
          .prepare(
            `SELECT u.*, r.full_name as region_name
             FROM users u JOIN regions r ON r.id = u.region_id
             WHERE u.id = ?`
          )
          .get(currentUser.id);
        return sendJson(res, 200, { user: formatUser(updated) });
      }

      // Leaderboard
      if (method === 'GET' && pathname === '/api/leaderboard') {
        const regionId = url.searchParams.get('region_id') || '';
        const city = url.searchParams.get('city') || '';
        const params = [];
        let where = '';
        if (regionId && regionId !== 'all') {
          where = 'WHERE u.region_id = ?';
          params.push(regionId);
        } else if (city && city !== 'all') {
          where = 'WHERE r.city = ?';
          params.push(city);
        }
        const rows = db
          .prepare(
            `SELECT u.id, u.username, u.region_id, u.score, u.created_at, r.full_name as region_name
             FROM users u
             JOIN regions r ON r.id = u.region_id
             ${where}
             ORDER BY u.score DESC, u.id ASC
             LIMIT 10`
          )
          .all(...params);
        return sendJson(res, 200, { leaderboard: rows.map(formatUser) });
      }

      // List Posts
      if (method === 'GET' && pathname === '/api/posts') {
        const regionId = url.searchParams.get('region_id') || 'all';
        const city = url.searchParams.get('city') || 'all';
        const category = url.searchParams.get('category') || 'all';
        const sort = url.searchParams.get('sort') || 'hot';
        const query = (url.searchParams.get('q') || '').trim();
        const status = url.searchParams.get('status') || 'published';
        const verificationStatus = url.searchParams.get('verification_status') || 'all';
        const mine = url.searchParams.get('mine') === 'true';

        const conditions = [];
        const params = [];

        if (status === 'draft') {
          if (!currentUser) {
            return sendJson(res, 401, { error: '임시저장 글은 로그인 후 확인할 수 있습니다.' });
          }
          conditions.push("p.status = 'draft' AND p.author_id = ?");
          params.push(currentUser.id);
        } else if (status === 'hidden') {
          const userRank = currentUser ? getUserRank(currentUser.score) : null;
          if (!currentUser || !userRank?.canModerate) {
            return sendJson(res, 403, { error: '편집자 계급 이상만 내린 글을 조회할 수 있습니다.' });
          }
          conditions.push('p.is_hidden = 1');
        } else {
          conditions.push("p.status = 'published' AND p.is_hidden = 0");
          if (mine && currentUser) {
            conditions.push('p.author_id = ?');
            params.push(currentUser.id);
          }
        }

        if (regionId && regionId !== 'all') {
          conditions.push('p.region_id = ?');
          params.push(regionId);
        } else if (city && city !== 'all') {
          conditions.push('r.city = ?');
          params.push(city);
        }
        if (category && category !== 'all') {
          conditions.push('p.category = ?');
          params.push(category);
        }
        if (verificationStatus && verificationStatus !== 'all' && VERIFICATION_STATUSES[verificationStatus]) {
          conditions.push('p.verification_status = ?');
          params.push(verificationStatus);
        }
        if (query) {
          conditions.push('(p.title LIKE ? OR p.summary LIKE ? OR p.content LIKE ?)');
          const pattern = `%${query}%`;
          params.push(pattern, pattern, pattern);
        }

        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const rows = db
          .prepare(
            `SELECT p.*, u.username as author_name, u.score as author_score, r.full_name as region_name
             FROM posts p
             JOIN users u ON u.id = p.author_id
             JOIN regions r ON r.id = p.region_id
             ${whereClause}`
          )
          .all(...params);

        let votedSet = null;
        if (currentUser) {
          const votes = db
            .prepare('SELECT post_id FROM post_votes WHERE user_id = ?')
            .all(currentUser.id);
          votedSet = new Set(votes.map((v) => v.post_id));
        }

        const formatted = rows.map((r) => formatPost(r, currentUser?.id, votedSet));

        if (sort === 'latest') {
          formatted.sort((a, b) => {
            const ta = new Date(a.published_at || a.updated_at).getTime();
            const tb = new Date(b.published_at || b.updated_at).getTime();
            return tb - ta;
          });
        } else if (sort === 'top') {
          formatted.sort((a, b) => b.base_score - a.base_score || b.id - a.id);
        } else {
          formatted.sort((a, b) => b.hot_score - a.hot_score || b.id - a.id);
        }

        return sendJson(res, 200, { posts: formatted });
      }

      // Create / Register / Publish Post
      if (method === 'POST' && pathname === '/api/posts') {
        if (!currentUser) return sendJson(res, 401, { error: '로그인이 필요합니다.' });

        const userRank = getUserRank(currentUser.score);
        const todayCount = getTodayPostCount(db, currentUser.id);
        if (todayCount >= userRank.dailyPostLimit) {
          return sendJson(res, 429, {
            error: `현재 계급(${userRank.name})의 하루 글 작성 제한(${userRank.dailyPostLimit}개)에 도달했습니다.`,
          });
        }

        const body = await readJsonBody(req);
        const title = String(body.title || '').trim();
        const content = String(body.content || '').trim();
        const summaryInput = String(body.summary || '').trim();
        const regionId = String(body.region_id || currentUser.region_id).trim();
        const category = String(body.category || 'local').trim();
        const sourceUrl = String(body.source_url || '').trim();
        const status = body.status === 'draft' ? 'draft' : 'published';

        if (title.length < 2 || title.length > 120) {
          return sendJson(res, 400, { error: '제목은 2~120자 사이여야 합니다.' });
        }
        if (content.length < 5) {
          return sendJson(res, 400, { error: '본문을 5자 이상 입력해주세요.' });
        }
        if (!validCategoryIds.has(category)) {
          return sendJson(res, 400, { error: '유효한 카테고리를 선택해주세요.' });
        }
        const region = db.prepare('SELECT id FROM regions WHERE id = ?').get(regionId);
        if (!region) {
          return sendJson(res, 400, { error: '유효한 지역을 선택해주세요.' });
        }

        const summary =
          summaryInput || content.replace(/\s+/g, ' ').slice(0, 110) + (content.length > 110 ? '...' : '');
        const now = new Date().toISOString();
        const publishedAt = status === 'published' ? now : null;
        const rewarded = status === 'published' ? 1 : 0;

        const result = db
          .prepare(
            `INSERT INTO posts (
              author_id, region_id, category, title, summary, content,
              source_url, status, published_rewarded, views, upvotes_count,
              comments_count, base_score, created_at, published_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?, ?)`
          )
          .run(
            currentUser.id,
            regionId,
            category,
            title,
            summary,
            content,
            sourceUrl,
            status,
            rewarded,
            now,
            publishedAt,
            now
          );

        const postId = Number(result.lastInsertRowid);
        if (status === 'published') {
          applyUserScore(db, currentUser.id, SCORE_WEIGHTS.USER_PUBLISH_POST, '뉴스 발행', postId);
        }
        recalculatePostMetrics(db, postId);

        const created = db
          .prepare(
            `SELECT p.*, u.username as author_name, u.score as author_score, r.full_name as region_name
             FROM posts p
             JOIN users u ON u.id = p.author_id
             JOIN regions r ON r.id = p.region_id
             WHERE p.id = ?`
          )
          .get(postId);

        return sendJson(res, 201, { post: formatPost(created, currentUser.id) });
      }

      // Single post routes: /api/posts/:id, /api/posts/:id/vote, /api/posts/:id/comments, /api/posts/:id/moderate, /api/posts/:id/warn, /api/posts/:id/verify
      const postMatch = pathname.match(/^\/api\/posts\/(\d+)(?:\/(vote|comments|moderate|warn|verify))?$/);
      if (postMatch) {
        const postId = Number(postMatch[1]);
        const subAction = postMatch[2] || null;

        const postRow = db
          .prepare(
            `SELECT p.*, u.username as author_name, u.score as author_score, r.full_name as region_name
             FROM posts p
             JOIN users u ON u.id = p.author_id
             JOIN regions r ON r.id = p.region_id
             WHERE p.id = ?`
          )
          .get(postId);

        if (!postRow) {
          return sendJson(res, 404, { error: '뉴스를 찾을 수 없습니다.' });
        }

        // Draft visibility check
        if (postRow.status === 'draft' && (!currentUser || postRow.author_id !== currentUser.id)) {
          return sendJson(res, 403, { error: '비공개 초안입니다.' });
        }

        // Hidden post visibility check
        const currentRank = currentUser ? getUserRank(currentUser.score) : null;
        if (
          postRow.is_hidden &&
          (!currentUser || (postRow.author_id !== currentUser.id && !currentRank?.canModerate))
        ) {
          return sendJson(res, 403, { error: '편집자에 의해 내려진 뉴스입니다.' });
        }

        // GET /api/posts/:id
        if (method === 'GET' && !subAction) {
          if (postRow.status === 'published') {
            db.prepare('UPDATE posts SET views = views + 1 WHERE id = ?').run(postId);
            recalculatePostMetrics(db, postId);
          }

          const refreshed = db
            .prepare(
              `SELECT p.*, u.username as author_name, u.score as author_score, r.full_name as region_name
               FROM posts p
               JOIN users u ON u.id = p.author_id
               JOIN regions r ON r.id = p.region_id
               WHERE p.id = ?`
            )
            .get(postId);

          let votedSet = null;
          if (currentUser) {
            const vote = db
              .prepare('SELECT post_id FROM post_votes WHERE post_id = ? AND user_id = ?')
              .get(postId, currentUser.id);
            votedSet = vote ? new Set([postId]) : new Set();
          }

          const comments = db
            .prepare(
              `SELECT c.*, u.username as author_name, u.score as author_score
               FROM comments c
               JOIN users u ON u.id = c.author_id
               WHERE c.post_id = ?
               ORDER BY c.id ASC`
            )
            .all(postId)
            .map((c) => ({
              ...c,
              author_rank: getUserRank(c.author_score).name,
            }));

          const otherComments = db
            .prepare('SELECT COUNT(*) as cnt FROM comments WHERE post_id = ? AND author_id != ?')
            .get(postId, refreshed.author_id).cnt;
          const breakdown = getPostScoreBreakdown({
            upvotes: refreshed.upvotes_count,
            otherComments,
            views: refreshed.views,
            hasSource: Boolean(refreshed.source_url && refreshed.source_url.trim()),
            verificationStatus: refreshed.verification_status || 'unverified',
          });

          return sendJson(res, 200, {
            post: formatPost(refreshed, currentUser?.id, votedSet, breakdown),
            comments,
          });
        }

        // PATCH /api/posts/:id
        if (method === 'PATCH' && !subAction) {
          if (!currentUser) return sendJson(res, 401, { error: '로그인이 필요합니다.' });
          if (postRow.author_id !== currentUser.id) {
            return sendJson(res, 403, { error: '작성자만 수정할 수 있습니다.' });
          }

          const body = await readJsonBody(req);
          const title = body.title !== undefined ? String(body.title).trim() : postRow.title;
          const content = body.content !== undefined ? String(body.content).trim() : postRow.content;
          const summaryInput = body.summary !== undefined ? String(body.summary).trim() : postRow.summary;
          const category = body.category !== undefined ? String(body.category).trim() : postRow.category;
          const regionId = body.region_id !== undefined ? String(body.region_id).trim() : postRow.region_id;
          const sourceUrl = body.source_url !== undefined ? String(body.source_url).trim() : postRow.source_url;
          const nextStatus =
            body.status === 'draft' || body.status === 'published' ? body.status : postRow.status;

          if (title.length < 2 || title.length > 120) {
            return sendJson(res, 400, { error: '제목은 2~120자 사이여야 합니다.' });
          }
          if (content.length < 5) {
            return sendJson(res, 400, { error: '본문을 5자 이상 입력해주세요.' });
          }
          if (!validCategoryIds.has(category)) {
            return sendJson(res, 400, { error: '유효한 카테고리를 선택해주세요.' });
          }
          const region = db.prepare('SELECT id FROM regions WHERE id = ?').get(regionId);
          if (!region) {
            return sendJson(res, 400, { error: '유효한 지역을 선택해주세요.' });
          }

          const now = new Date().toISOString();
          const summary =
            summaryInput || content.replace(/\s+/g, ' ').slice(0, 110) + (content.length > 110 ? '...' : '');
          const publishedAt =
            nextStatus === 'published' ? postRow.published_at || now : postRow.published_at;

          let rewarded = postRow.published_rewarded;
          if (nextStatus === 'published' && !postRow.published_rewarded) {
            rewarded = 1;
            applyUserScore(db, currentUser.id, SCORE_WEIGHTS.USER_PUBLISH_POST, '뉴스 발행', postId);
          }

          db.prepare(
            `UPDATE posts
             SET title = ?, summary = ?, content = ?, category = ?, region_id = ?,
                 source_url = ?, status = ?, published_rewarded = ?, published_at = ?, updated_at = ?
             WHERE id = ?`
          ).run(
            title,
            summary,
            content,
            category,
            regionId,
            sourceUrl,
            nextStatus,
            rewarded,
            publishedAt,
            now,
            postId
          );
          recalculatePostMetrics(db, postId);

          const updated = db
            .prepare(
              `SELECT p.*, u.username as author_name, u.score as author_score, r.full_name as region_name
               FROM posts p
               JOIN users u ON u.id = p.author_id
               JOIN regions r ON r.id = p.region_id
               WHERE p.id = ?`
            )
            .get(postId);

          return sendJson(res, 200, { post: formatPost(updated, currentUser.id) });
        }

        // DELETE /api/posts/:id
        if (method === 'DELETE' && !subAction) {
          if (!currentUser) return sendJson(res, 401, { error: '로그인이 필요합니다.' });
          if (postRow.author_id !== currentUser.id) {
            return sendJson(res, 403, { error: '작성자만 삭제할 수 있습니다.' });
          }
          db.prepare('DELETE FROM posts WHERE id = ?').run(postId);
          return sendJson(res, 200, { deleted: true });
        }

        // POST /api/posts/:id/vote
        if (method === 'POST' && subAction === 'vote') {
          if (!currentUser) return sendJson(res, 401, { error: '로그인이 필요합니다.' });
          if (postRow.status !== 'published') {
            return sendJson(res, 400, { error: '발행된 뉴스만 추천할 수 있습니다.' });
          }
          if (postRow.author_id === currentUser.id) {
            return sendJson(res, 400, { error: '본인이 작성한 뉴스는 추천할 수 없습니다.' });
          }

          const existingVote = db
            .prepare('SELECT 1 FROM post_votes WHERE post_id = ? AND user_id = ?')
            .get(postId, currentUser.id);

          let voted = false;
          if (existingVote) {
            db.prepare('DELETE FROM post_votes WHERE post_id = ? AND user_id = ?').run(
              postId,
              currentUser.id
            );
            applyUserScore(
              db,
              postRow.author_id,
              -SCORE_WEIGHTS.USER_RECEIVE_UPVOTE,
              '뉴스 추천 취소',
              postId
            );
            applyUserScore(
              db,
              currentUser.id,
              -SCORE_WEIGHTS.USER_GIVE_UPVOTE,
              '추천 참여 취소',
              postId
            );
          } else {
            const now = new Date().toISOString();
            db.prepare('INSERT INTO post_votes (post_id, user_id, created_at) VALUES (?, ?, ?)').run(
              postId,
              currentUser.id,
              now
            );
            applyUserScore(
              db,
              postRow.author_id,
              SCORE_WEIGHTS.USER_RECEIVE_UPVOTE,
              '뉴스 추천 받음',
              postId
            );
            applyUserScore(
              db,
              currentUser.id,
              SCORE_WEIGHTS.USER_GIVE_UPVOTE,
              '뉴스 추천 참여',
              postId
            );
            voted = true;
          }

          const metrics = recalculatePostMetrics(db, postId);
          return sendJson(res, 200, {
            voted,
            upvotes_count: metrics.upvotes,
            base_score: metrics.baseScore,
          });
        }

        // POST /api/posts/:id/comments
        if (method === 'POST' && subAction === 'comments') {
          if (!currentUser) return sendJson(res, 401, { error: '로그인이 필요합니다.' });
          if (postRow.status !== 'published') {
            return sendJson(res, 400, { error: '발행된 뉴스에만 댓글을 달 수 있습니다.' });
          }

          const body = await readJsonBody(req);
          const content = String(body.content || '').trim();
          if (content.length < 2 || content.length > 500) {
            return sendJson(res, 400, { error: '댓글은 2~500자 사이여야 합니다.' });
          }

          const now = new Date().toISOString();
          const result = db
            .prepare('INSERT INTO comments (post_id, author_id, content, created_at) VALUES (?, ?, ?, ?)')
            .run(postId, currentUser.id, content, now);

          if (currentUser.id !== postRow.author_id) {
            applyUserScore(
              db,
              currentUser.id,
              SCORE_WEIGHTS.USER_WRITE_COMMENT,
              '댓글 작성',
              postId
            );
          }

          const metrics = recalculatePostMetrics(db, postId);
          const comment = db
            .prepare(
              `SELECT c.*, u.username as author_name, u.score as author_score
               FROM comments c JOIN users u ON u.id = c.author_id
               WHERE c.id = ?`
            )
            .get(result.lastInsertRowid);

          return sendJson(res, 201, {
            comment: {
              ...comment,
              author_rank: getUserRank(comment.author_score).name,
            },
            comments_count: metrics.totalComments,
            base_score: metrics.baseScore,
          });
        }

        // POST /api/posts/:id/moderate (편집자 글 내리기/복구)
        if (method === 'POST' && subAction === 'moderate') {
          if (!currentUser) return sendJson(res, 401, { error: '로그인이 필요합니다.' });
          if (!currentRank?.canModerate) {
            return sendJson(res, 403, { error: '수석 편집자 이상 계급만 글을 내리거나 복구할 수 있습니다.' });
          }

          const body = await readJsonBody(req);
          const action = body.action === 'restore' ? 'restore' : 'hide';
          const reason = String(body.reason || '').trim();

          if (action === 'hide' && reason.length < 2) {
            return sendJson(res, 400, { error: '글 내리기 사유를 2자 이상 입력해주세요.' });
          }

          const now = new Date().toISOString();
          if (action === 'hide') {
            db.prepare(
              'UPDATE posts SET is_hidden = 1, moderation_reason = ?, moderated_by = ?, moderated_at = ? WHERE id = ?'
            ).run(reason, currentUser.id, now, postId);
          } else {
            db.prepare(
              "UPDATE posts SET is_hidden = 0, moderation_reason = '', moderated_by = NULL, moderated_at = NULL WHERE id = ?"
            ).run(postId);
          }

          const updated = db
            .prepare(
              `SELECT p.*, u.username as author_name, u.score as author_score, r.full_name as region_name
               FROM posts p
               JOIN users u ON u.id = p.author_id
               JOIN regions r ON r.id = p.region_id
               WHERE p.id = ?`
            )
            .get(postId);

          return sendJson(res, 200, { post: formatPost(updated, currentUser.id) });
        }

        // POST /api/posts/:id/warn (편집자 경고 조치)
        if (method === 'POST' && subAction === 'warn') {
          if (!currentUser) return sendJson(res, 401, { error: '로그인이 필요합니다.' });
          if (!currentRank?.canModerate) {
            return sendJson(res, 403, { error: '수석 편집자 이상 계급만 경고 조치를 할 수 있습니다.' });
          }
          if (postRow.author_id === currentUser.id) {
            return sendJson(res, 400, { error: '본인에게 경고 조치를 할 수 없습니다.' });
          }

          const body = await readJsonBody(req);
          const reason = String(body.reason || '').trim();
          if (reason.length < 2) {
            return sendJson(res, 400, { error: '경고 사유를 2자 이상 입력해주세요.' });
          }

          const now = new Date().toISOString();
          db.prepare(
            'INSERT INTO warnings (user_id, moderator_id, post_id, reason, created_at) VALUES (?, ?, ?, ?, ?)'
          ).run(postRow.author_id, currentUser.id, postId, reason, now);

          applyUserScore(
            db,
            postRow.author_id,
            SCORE_WEIGHTS.USER_WARNING_PENALTY,
            `편집자 경고: ${reason}`,
            postId
          );

          const targetUser = db.prepare('SELECT score FROM users WHERE id = ?').get(postRow.author_id);
          return sendJson(res, 201, {
            warned: true,
            target_user_score: targetUser.score,
            target_user_rank: getUserRank(targetUser.score).name,
          });
        }

        // POST /api/posts/:id/verify (편집자 뉴스 신뢰도 검증 뱃지 설정)
        if (method === 'POST' && subAction === 'verify') {
          if (!currentUser) return sendJson(res, 401, { error: '로그인이 필요합니다.' });
          if (!currentRank?.canModerate) {
            return sendJson(res, 403, { error: '수석 편집자 이상 계급만 사실 검증 상태를 변경할 수 있습니다.' });
          }

          const body = await readJsonBody(req);
          const nextStatus = String(body.status || '').trim();
          const note = String(body.note || '').trim();
          if (!VERIFICATION_STATUSES[nextStatus]) {
            return sendJson(res, 400, { error: '유효한 검증 상태가 아닙니다.' });
          }

          const now = new Date().toISOString();
          let rewardedFlag = postRow.verification_rewarded;
          if (nextStatus === 'verified' && postRow.verification_rewarded !== 1) {
            rewardedFlag = 1;
            applyUserScore(
              db,
              postRow.author_id,
              SCORE_WEIGHTS.USER_VERIFIED_BONUS,
              '뉴스 사실 확인(Verified) 보너스',
              postId
            );
          } else if (nextStatus === 'misinfo' && postRow.verification_rewarded !== -1) {
            rewardedFlag = -1;
            applyUserScore(
              db,
              postRow.author_id,
              SCORE_WEIGHTS.USER_MISINFO_PENALTY,
              '잘못된 정보(Misinfo) 판정 감점',
              postId
            );
          }

          db.prepare(
            `UPDATE posts
             SET verification_status = ?, verification_note = ?, verified_by = ?, verified_at = ?, verification_rewarded = ?
             WHERE id = ?`
          ).run(nextStatus, note, currentUser.id, now, rewardedFlag, postId);

          recalculatePostMetrics(db, postId);
          const updated = db
            .prepare(
              `SELECT p.*, u.username as author_name, u.score as author_score, r.full_name as region_name
               FROM posts p
               JOIN users u ON u.id = p.author_id
               JOIN regions r ON r.id = p.region_id
               WHERE p.id = ?`
            )
            .get(postId);

          return sendJson(res, 200, { post: formatPost(updated, currentUser.id) });
        }
      }

      return sendJson(res, 404, { error: '요청한 API 경로를 찾을 수 없습니다.' });
    } catch (err) {
      if (err.message === 'INVALID_JSON') {
        return sendJson(res, 400, { error: '잘못된 JSON 형식입니다.' });
      }
      if (err.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, { error: '요청 본문이 너무 큽니다.' });
      }
      console.error('[Server Error]', err);
      return sendJson(res, 500, { error: '서버 내부 오류가 발생했습니다.' });
    }
  };
}

export function createServer(options = {}) {
  return http.createServer(createRequestHandler(options));
}

function serveStatic(publicDir, pathname, res) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.resolve(publicDir, '.' + safePath);

  if (!resolved.startsWith(path.resolve(publicDir))) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  let target = resolved;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    target = path.join(publicDir, 'index.html');
  }

  if (!fs.existsSync(target)) {
    res.writeHead(404);
    return res.end('Not Found');
  }

  const ext = path.extname(target);
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const content = fs.readFileSync(target);
  res.writeHead(200, { 'Content-Type': contentType });
  res.end(content);
}
