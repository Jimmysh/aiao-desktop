import { expect, it } from 'vitest';

import { patchRows } from './git-patch';

const rows = (patch: string) =>
  patchRows(patch).map(({ kind, old, now, text }) => `${kind} ${old ?? '-'} ${now ?? '-'} ${text}`);

it('每行带上改动前后的行号，不显示文件头', () => {
  const patch = `diff --git a/a.txt b/a.txt
index 1..2 100644
--- a/a.txt
+++ b/a.txt
@@ -3,3 +3,3 @@ title
 same
--- was a comment
+++ now a comment

@@ -20 +20,2 @@
 last
+more
\\ No newline at end of file
`;
  expect(rows(patch)).toEqual([
    'hunk - - @@ -3,3 +3,3 @@ title',
    'same 3 3 same',
    'delete 4 - -- was a comment',
    'add - 4 ++ now a comment',
    'same 5 5 ',
    'hunk - - @@ -20 +20,2 @@',
    'same 20 20 last',
    'add - 21 more',
    'meta - - No newline at end of file'
  ]);
});

it('有冲突的文件按两列标记分类，只标现在的行号', () => {
  const patch = 'diff --cc a.txt\n@@@ -1,2 -1,2 +1,4 @@@\n  same\n++<<<<<<< ours\n +mine\n- theirs\n';
  expect(rows(patch)).toEqual([
    'hunk - - @@@ -1,2 -1,2 +1,4 @@@',
    'same - 1 same',
    'add - 2 <<<<<<< ours',
    'add - 3 mine',
    'delete - - theirs'
  ]);
});

it('没有内容，或只改了名字，就没有行', () => {
  expect(rows('')).toEqual([]);
  expect(rows('diff --git a/x b/y\nsimilarity index 100%\nrename from x\nrename to y\n')).toEqual([]);
});
