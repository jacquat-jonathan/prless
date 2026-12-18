export type ReviewOptions = { dataDir?: string; open?: boolean; preferredPort?: number };
export type ReviewResult = { url: string; port: number; repoId: string; reused: boolean; close?: () => Promise<void> };

export type ReviewOperation = (repoPath: string, opts?: ReviewOptions) => Promise<ReviewResult>;
