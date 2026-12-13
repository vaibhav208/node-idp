import { unzipSync } from 'fflate';

export interface ZipLimits {
  readonly maxFiles: number;
  /** Largest single file after decompression. */
  readonly maxFileBytes: number;
  /** All files together after decompression (zip-bomb guard). */
  readonly maxTotalBytes: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxFiles: 5000,
  maxFileBytes: 50 * 1024 * 1024,
  maxTotalBytes: 200 * 1024 * 1024,
};

export type UploadErrorCode =
  | 'not_a_zip'
  | 'too_many_files'
  | 'file_too_large'
  | 'archive_too_large'
  | 'unsafe_path'
  | 'duplicate_path'
  | 'no_package_json'
  | 'bad_package_json';

/** A problem with the uploaded archive. The message is safe to show to the user. */
export class UploadError extends Error {
  readonly code: UploadErrorCode;
  constructor(code: UploadErrorCode, message: string) {
    super(message);
    this.name = 'UploadError';
    this.code = code;
  }
}

export interface ExtractedApp {
  /** Repo-relative paths (forward slashes) to file contents. */
  readonly files: ReadonlyMap<string, Uint8Array>;
  /** Entries left out on purpose (OS junk, `.git`, workflows). */
  readonly skipped: readonly string[];
}

/** Folders and files that never belong in the new repo. The platform writes the workflow itself. */
const SKIP = [/^__MACOSX\//, /(^|\/)\.DS_Store$/, /^\.git\//, /^\.github\/workflows\//];

/** A safe relative path, or undefined: no absolute paths, drive letters, `..`, backslashes or control characters. */
function cleanPath(raw: string): string | undefined {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\\]/.test(raw) || raw.startsWith('/') || /^[A-Za-z]:/.test(raw))
    return undefined;
  const parts = raw.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.length === 0 || parts.includes('..')) return undefined;
  return parts.join('/');
}

/**
 * Unpack an uploaded app ZIP in memory, safely. Sizes are checked before any
 * file is decompressed (fflate's filter sees the declared size; a lying
 * header is caught afterwards), paths are validated, a single wrapping
 * folder is removed, and a root `package.json` is required.
 */
export function extractApp(
  bytes: Uint8Array,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): ExtractedApp {
  let declaredTotal = 0;
  let count = 0;
  let raw: Record<string, Uint8Array>;
  try {
    raw = unzipSync(bytes, {
      filter(file) {
        if (file.name.endsWith('/')) return false; // directories carry no data
        count += 1;
        if (count > limits.maxFiles)
          throw new UploadError('too_many_files', 'The ZIP has too many files.');
        if (file.originalSize > limits.maxFileBytes) {
          throw new UploadError('file_too_large', 'A file in the ZIP is too large.');
        }
        declaredTotal += file.originalSize;
        if (declaredTotal > limits.maxTotalBytes) {
          throw new UploadError('archive_too_large', 'The ZIP is too large once unpacked.');
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof UploadError) throw error;
    throw new UploadError('not_a_zip', 'The file is not a valid ZIP archive.');
  }

  const entries: [string, Uint8Array][] = [];
  const skipped: string[] = [];
  let actualTotal = 0;
  for (const [name, data] of Object.entries(raw)) {
    const path = cleanPath(name);
    if (path === undefined)
      throw new UploadError('unsafe_path', 'The ZIP contains an unsafe file path.');
    if (SKIP.some((pattern) => pattern.test(path))) {
      skipped.push(path);
      continue;
    }
    actualTotal += data.byteLength;
    if (data.byteLength > limits.maxFileBytes || actualTotal > limits.maxTotalBytes) {
      throw new UploadError('archive_too_large', 'The ZIP is too large once unpacked.');
    }
    entries.push([path, data]);
  }

  // Zips made by "Compress folder" wrap everything in one folder: remove it.
  const tops = new Set(entries.map(([path]) => path.split('/')[0]));
  const wrapped = tops.size === 1 && entries.every(([path]) => path.includes('/'));
  const files = new Map<string, Uint8Array>();
  const lower = new Set<string>();
  for (const [path, data] of entries) {
    const final = wrapped ? path.slice(path.indexOf('/') + 1) : path;
    if (lower.has(final.toLowerCase())) {
      throw new UploadError('duplicate_path', 'The ZIP has two files with the same name.');
    }
    lower.add(final.toLowerCase());
    files.set(final, data);
  }

  const manifest = files.get('package.json');
  if (!manifest)
    throw new UploadError('no_package_json', 'There is no package.json at the top of the ZIP.');
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifest));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      throw new Error('shape');
  } catch {
    throw new UploadError('bad_package_json', 'package.json is not valid JSON.');
  }
  return { files, skipped };
}
