import type { ReviewGit } from '../../../application/review';
import { listCommits } from './commits';
import { currentBranch, getRawDiff, listBranches, readFileAtRef, readWorkingFile } from './git';
import { readImage } from './image';
import { parseDiff } from './parse';

export const reviewGit: ReviewGit = {
  readDiff: async (repo, query) => parseDiff(await getRawDiff(repo, query.mode, query.base, query.head)),
  readFile: (repo, path, ref) => (ref ? readFileAtRef(repo, path, ref) : readWorkingFile(repo, path)),
  currentBranch,
  listBranches,
  listCommits,
  readImage,
};
