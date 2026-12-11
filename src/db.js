import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './auth.js';
import { calculateBaseScore, SCORE_WEIGHTS } from './scoring.js';

export const CATEGORIES = [
  { id: 'life', label: '생활/교통' },
  { id: 'safety', label: '안전/재난' },
  { id: 'local', label: '동네소식' },
  { id: 'event', label: '행사/모임' },
  { id: 'commerce', label: '맛집/상권' },
];

export const DEFAULT_REGIONS = [
  { id: 'seoul-gangnam', city: '서울', district: '강남구', full_name: '서울 강남구' },
  { id: 'seoul-mapo', city: '서울', district: '마포구', full_name: '서울 마포구' },
  { id: 'seoul-seocho', city: '서울', district: '서초구', full_name: '서울 서초구' },
  { id: 'seoul-songpa', city: '서울', district: '송파구', full_name: '서울 송파구' },
  { id: 'seoul-jongno', city: '서울', district: '종로구', full_name: '서울 종로구' },
  { id: 'gyeonggi-bundang', city: '경기', district: '성남시 분당구', full_name: '경기 성남시 분당구' },
  { id: 'gyeonggi-suwon', city: '경기', district: '수원시 영통구', full_name: '경기 수원시 영통구' },
  { id: 'busan-haeundae', city: '부산', district: '해운대구', full_name: '부산 해운대구' },
  { id: 'incheon-yeonsu', city: '인천', district: '연수구', full_name: '인천 연수구' },
  { id: 'jeju-jeju', city: '제주', district: '제주시', full_name: '제주 제주시' },
];

/**
 * SQLite 데이터베이스 초기화 및 시드 데이터 생성
 */
export function createDatabase(dbPath = 'localpulse.db', { seedSample = true } = {}) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS regions (
      id TEXT PRIMARY KEY,
      city TEXT NOT NULL,
      district TEXT NOT NULL,
      full_name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      region_id TEXT NOT NULL REFERENCES regions(id),
      score INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      region_id TEXT NOT NULL REFERENCES regions(id),
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      content TEXT NOT NULL,
      source_url TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('draft', 'published')),
      published_rewarded INTEGER NOT NULL DEFAULT 0,
      is_hidden INTEGER NOT NULL DEFAULT 0,
      moderation_reason TEXT DEFAULT '',
      moderated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      moderated_at TEXT,
      verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK(verification_status IN ('unverified', 'checking', 'verified', 'misinfo')),
      verification_note TEXT DEFAULT '',
      verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      verified_at TEXT,
      verification_rewarded INTEGER NOT NULL DEFAULT 0,
      views INTEGER NOT NULL DEFAULT 0,
      upvotes_count INTEGER NOT NULL DEFAULT 0,
      comments_count INTEGER NOT NULL DEFAULT 0,
      base_score REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      published_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS post_votes (
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (post_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS score_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      delta INTEGER NOT NULL,
      reason TEXT NOT NULL,
      post_id INTEGER REFERENCES posts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS warnings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      moderator_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      post_id INTEGER REFERENCES posts(id) ON DELETE SET NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_posts_region_status ON posts(region_id, status);
    CREATE INDEX IF NOT EXISTS idx_posts_published_at ON posts(published_at DESC);
    CREATE INDEX IF NOT EXISTS idx_comments_post_id ON comments(post_id);
    CREATE INDEX IF NOT EXISTS idx_warnings_user_id ON warnings(user_id);
  `);

  // Ensure new moderation columns exist on pre-existing DBs
  const postCols = new Set(db.prepare('PRAGMA table_info(posts)').all().map((c) => c.name));
  if (!postCols.has('is_hidden')) {
    db.exec('ALTER TABLE posts ADD COLUMN is_hidden INTEGER NOT NULL DEFAULT 0;');
  }
  if (!postCols.has('moderation_reason')) {
    db.exec("ALTER TABLE posts ADD COLUMN moderation_reason TEXT DEFAULT '';");
  }
  if (!postCols.has('moderated_by')) {
    db.exec('ALTER TABLE posts ADD COLUMN moderated_by INTEGER REFERENCES users(id) ON DELETE SET NULL;');
  }
  if (!postCols.has('moderated_at')) {
    db.exec('ALTER TABLE posts ADD COLUMN moderated_at TEXT;');
  }
  if (!postCols.has('verification_status')) {
    db.exec("ALTER TABLE posts ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'unverified';");
  }
  if (!postCols.has('verification_note')) {
    db.exec("ALTER TABLE posts ADD COLUMN verification_note TEXT DEFAULT '';");
  }
  if (!postCols.has('verified_by')) {
    db.exec('ALTER TABLE posts ADD COLUMN verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL;');
  }
  if (!postCols.has('verified_at')) {
    db.exec('ALTER TABLE posts ADD COLUMN verified_at TEXT;');
  }
  if (!postCols.has('verification_rewarded')) {
    db.exec('ALTER TABLE posts ADD COLUMN verification_rewarded INTEGER NOT NULL DEFAULT 0;');
  }

  const insertRegion = db.prepare(
    'INSERT OR IGNORE INTO regions (id, city, district, full_name) VALUES (?, ?, ?, ?)'
  );
  for (const r of DEFAULT_REGIONS) {
    insertRegion.run(r.id, r.city, r.district, r.full_name);
  }

  if (seedSample) {
    const userCount = db.prepare('SELECT COUNT(*) as cnt FROM users').get().cnt;
    if (userCount === 0) {
      seedInitialData(db);
    }
  }

  return db;
}

function seedInitialData(db) {
  const now = Date.now();
  const hoursAgo = (h) => new Date(now - h * 3600 * 1000).toISOString();

  const insertUser = db.prepare(
    'INSERT INTO users (username, password_hash, region_id, score, created_at) VALUES (?, ?, ?, ?, ?)'
  );
  const demoPass = hashPassword('demo1234');
  const u1 = insertUser.run('마포지기', demoPass, 'seoul-mapo', 270, hoursAgo(72)).lastInsertRowid;
  const u2 = insertUser.run('강남통신원', demoPass, 'seoul-gangnam', 95, hoursAgo(48)).lastInsertRowid;
  const u3 = insertUser.run('분당이웃', demoPass, 'gyeonggi-bundang', 45, hoursAgo(24)).lastInsertRowid;

  const samplePosts = [
    {
      author_id: u1,
      region_id: 'seoul-mapo',
      category: 'life',
      title: '경의선 숲길 야간 조명 개선 및 산책로 정비 완료',
      summary: '연남동에서 대흥역 구간까지 노후 보안등 40여 개가 LED로 교체되어 밤 산책이 한결 안전해졌습니다.',
      content:
        '마포구 경의선 숲길 주요 구간(연남동~대흥역)의 노후 보안등 교체가 이번 주 마무리되었습니다.\n\n특히 자전거 도로와 보행로 경계 구간에 시인성이 높은 바닥 유도등이 추가 설치되어 야간 통행 시 안전사고 위험이 크게 줄어들 것으로 기대됩니다.',
      source_url: 'https://www.mapo.go.kr',
      verification_status: 'verified',
      verification_note: '마포구청 보도자료 확인 완료',
      upvotes: 8,
      comments: 2,
      views: 64,
      hours: 3,
    },
    {
      author_id: u2,
      region_id: 'seoul-gangnam',
      category: 'safety',
      title: '테헤란로 일대 빗물받이 사전 점검 및 준설 작업 안내',
      summary: '집중호우 대비 강남역~선릉역 구간 배수 시설 일제 정비가 주말 오전 진행됩니다.',
      content:
        '강남구청 치수과는 다가오는 장마철을 대비해 테헤란로 저지대 구간의 빗물받이 준설 및 덮개 제거 작업을 실시합니다.\n\n작업 시간 중 일부 우측 차로가 일시 통제될 수 있으니 운전자분들은 참고하시기 바랍니다.',
      source_url: 'https://www.gangnam.go.kr',
      verification_status: 'checking',
      verification_note: '현장 통제 시간 세부 확인 중',
      upvotes: 12,
      comments: 3,
      views: 92,
      hours: 6,
    },
    {
      author_id: u3,
      region_id: 'gyeonggi-bundang',
      category: 'event',
      title: '탄천 야외 북페스티벌 이번 주 토요일 개최',
      summary: '서현역 인근 탄천 수변공원에서 지역 독립서점 15곳이 참여하는 야외 책 축제가 열립니다.',
      content:
        '이번 주 토요일 오전 11시부터 오후 6시까지 탄천 수변공원에서 동네 독립서점들과 함께하는 북페스티벌이 열립니다.\n\n중고 도서 교환 부스와 어린이 그림책 낭독회도 마련되어 있으니 가족 단위 방문을 추천합니다.',
      source_url: '',
      verification_status: 'unverified',
      verification_note: '',
      upvotes: 5,
      comments: 1,
      views: 41,
      hours: 12,
    },
    {
      author_id: u1,
      region_id: 'seoul-mapo',
      category: 'commerce',
      title: '망원시장 주말 장보기 모바일 예약 픽업 시범 운영',
      summary: '미리 앱으로 장바구니를 담아두면 퇴근길에 들러 바로 픽업할 수 있는 서비스가 시작되었습니다.',
      content:
        '망원시장 상인회가 지역 주민 편의를 위해 20여 개 점포를 대상으로 당일 픽업 시범 서비스를 시작했습니다.\n\n오후 4시 이전 주문 시 오후 6시~8시 사이에 지정 픽업존에서 대기 없이 수령 가능합니다.',
      source_url: '',
      verification_status: 'verified',
      verification_note: '상인회 공지 확인 완료',
      upvotes: 4,
      comments: 1,
      views: 35,
      hours: 18,
    },
  ];

  const insertPost = db.prepare(`
    INSERT INTO posts (
      author_id, region_id, category, title, summary, content,
      source_url, status, published_rewarded, verification_status, verification_note,
      views, upvotes_count, comments_count, base_score, created_at, published_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'published', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertScore = db.prepare(
    'INSERT INTO score_events (user_id, delta, reason, post_id, created_at) VALUES (?, ?, ?, ?, ?)'
  );

  for (const p of samplePosts) {
    const ts = hoursAgo(p.hours);
    const baseScore = calculateBaseScore({
      upvotes: p.upvotes,
      otherComments: p.comments,
      views: p.views,
      hasSource: Boolean(p.source_url),
      verificationStatus: p.verification_status,
    });
    const res = insertPost.run(
      p.author_id,
      p.region_id,
      p.category,
      p.title,
      p.summary,
      p.content,
      p.source_url,
      p.verification_status,
      p.verification_note,
      p.views,
      p.upvotes,
      p.comments,
      baseScore,
      ts,
      ts,
      ts
    );
    insertScore.run(p.author_id, SCORE_WEIGHTS.USER_PUBLISH_POST, '뉴스 발행', res.lastInsertRowid, ts);
  }
}

/**
 * 점수 이벤트 기록 및 사용자 총점 갱신
 */
export function applyUserScore(db, userId, delta, reason, postId = null) {
  if (!delta) return;
  const now = new Date().toISOString();
  db.prepare('UPDATE users SET score = MAX(0, score + ?) WHERE id = ?').run(delta, userId);
  db.prepare(
    'INSERT INTO score_events (user_id, delta, reason, post_id, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(userId, delta, reason, postId, now);
}

/**
 * 특정 게시물의 통계(추천수, 타인 댓글수, 조회수)를 바탕으로 base_score 재계산 및 저장
 */
export function recalculatePostMetrics(db, postId) {
  const post = db
    .prepare('SELECT id, author_id, views, source_url, verification_status FROM posts WHERE id = ?')
    .get(postId);
  if (!post) return null;

  const upvotes = db
    .prepare('SELECT COUNT(*) as cnt FROM post_votes WHERE post_id = ?')
    .get(postId).cnt;
  const totalComments = db
    .prepare('SELECT COUNT(*) as cnt FROM comments WHERE post_id = ?')
    .get(postId).cnt;
  const otherComments = db
    .prepare('SELECT COUNT(*) as cnt FROM comments WHERE post_id = ? AND author_id != ?')
    .get(postId, post.author_id).cnt;

  const baseScore = calculateBaseScore({
    upvotes,
    otherComments,
    views: post.views,
    hasSource: Boolean(post.source_url && post.source_url.trim()),
    verificationStatus: post.verification_status || 'unverified',
  });

  db.prepare(
    'UPDATE posts SET upvotes_count = ?, comments_count = ?, base_score = ? WHERE id = ?'
  ).run(upvotes, totalComments, baseScore, postId);

  return { upvotes, totalComments, otherComments, baseScore };
}

/**
 * 오늘(로컬 자정 이후) 사용자가 작성한 게시물 수 조회
 */
export function getTodayPostCount(db, userId) {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const startIso = startOfDay.toISOString();
  return db
    .prepare('SELECT COUNT(*) as cnt FROM posts WHERE author_id = ? AND created_at >= ?')
    .get(userId, startIso).cnt;
}
