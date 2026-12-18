export class ReviewerError extends Error {}

export type ReviewStorageErrorCode = 'review_invalid' | 'review_unsupported_version' | 'review_access_denied' | 'review_io_error';

export class ReviewStorageError extends Error {
  constructor(public code: ReviewStorageErrorCode, message: string, cause?: unknown) {
    super(message, { cause });
  }
}

export class AgentStorageError extends Error {}
