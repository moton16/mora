export const BRIDGE_LIMITS = {
  MAX_BATCH_ADD: 100,
  MAX_BATCH_ENRICH: 50,
  MAX_BATCH_MASTER: 200,
  MAX_BATCH_SCHEDULE: 500,
  MAX_PAGE_SIZE: 100,
  MAX_ARTICLE_BYTES: 65_536,
  MIN_FSRS_FIT_LOGS: 500,
  MAX_REASON_LEN: 200,
  MIN_REASON_LEN: 4,
} as const;

export type BridgeErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'BATCH_LIMIT_EXCEEDED'
  | 'USER_NOTE_PROTECTED'
  | 'INSUFFICIENT_LOGS'
  | 'OVERFIT_REJECTED'
  | 'DB_LOCKED'
  | 'SYNC_CIRCUIT_OPEN'
  | 'SYNC_LOCK_HELD'
  | 'CONFLICT_DETECTED'
  | 'CONFIG_MISSING'
  | 'INTERNAL_ERROR';

export const CLI_EXIT_CODE = {
  OK: 0,
  ERROR: 1,
  INVALID_ARGS: 2,
  DB_LOCKED: 3,
  GUARD_REJECTED: 4,
  PARTIAL_REVERT_CONFLICT: 5,
  SYNC_DEFERRED: 6,
  NOT_FOUND: 7,
  SIGINT: 130,
} as const;

export class MoraBridgeError extends Error {
  readonly code: BridgeErrorCode;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(
    code: BridgeErrorCode,
    message: string,
    options: { retryable?: boolean; details?: Record<string, unknown>; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'MoraBridgeError';
    this.code = code;
    this.retryable =
      options.retryable ??
      (code === 'DB_LOCKED' || code === 'SYNC_CIRCUIT_OPEN' || code === 'SYNC_LOCK_HELD');
    this.details = options.details;
  }

  toCliExitCode(): number {
    switch (this.code) {
      case 'INVALID_INPUT':
      case 'CONFIG_MISSING':
        return CLI_EXIT_CODE.INVALID_ARGS;
      case 'DB_LOCKED':
        return CLI_EXIT_CODE.DB_LOCKED;
      case 'BATCH_LIMIT_EXCEEDED':
      case 'USER_NOTE_PROTECTED':
      case 'INSUFFICIENT_LOGS':
      case 'OVERFIT_REJECTED':
        return CLI_EXIT_CODE.GUARD_REJECTED;
      case 'SYNC_CIRCUIT_OPEN':
      case 'SYNC_LOCK_HELD':
        return CLI_EXIT_CODE.SYNC_DEFERRED;
      case 'NOT_FOUND':
        return CLI_EXIT_CODE.NOT_FOUND;
      default:
        return CLI_EXIT_CODE.ERROR;
    }
  }

  toToolErrorPayload(): {
    ok: false;
    error: {
      code: BridgeErrorCode;
      message: string;
      retryable: boolean;
      details?: Record<string, unknown>;
    };
  } {
    return {
      ok: false,
      error: {
        code: this.code,
        message: this.message,
        retryable: this.retryable,
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}
