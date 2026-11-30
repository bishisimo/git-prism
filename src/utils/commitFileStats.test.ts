import { describe, expect, it } from 'vitest';
import { extractCommitFileStats, buildCommitFileTree } from './commitFileStats';

describe('commit file statistics', () => {
  it('preserves exact counts, binary files and unusual renamed paths', () => {
    const header = 'commit abcdef123\n\n    message\n\n';
    const summary = ' 3 files changed, 120 insertions(+), 8 deletions(-)\n';
    const result = extractCommitFileStats(header + '120\t8\tsrc/中文.ts\0-\t-\tassets/icon.png\0' + '0\t0\t\0old/a.ts\0new/with\tline\nname.ts\0' + summary);
    expect(result.text).toBe(header + summary);
    expect(result.files).toEqual([
      { path: 'src/中文.ts', additions: 120, deletions: 8 },
      { path: 'assets/icon.png', additions: null, deletions: null },
      { path: 'new/with\tline\nname.ts', oldPath: 'old/a.ts', additions: 0, deletions: 0 },
    ]);
  });
  it('keeps empty commit metadata and nests directories before files', () => {
    expect(extractCommitFileStats('commit abcdef123\n\n    empty')).toEqual({ text: 'commit abcdef123\n\n    empty', files: [] });
    const tree = buildCommitFileTree(['README.md', 'src/z.ts', 'src/deep/a.ts'].map(path => ({ path, additions: 1, deletions: 0 })));
    expect(tree.map(n => n.name)).toEqual(['src', 'README.md']);
    expect(tree[0].children.map(n => n.name)).toEqual(['deep', 'z.ts']);
    expect(tree[0].children[0].children[0].file?.path).toBe('src/deep/a.ts');
  });
});
