import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateBaseScore,
  calculateHotScore,
  getUserRank,
} from '../src/scoring.js';

describe('Scoring & 6-Tier Rank System', () => {
  it('assigns correct 6-tier user ranks, daily limits, and moderation permissions', () => {
    const r1 = getUserRank(0);
    assert.equal(r1.name, '새싹 이웃');
    assert.equal(r1.level, 1);
    assert.equal(r1.dailyPostLimit, 1);
    assert.equal(r1.canModerate, false);

    const r2 = getUserRank(30);
    assert.equal(r2.name, '동네 주민');
    assert.equal(r2.level, 2);
    assert.equal(r2.dailyPostLimit, 2);
    assert.equal(r2.canModerate, false);

    const r3 = getUserRank(80);
    assert.equal(r3.name, '골목 통신원');
    assert.equal(r3.level, 3);
    assert.equal(r3.dailyPostLimit, 4);
    assert.equal(r3.canModerate, false);

    const r4 = getUserRank(150);
    assert.equal(r4.name, '지역 리포터');
    assert.equal(r4.level, 4);
    assert.equal(r4.dailyPostLimit, 6);
    assert.equal(r4.canModerate, false);

    const r5 = getUserRank(250);
    assert.equal(r5.name, '수석 편집자');
    assert.equal(r5.level, 5);
    assert.equal(r5.dailyPostLimit, 8);
    assert.equal(r5.canModerate, true);

    const r6 = getUserRank(400);
    assert.equal(r6.name, '우리동네 편집장');
    assert.equal(r6.level, 6);
    assert.equal(r6.dailyPostLimit, 10);
    assert.equal(r6.canModerate, true);
  });

  it('calculates base score with view cap at 20, source bonus, and verification multipliers', () => {
    const score = calculateBaseScore({ upvotes: 3, otherComments: 2, views: 200 });
    assert.equal(score, 56);

    const verifiedWithSource = calculateBaseScore({
      upvotes: 2,
      otherComments: 1,
      views: 10,
      hasSource: true,
      verificationStatus: 'verified',
    });
    // raw = 20 + 3 + 2 + 5 = 30; (30 + 10) * 1.25 = 50
    assert.equal(verifiedWithSource, 50);

    const misinfoScore = calculateBaseScore({
      upvotes: 2,
      otherComments: 1,
      views: 10,
      hasSource: false,
      verificationStatus: 'misinfo',
    });
    // raw = 25; 25 * 0.2 = 5
    assert.equal(misinfoScore, 5);
  });

  it('applies time decay so newer posts rank higher given equal base score', () => {
    const now = Date.now();
    const oneHourAgo = new Date(now - 1 * 3600 * 1000).toISOString();
    const tenHoursAgo = new Date(now - 10 * 3600 * 1000).toISOString();

    const hotNew = calculateHotScore(30, oneHourAgo, now);
    const hotOld = calculateHotScore(30, tenHoursAgo, now);
    assert.ok(hotNew > hotOld);
  });
});
