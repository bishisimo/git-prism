import { reactive } from 'vue';

/** Session-only drafts survive view remounts; messages are never persisted to disk. */
export const commitDrafts = reactive(new Map<string, { message: string; amend: boolean }>());
export const generatingCommitPaths = reactive(new Set<string>());
export const committingPaths = reactive(new Set<string>());
export const commitGenerateSequences = new Map<string, number>();
