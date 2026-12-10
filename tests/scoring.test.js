import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateBaseScore,
  calculateHotScore,
  getUserRank,
} from '../src/scoring.js';

describe('Scoring & Rank System', () => {
  it('assigns correct user ranks by score thresholds', () => {
    assert.equal(getUserRank(0).name, '새싹 이웃');
    assert.equal(getUserRank(49).name, '새싹 이웃');
    assert.equal(getUserRank(50).name, '동네 통신원');
    assert.equal(getUserRank(149).name, '동네 통신원');
    assert.equal(getUserRank(150).name, '지역 리포터');
    assert.equal(getUserRank(399).name, '지역 리포터');
    assert.equal(getUserRank(400).name, '우리동네 편집장');
  });

  it('calculates base score with view cap at 20', () => {
    const score = calculateBaseScore({ upvotes: 3, otherComments: 2, views: 200 });
    // 3*10 + 2*3 + min(200*0.2, 20) = 30 + 6 + 20 = 56
    assert.equal(score, 56);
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
