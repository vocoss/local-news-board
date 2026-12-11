/**
 * 점수 체계 및 6단계 계급/권한 계산 모듈
 */

export const SCORE_WEIGHTS = {
  POST_UPVOTE: 10,
  POST_COMMENT: 3,
  POST_VIEW: 0.2,
  POST_VIEW_CAP: 20,

  USER_PUBLISH_POST: 15,
  USER_RECEIVE_UPVOTE: 5,
  USER_WRITE_COMMENT: 2,
  USER_GIVE_UPVOTE: 1,
  USER_WARNING_PENALTY: -10,
};

export const USER_RANKS = [
  {
    level: 6,
    minScore: 400,
    name: '우리동네 편집장',
    badge: 'editor-chief',
    dailyPostLimit: 10,
    canModerate: true,
    permissionsLabel: '하루 10개 작성 · 글 내리기 · 경고 조치',
  },
  {
    level: 5,
    minScore: 250,
    name: '수석 편집자',
    badge: 'editor',
    dailyPostLimit: 8,
    canModerate: true,
    permissionsLabel: '하루 8개 작성 · 글 내리기 · 경고 조치',
  },
  {
    level: 4,
    minScore: 150,
    name: '지역 리포터',
    badge: 'reporter',
    dailyPostLimit: 6,
    canModerate: false,
    permissionsLabel: '하루 6개 작성 · 뉴스 발행 · 추천/댓글',
  },
  {
    level: 3,
    minScore: 80,
    name: '골목 통신원',
    badge: 'correspondent',
    dailyPostLimit: 4,
    canModerate: false,
    permissionsLabel: '하루 4개 작성 · 뉴스 발행 · 추천/댓글',
  },
  {
    level: 2,
    minScore: 30,
    name: '동네 주민',
    badge: 'resident',
    dailyPostLimit: 2,
    canModerate: false,
    permissionsLabel: '하루 2개 작성 · 뉴스 발행 · 추천/댓글',
  },
  {
    level: 1,
    minScore: 0,
    name: '새싹 이웃',
    badge: 'seedling',
    dailyPostLimit: 1,
    canModerate: false,
    permissionsLabel: '하루 1개 작성 · 뉴스 발행 · 추천/댓글',
  },
];

/**
 * 사용자 점수에 따른 6단계 지역 주민 계급 및 권한 반환
 */
export function getUserRank(score = 0) {
  const safeScore = Math.max(0, Number(score) || 0);
  for (const rank of USER_RANKS) {
    if (safeScore >= rank.minScore) {
      return rank;
    }
  }
  return USER_RANKS[USER_RANKS.length - 1];
}

/**
 * 뉴스 기본 점수 계산
 * base_score = (upvotes * 10) + (other_comments * 3) + min(views * 0.2, 20)
 */
export function calculateBaseScore({ upvotes = 0, otherComments = 0, views = 0 }) {
  const upvoteScore = Math.max(0, upvotes) * SCORE_WEIGHTS.POST_UPVOTE;
  const commentScore = Math.max(0, otherComments) * SCORE_WEIGHTS.POST_COMMENT;
  const viewScore = Math.min(
    Math.max(0, views) * SCORE_WEIGHTS.POST_VIEW,
    SCORE_WEIGHTS.POST_VIEW_CAP
  );
  return Math.round((upvoteScore + commentScore + viewScore) * 10) / 10;
}

/**
 * 시간 감쇠가 적용된 인기 점수(Hot Score) 계산
 * hot_score = (base_score + 1) / ((age_hours + 2) ^ 1.5)
 */
export function calculateHotScore(baseScore, publishedAtIso, nowMs = Date.now()) {
  const publishedMs = publishedAtIso ? new Date(publishedAtIso).getTime() : nowMs;
  const ageHours = Math.max(0, (nowMs - publishedMs) / (1000 * 60 * 60));
  const hot = (Math.max(0, baseScore) + 1) / Math.pow(ageHours + 2, 1.5);
  return Math.round(hot * 10000) / 10000;
}
