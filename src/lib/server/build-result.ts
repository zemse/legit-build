import { createHash, timingSafeEqual } from 'node:crypto';
import type { BuildResult } from '$lib/types';

export function bearer(request: Request): string | null {
	const h = request.headers.get('authorization') ?? '';
	const m = h.match(/^Bearer\s+(.+)$/i);
	return m ? m[1] : null;
}

export function tokenOk(provided: string | null, expected: string): boolean {
	if (!provided) return false;
	// Equal-length digests, so the compare leaks nothing about the token's length.
	const digest = (s: string) => createHash('sha256').update(s).digest();
	return timingSafeEqual(digest(provided), digest(expected));
}

const REQUIRED: (keyof BuildResult)[] = [
	'project',
	'version',
	'tag',
	'sourceCommit',
	'recipeRepoCommit',
	'osArch',
	'artifactHash',
	'toolchainHash',
	'buildLogSha256',
	'environment'
];

// Fields stored as bytes32: a git sha1/sha256 or a sha256 digest, optionally prefixed.
const HASH_FIELDS: (keyof BuildResult)[] = [
	'sourceCommit',
	'recipeRepoCommit',
	'artifactHash',
	'toolchainHash'
];
export const HASH_RE = /^(?:sha256:|0x)?[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

/** First hash field that isn't a hex digest, e.g. a placeholder like "pending". */
export function badHashField(o: Record<string, unknown>): string | null {
	for (const k of HASH_FIELDS) if (!HASH_RE.test(String(o[k]).trim())) return k;
	return null;
}

/** Keep only the 10 trusted fields; strips any agent-supplied githubSig/signature spoof. */
export function pickResult(o: Record<string, unknown>): BuildResult | null {
	for (const k of REQUIRED) if (typeof o[k] !== 'string') return null;
	const r = {} as Record<string, string>;
	for (const k of REQUIRED) r[k] = o[k] as string;
	return r as unknown as BuildResult;
}

/** Why a result fails the shape or hash rules (a 400 message), or null when it is valid. */
export function resultProblem(o: Record<string, unknown>): string | null {
	if (!pickResult(o)) return 'invalid result shape';
	const bad = badHashField(o);
	if (bad)
		return `${bad} must be a 40 or 64 hex digit hash, got ${JSON.stringify(String(o[bad]).slice(0, 80))}`;
	return null;
}

/** Lowercase hex digest without a sha256: or 0x prefix, for comparing hashes. */
export function bareHash(h: string): string {
	return h
		.trim()
		.toLowerCase()
		.replace(/^sha256:/, '')
		.replace(/^0x/, '');
}
