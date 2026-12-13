import assert from 'node:assert/strict';
import test from 'node:test';
import { createFailureLimiter, clientIp } from '../lib/rate-limit.ts';

test('blocks a key after maxPerKey failures until the window ends', () => {
  const l = createFailureLimiter({ windowMs: 1000, maxPerKey: 3, maxGlobal: 100 });
  for (let i = 0; i < 3; i++) {
    assert.equal(l.blockedFor('a', 0), 0);
    l.recordFailure('a', 0);
  }
  assert.ok(l.blockedFor('a', 10) > 0);
  assert.equal(l.blockedFor('b', 10), 0);
  assert.equal(l.blockedFor('a', 1001), 0);
});

test('global cap blocks everyone', () => {
  const l = createFailureLimiter({ windowMs: 1000, maxPerKey: 100, maxGlobal: 4 });
  for (let i = 0; i < 4; i++) l.recordFailure(`ip${i}`, 0);
  assert.ok(l.blockedFor('fresh', 1) > 0);
});

test('reset clears a key', () => {
  const l = createFailureLimiter({ windowMs: 1000, maxPerKey: 1, maxGlobal: 100 });
  l.recordFailure('a', 0);
  assert.ok(l.blockedFor('a', 0) > 0);
  l.reset('a');
  assert.equal(l.blockedFor('a', 0), 0);
});

test('clientIp takes the first forwarded address', () => {
  assert.equal(clientIp(new Headers({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8' })), '1.2.3.4');
  assert.equal(clientIp(new Headers({ 'x-real-ip': '9.9.9.9' })), '9.9.9.9');
  assert.equal(clientIp(new Headers()), 'unknown');
});
