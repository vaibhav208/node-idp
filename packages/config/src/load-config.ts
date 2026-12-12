import type { z } from 'zod';

export type ConfigSections = Readonly<Record<string, z.ZodType>>;
export type Config<S extends ConfigSections> = { readonly [K in keyof S]: z.output<S[K]> };
export type EnvSource = Readonly<Record<string, string | undefined>>;

/** Thrown when configuration is invalid. Lists every problem; never contains values. */
export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/**
 * Validate configuration sections against an environment source.
 * Empty and whitespace-only values count as unset.
 *
 * @example
 *   const config = loadConfig({ app: appEnv, db: databaseEnv });
 *   config.db.POSTGRES_PORT // number
 */
export function loadConfig<S extends ConfigSections>(
  sections: S,
  source: EnvSource = process.env,
): Config<S> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && value.trim() !== '') env[key] = value;
  }

  const problems: string[] = [];
  const result: Record<string, unknown> = {};
  for (const [name, schema] of Object.entries(sections)) {
    const parsed = schema.safeParse(env);
    if (parsed.success) {
      result[name] = parsed.data;
      continue;
    }
    for (const issue of parsed.error.issues) {
      const key = issue.path.map(String).join('.') || name;
      problems.push(`${key}: ${describe(issue, env[key] === undefined)}`);
    }
  }

  if (problems.length > 0) throw new ConfigError(problems);
  return result as Config<S>;
}

// Build messages from the issue kind only, so a value can never leak into logs.
function describe(issue: z.core.$ZodIssue, missing: boolean): string {
  if (missing) return 'is required';
  switch (issue.code) {
    case 'invalid_type':
      return `must be a ${issue.expected}`;
    case 'invalid_value':
      return `must be one of ${issue.values.map(String).join(', ')}`;
    case 'invalid_format':
      return `has an invalid format${issue.format === 'regex' ? '' : ` (expected ${issue.format})`}`;
    case 'too_small':
      return `is too small (minimum ${String(issue.minimum)})`;
    case 'too_big':
      return `is too big (maximum ${String(issue.maximum)})`;
    case 'custom':
      return issue.message;
    default:
      return 'is invalid';
  }
}
