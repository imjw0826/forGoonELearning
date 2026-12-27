import assert from 'node:assert/strict';
import test from 'node:test';
import { redactTrackedUrl } from '../lib/analytics-url.ts';

const o = 'https://example.com';

test('course and lecture ids, search text and hashes are removed', () => {
  assert.equal(redactTrackedUrl(`${o}/courses/98b8-ab`), `${o}/courses/[courseId]`);
  assert.equal(redactTrackedUrl(`${o}/courses/98b8-ab/lectures/12-cd?q=secret#t`), `${o}/courses/[courseId]/lectures/[lectureId]`);
  assert.equal(redactTrackedUrl(`${o}/courses/98b8-ab/lectures/newer`), `${o}/courses/[courseId]/lectures/[lectureId]`);
});

test('static paths are kept', () => {
  assert.equal(redactTrackedUrl(`${o}/`), `${o}/`);
  assert.equal(redactTrackedUrl(`${o}/courses/98b8-ab/lectures/new`), `${o}/courses/[courseId]/lectures/new`);
});
