'use strict';

/* ------------------------------------------------------------------ *
 * 并发/锁
 * ------------------------------------------------------------------ */

function createSemaphore(limit) {
  let active = 0;
  const queue = [];
  return {
    async acquire() {
      if (active < limit) {
        active += 1;
        return;
      }
      await new Promise((resolve) => queue.push(resolve));
      active += 1;
    },
    release() {
      active -= 1;
      const next = queue.shift();
      if (next) next();
    },
    get active() {
      return active;
    }
  };
}

function createLockTable() {
  const tails = new Map();
  function withLock(key, fn) {
    const prev = tails.get(key) || Promise.resolve();
    const run = prev.then(fn, fn);
    tails.set(key, run.catch(() => {}));
    return run;
  }
  /**
   * 按固定顺序获取多个锁（避免死锁），执行完自动释放。
   */
  function runWithLocks(keys, fn) {
    const unique = [...new Set((keys || []).filter(Boolean))].sort();
    const nested = unique.reduceRight(
      (inner, key) => () => withLock(key, inner),
      fn
    );
    return nested();
  }
  return { runWithLocks };
}

module.exports = { createSemaphore, createLockTable };
