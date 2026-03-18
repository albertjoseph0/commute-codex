import crypto from 'node:crypto';

type LogLevel = 'info' | 'warn' | 'error';

const MAX_LOG_DEPTH = 5;
const MAX_STRING_LENGTH = 400;
const MAX_ARRAY_ITEMS = 20;
const REDACTED_VALUE = '[REDACTED]';
const TRUNCATED_VALUE = '[TRUNCATED]';
const MAX_DEPTH_VALUE = '[MAX_DEPTH]';
const SENSITIVE_KEY_PATTERN = /(authorization|api[-_]?key|secret|token|password|cookie|session[-_]?key|code[-_]?verifier)/iu;
const SECRET_SEGMENT_PATTERNS: RegExp[] = [
  /(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/giu,
  /(["']?(?:access|refresh|id|client)[-_]?token["']?\s*[:=]\s*["'])[^"']+(["'])/giu,
  /(["']?client[-_]?secret["']?\s*[:=]\s*["'])[^"']+(["'])/giu,
  /([?&](?:code|token|api[_-]?key|client_secret|refresh_token)=)[^&\s]+/giu
];

type UnknownObject = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const truncateValue = (value: string): string =>
  value.length <= MAX_STRING_LENGTH ? value : `${value.slice(0, MAX_STRING_LENGTH)}…${TRUNCATED_VALUE}`;

const redactSecretSegments = (value: string): string => {
  let nextValue = value;
  for (const pattern of SECRET_SEGMENT_PATTERNS) {
    nextValue = nextValue.replace(pattern, (_match, prefix: string, suffix: string = '') => {
      if (prefix.startsWith('?') || prefix.startsWith('&')) {
        return `${prefix}${REDACTED_VALUE}`;
      }

      return `${prefix}${REDACTED_VALUE}${suffix}`;
    });
  }

  return nextValue;
};

const sanitizeString = (value: string): string => truncateValue(redactSecretSegments(value));

const sanitizeUnknown = (value: unknown, depth: number): unknown => {
  if (depth > MAX_LOG_DEPTH) {
    return MAX_DEPTH_VALUE;
  }

  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return sanitizeString(value);
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value);
  }

  if (typeof value === 'boolean' || typeof value === 'bigint') {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeString(value.message)
    };
  }

  if (Array.isArray(value)) {
    const sanitizedItems = value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeUnknown(item, depth + 1));
    if (value.length > MAX_ARRAY_ITEMS) {
      sanitizedItems.push(`[+${value.length - MAX_ARRAY_ITEMS} more]`);
    }
    return sanitizedItems;
  }

  if (isRecord(value)) {
    const sanitized: UnknownObject = {};
    for (const [key, nestedValue] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        sanitized[key] = REDACTED_VALUE;
      } else {
        sanitized[key] = sanitizeUnknown(nestedValue, depth + 1);
      }
    }
    return sanitized;
  }

  return sanitizeString(String(value));
};

const readNumberProperty = (value: unknown, key: string): number | undefined => {
  if (!isRecord(value)) {
    return undefined;
  }

  const candidate = value[key];
  return typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : undefined;
};

const readStringProperty = (value: unknown, key: string): string | undefined => {
  if (!isRecord(value)) {
    return undefined;
  }

  const candidate = value[key];
  return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate : undefined;
};

export const toPublicErrorMessage = (message: unknown, fallback: string): string => {
  if (typeof message !== 'string') {
    return fallback;
  }

  const sanitized = sanitizeString(message).trim();
  return sanitized.length > 0 ? sanitized : fallback;
};

export const toErrorDetails = (error: unknown): UnknownObject => {
  if (error instanceof Error) {
    return sanitizeUnknown(
      {
        name: error.name,
        message: error.message,
        statusCode: readNumberProperty(error as unknown as UnknownObject, 'statusCode'),
        reason: readStringProperty(error as unknown as UnknownObject, 'reason'),
        upstreamStatus: readNumberProperty(error as unknown as UnknownObject, 'upstreamStatus')
      },
      0
    ) as UnknownObject;
  }

  return {
    name: 'UnknownError',
    message: toPublicErrorMessage(error, 'An unknown error occurred.')
  };
};

export const toPrivacySafeId = (value: string, prefix = 'ref'): string => {
  const digest = crypto.createHash('sha256').update(value).digest('hex').slice(0, 12);
  return `${prefix}:${digest}`;
};

export const logEvent = (event: string, details: UnknownObject = {}, level: LogLevel = 'info'): void => {
  const payload = sanitizeUnknown(
    {
      timestamp: new Date().toISOString(),
      level,
      event,
      ...details
    },
    0
  );

  const line = JSON.stringify(payload);
  if (level === 'error') {
    console.error(line);
    return;
  }

  if (level === 'warn') {
    console.warn(line);
    return;
  }

  console.log(line);
};
