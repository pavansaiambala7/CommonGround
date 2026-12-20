import { createHash, randomBytes } from 'node:crypto';

/** 256 random bits: an incident link cannot be guessed (§8.4). */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Only hashes are kept on disk, so reading the data folder does not hand out access. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
