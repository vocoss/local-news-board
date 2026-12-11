/**
 * 점수 체계, 신뢰도 검증 및 6단계 계급/권한 계산 모듈
 */

export const SCORE_WEIGHTS = {
  POST_UPVOTE: 10,
  POST_COMMENT: 3,
  POST_VIEW: 0.2,
  POST_VIEW_CAP: 20,
  POST_SOURCE_BONUS: 5,

  USER_PUBLISH_POST: 15,
  USER_RECEIVE_UPVOTE: 5,
  USER_WRITE_COMMENT: 2,
  USER_GIVE_UPVOTE: 1,
  USER_WARNING_PENALTY: -10,
  USER_VERIFIED_BONUS: 10,
  USER_MISINFO_PENALTY: -15,
};

export const VERIFICATION_STATUSES = {
  unverified: {
    id: 'unverified',
    label: '미확인',
    multiplier: 1.0,
    bonus: 0,
    hotMultiplier: 1.0,
  },
  checking: {
    id: 'checking',
    label: '확인중',
    multiplier: 1.0,
    bonus: 0,
    hotMultiplier: 1.0,
  },
  verified: {
    id: 'verified',
    label: '확인됨',
    multiplier: 1.25,
    bonus: 10,
    hotMultiplier: 1.0,
  },
  misinfo: {
    id: 'misinfo',
    label: '잘못된 정보',
    multiplier: 0.2,
    bonus: 0,
    hotMultiplier: 0.1,
  },
};

export function getVerificationMeta(status = 'unverified') {
  return VERIFICATION_STATUSES[status] || VERIFICATION_STATUSES.unverified;
}

export const USER_RANKS = [
  {
    level: 6,
    minScore: 400,
    name: '우리동네 편집장',
    badge: 'editor-chief',
    dailyPostLimit: 10,
    canModerate: true,
    permissionsLabel: '하루 10개 작성 · 글 내리기 · 경고 조치 · 사실 검증',
  },
  {
    level: 5,
    minScore: 250,
    name: '수석 편집자',
    badge: 'editor',
    dailyPostLimit: 8,
    canModerate: true,
    permissionsLabel: '하루 8개 작성 · 글 내리기 · 경고 조치 · 사실 검증',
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
 * 뉴스 점수 상세 내역 및 최종 점수 계산
 */
export function getPostScoreBreakdown({
  upvotes = 0,
  otherComments = 0,
  views = 0,
  hasSource = false,
  verificationStatus = 'unverified',
}) {
  const upvoteScore = Math.max(0, upvotes) * SCORE_WEIGHTS.POST_UPVOTE;
  const commentScore = Math.max(0, otherComments) * SCORE_WEIGHTS.POST_COMMENT;
  const viewScore = Math.round(
    Math.min(Math.max(0, views) * SCORE_WEIGHTS.POST_VIEW, SCORE_WEIGHTS.POST_VIEW_CAP) * 10
  ) / 10;
  const sourceBonus = hasSource ? SCORE_WEIGHTS.POST_SOURCE_BONUS : 0;
  const meta = getVerificationMeta(verificationStatus);

  const rawScore = upvoteScore + commentScore + viewScore + sourceBonus;
  const totalScore = Math.max(
    0,
    Math.round((rawScore + meta.bonus) * meta.multiplier * 10) / 10
  );

  return {
    upvoteScore,
    commentScore,
    viewScore,
    sourceBonus,
    verificationBonus: meta.bonus,
    verificationMultiplier: meta.multiplier,
    verificationLabel: meta.label,
    totalScore,
  };
}

/**
 * 뉴스 기본 점수 계산
 */
export function calculateBaseScore(params) {
  return getPostScoreBreakdown(params).totalScore;
}

/**
 * 시간 감쇠 및 검증 상태가 적용된 인기 점수(Hot Score) 계산
 */
export function calculateHotScore(
  baseScore,
  publishedAtIso,
  nowMs = Date.now(),
  verificationStatus = 'unverified'
) {
  const publishedMs = publishedAtIso ? new Date(publishedAtIso).getTime() : nowMs;
  const ageHours = Math.max(0, (nowMs - publishedMs) / (1000 * 60 * 60));
  const meta = getVerificationMeta(verificationStatus);
  const hot = ((Math.max(0, baseScore) + 1) / Math.pow(ageHours + 2, 1.5)) * meta.hotMultiplier;
  return Math.round(hot * 10000) / 10000;
}
