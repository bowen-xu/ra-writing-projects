/** Original source-relative path contract from SDK 864a8e5 resource_path.rs. */
import {isRecoveryFileName} from '@research-assistant/agent-api/workspace';

export {isRecoveryFileName};

export class InvalidRelativePath extends Error {
  readonly code = 'InvalidRelativePath';

  constructor() {
    super('invalid source-relative path');
    this.name = 'InvalidRelativePath';
  }
}

/** Preserve the UUID spelling stored in existing manuscript attachments. */
export function writingNoteAssetPath(assetId: string): string {
  const hex = '[0-9a-fA-F]';
  const simple = new RegExp(`^${hex}{32}(?![\\s\\S])`, 'u');
  const hyphenated = new RegExp(`^${hex}{8}-${hex}{4}-${hex}{4}-${hex}{4}-${hex}{12}(?![\\s\\S])`, 'u');
  if (!simple.test(assetId) && !hyphenated.test(assetId)
    && !(/^urn:uuid:/iu.test(assetId) && hyphenated.test(assetId.slice(9)))
    && !(assetId.startsWith('{') && assetId.endsWith('}') && hyphenated.test(assetId.slice(1, -1)))) {
    throw new InvalidRelativePath();
  }
  return `.ranote-assets/${assetId}`;
}

/**
 * Validate the original Unix Path::components grammar and return the original
 * spelling. Repeated separators and interior `.` are accepted, as on the
 * archived macOS/Linux hosts. Platform I/O remains an adapter responsibility.
 */
export function validateRelativePath(value: string): string {
  if (value === '' || /[\ud800-\udfff]/u.test(value) || new TextEncoder().encode(value).length > 1024
    || value.includes('\0') || value.includes('\\') || value.startsWith('/')
    || value.endsWith('/') || value === '.' || value.startsWith('./')) {
    throw new InvalidRelativePath();
  }
  for (const segment of value.split('/')) {
    if (segment === '' || segment === '.') continue;
    const stem = (segment.split('.')[0] ?? segment).replace(/[A-Z]/gu, (ch) => ch.toLowerCase());
    if (segment === '..' || segment.endsWith(' ') || segment.endsWith('.') || isRecoveryFileName(segment)
      || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?![\s\S])/u.test(stem)) {
      throw new InvalidRelativePath();
    }
  }
  return value;
}

/** Original writing-snapshot exclusion; accepts paths, without validating them. */
export function isNoteInput(path: string): boolean {
  const parts = path.split('/').filter((part) => part !== '' && part !== '.');
  const first = path.startsWith('./') ? '.' : parts[0];
  const name = parts.at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  return (!path.startsWith('/') && first === '.ranote-assets')
    || (name !== '.' && name !== '..' && dot > 0 && name.slice(dot + 1).toLowerCase() === 'ranote');
}
