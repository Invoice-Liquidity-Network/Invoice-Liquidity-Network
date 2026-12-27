/**
 * Strict domain-typed environment override parsers for oracle risk-control
 * configuration (`deltaBounds` and `sourceFailover`).
 *
 * Absent or blank environment variables return `undefined` so documented
 * defaults apply. Any non-blank supplied override must parse as a finite
 * number within the field's domain, or initialization fails immediately with
 * an error naming the offending environment variable (never echoing raw values).
 */

function parseFiniteEnvNumber(
  env: Record<string, string | undefined>,
  key: string
): number | undefined {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') {
    return undefined;
  }
  const value = Number(raw.trim());
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid oracle configuration for ${key}: expected a finite number`);
  }
  return value;
}

export function readPositiveIntegerEnv(
  env: Record<string, string | undefined>,
  key: string
): number | undefined {
  const value = parseFiniteEnvNumber(env, key);
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Invalid oracle configuration for ${key}: expected a positive integer (>= 1)`);
  }
  return value;
}

export function readNonNegativeNumberEnv(
  env: Record<string, string | undefined>,
  key: string
): number | undefined {
  const value = parseFiniteEnvNumber(env, key);
  if (value === undefined) {
    return undefined;
  }
  if (value < 0) {
    throw new Error(`Invalid oracle configuration for ${key}: expected a finite number >= 0`);
  }
  return value;
}

export function readPositiveNumberEnv(
  env: Record<string, string | undefined>,
  key: string
): number | undefined {
  const value = parseFiniteEnvNumber(env, key);
  if (value === undefined) {
    return undefined;
  }
  if (value <= 0) {
    throw new Error(`Invalid oracle configuration for ${key}: expected a finite number > 0`);
  }
  return value;
}

export function readFractionEnv(
  env: Record<string, string | undefined>,
  key: string,
  options: { minExclusive?: boolean } = {}
): number | undefined {
  const value = parseFiniteEnvNumber(env, key);
  if (value === undefined) {
    return undefined;
  }
  const belowMin = options.minExclusive ? value <= 0 : value < 0;
  if (belowMin || value > 1) {
    const range = options.minExclusive ? '(0, 1]' : '[0, 1]';
    throw new Error(`Invalid oracle configuration for ${key}: expected a fraction in ${range}`);
  }
  return value;
}
