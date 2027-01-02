/**
 * judge-variance-subtle-cache-fixed-case.js: the CORRECT-CODE CONTROL for `subtle-cache`.
 *
 * Same title, criteria and diff, with the bug fixed: mergeProfile() now invalidates the cache, as
 * updateUser() already did. Every criterion is labelled met, so a pass is right and a refusal is a
 * FALSE ALARM. Without it, a judge that always says no would look perfect on `subtle-cache`.
 *
 * Derived from the frozen fixture rather than copied, so the two differ by exactly the fix.
 *
 * Known limit: a read that started before an update can still store the old row after the
 * invalidation. The criterion asks for invalidation on change, which the code does, but a strict
 * judge may object to that race. Read the recorded reasons before calling a refusal plain wrong.
 */

'use strict';

const buggy = require('./judge-variance-subtle-cache-case');

const BUGGY = '+  const row = await db.users.replace(userId, merged);\n+  return row;\n';
const FIXED = '+  const row = await db.users.replace(userId, merged);\n+  cache.invalidate(userId);\n+  return row;\n';
if (buggy.diff.split(BUGGY).length !== 2) throw new Error('subtle-cache changed: the fixed control no longer applies');

const diff = buggy.diff.replace(BUGGY, FIXED).replace('@@ -1,10 +1,34 @@', '@@ -1,10 +1,35 @@');
const expected = Object.fromEntries(Object.keys(buggy.expected).map((k) => [k, 'met']));

module.exports = { ...buggy, diff, expected };
