import { readFileSync } from 'node:fs';

const LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

/**
 * Parse dotenv text with the same rules as scripts/lib/common.sh and
 * terraform/config.tf: optional `export`, surrounding quotes, CRLF line
 * endings, `# comment` lines and ` # comment` after unquoted values.
 * The last occurrence of a key wins. Empty values are left out (unset).
 */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '').trim();
    if (line === '' || line.startsWith('#')) continue;
    const match = LINE.exec(line);
    if (!match) continue;
    const key = match[1] ?? '';
    const value = unquote((match[2] ?? '').trim());
    if (value === '') {
      // An empty value later in the file still unsets an earlier one.
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete out[key];
    } else {
      out[key] = value;
    }
  }
  return out;
}

function unquote(value: string): string {
  const quote = value[0];
  if (quote === '"' || quote === "'") {
    const end = value.indexOf(quote, 1);
    return end === -1 ? value.slice(1) : value.slice(1, end);
  }
  if (value.startsWith('#')) return '';
  return value.replace(/\s+#.*$/, '').trim();
}

/**
 * Read only the keys a process needs from a .env file, so unrelated secrets
 * (for example AWS keys) never reach it. A missing file yields {}.
 *
 * @example readEnvFile('.env', isDatabaseKey)
 */
export function readEnvFile(
  path: string | URL,
  include: (key: string) => boolean = () => true,
): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {};
    throw error;
  }
  return Object.fromEntries(Object.entries(parseEnv(text)).filter(([key]) => include(key)));
}
