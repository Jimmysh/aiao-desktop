export interface PatchRow {
  readonly kind: 'hunk' | 'same' | 'add' | 'delete' | 'meta';
  readonly old: number | null;
  readonly now: number | null;
  readonly text: string;
}

/**
 * 把 `git diff` 的输出拆成带行号的行；文件头不要，界面上已经写了文件名。
 * 有冲突的文件同时和两边比较，每行开头有两列标记；这时没有唯一的「原来第几行」，只标现在的行号。
 */
export function patchRows(patch: string): readonly PatchRow[] {
  const rows: PatchRow[] = [];
  let old = 0;
  let now = 0;
  /* 每行开头有几列标记。0 表示还不在块里：文件头里也有 `---` 和 `+++`，不能按首字母分类。 */
  let columns = 0;
  for (const line of patch.replace(/\n$/u, '').split('\n')) {
    const header = /^(@@+) -(\d+)(?:,\d+)? (?:-\d+(?:,\d+)? )*\+(\d+)(?:,\d+)? @@+/u.exec(line);
    if (header) {
      columns = header[1].length - 1;
      [old, now] = [Number(header[2]), Number(header[3])];
      rows.push({ kind: 'hunk', old: null, now: null, text: line });
    } else if (line.startsWith('diff --')) columns = 0;
    else if (!columns) continue;
    else if (line.startsWith('\\')) rows.push({ kind: 'meta', old: null, now: null, text: line.slice(2) });
    else {
      const marks = line.slice(0, columns);
      const kind =
        marks.includes('+') ? 'add'
        : marks.includes('-') ? 'delete'
        : 'same';
      rows.push({
        kind,
        old: columns === 1 && kind !== 'add' ? old++ : null,
        now: kind === 'delete' ? null : now++,
        text: line.slice(columns)
      });
    }
  }
  return rows;
}
