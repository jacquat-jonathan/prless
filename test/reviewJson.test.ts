import { describe, expect, it } from 'vitest';
import { decodeReview, encodeReview } from '../src/adapters/out/filesystem/review-json';
import { legacyReview } from './helpers/savedReview';

describe('review JSON translation', () => {
  it.each(['{}', '{"comments":[]}', '{"viewed":{}}'])('uses legacy defaults for %s', (raw) => {
    expect(decodeReview(raw)).toEqual({ comments: [], viewed: {} });
  });

  it.each([
    '{', 'null', '[]', '{"version":1}', '{"version":0}', '{"version":null}', '{"version":"1"}', '{"version":1.5}',
    '{"unknown":true}', '{"comments":null}', '{"comments":[true]}', '{"viewed":null}', '{"viewed":{"": "hash"}}',
    '{"viewed":{"x":false}}', '{"viewed":{"x":""}}',
  ])('rejects invalid documents (%s)', (raw) => {
    expect(() => decodeReview(raw)).toThrow(expect.objectContaining({ code: 'review_invalid' }));
  });

  it.each([
    { scope: 'other' }, { text: null }, { id: '' }, { status: 'other' }, { outdated: 0 },
    { createdAt: '' }, { createdAt: 'yesterday' }, { anchor: null }, { anchor: {} }, { path: 'extra' },
    { anchor: { path: '', side: 'new', startLine: 1, endLine: 1, code: ['x'] } },
    { anchor: { path: 'a', side: 'left', startLine: 1, endLine: 1, code: ['x'] } },
    { anchor: { path: 'a', side: 'new', startLine: '1', endLine: 1, code: ['x'] } },
    { anchor: { path: 'a', side: 'new', startLine: 0, endLine: 1, code: ['x'] } },
    { anchor: { path: 'a', side: 'new', startLine: 1.5, endLine: 1, code: ['x'] } },
    { anchor: { path: 'a', side: 'new', startLine: 2, endLine: 1, code: [] } },
    { anchor: { path: 'a', side: 'new', startLine: 1, endLine: 1, code: 'x' } },
    { anchor: { path: 'a', side: 'new', startLine: 1, endLine: 2, code: ['x'] } },
    { anchor: { path: 'a', side: 'new', startLine: 1, endLine: 1, code: [1] } },
    { scope: 'overall', path: 'extra' }, { scope: 'file', path: '' },
  ])('rejects an inconsistent comment (%j)', async (change) => {
    const original = decodeReview(await legacyReview()).comments[0];
    const raw = JSON.stringify({ comments: [{ ...original, ...change }] });
    expect(() => decodeReview(raw)).toThrow(expect.objectContaining({ code: 'review_invalid' }));
  });

  it('rejects duplicate comment identities', async () => {
    const original = decodeReview(await legacyReview()).comments[0];
    expect(() => decodeReview(JSON.stringify({ comments: [original, original] }))).toThrow(
      expect.objectContaining({ code: 'review_invalid' }),
    );
  });

  it('retains supported legacy fields, including unknown comment metadata and prototype-like file paths', async () => {
    const original = decodeReview(await legacyReview()).comments[0];
    const review = { comments: [{ ...original, author: 'legacy' }], viewed: { ['__proto__']: 'hash' } };
    expect(decodeReview(encodeReview(review))).toEqual(review);
  });
});
