import type { BuildRunStatus, Identity } from './types';

/** legit.build CI verdict wording and colour for a build run status. */
export function ciStatus(status: BuildRunStatus): { label: string; cls: string } {
	switch (status) {
		case 'match':
			return { label: 'matches official', cls: 'bg-emerald-950/50 text-emerald-300' };
		case 'mismatch':
			return { label: 'mismatch', cls: 'bg-red-950/60 text-red-300' };
		case 'drift':
			return { label: 'drift', cls: 'bg-red-950/60 text-red-300' };
		case 'built':
			return { label: 'built', cls: 'bg-zinc-800 text-zinc-300' };
		case 'failed':
			return { label: 'failed', cls: 'bg-amber-950/60 text-amber-300' };
		default:
			return { label: 'building', cls: 'bg-zinc-800 text-zinc-400' };
	}
}

export function shortHash(h: string, head = 8, tail = 6): string {
	const clean = h.replace(/^0x/, '').replace(/^sha256:/, '');
	if (clean.length <= head + tail) return clean;
	return `${clean.slice(0, head)}…${clean.slice(-tail)}`;
}

export function shortAddr(a: string): string {
	return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

export function identityLabel(id: Identity): string {
	if (id.kind === 'twitter') return `@${id.handle}`;
	if (id.kind === 'github') return id.login;
	if (id.kind === 'ci') return id.name;
	return id.ens || shortAddr(id.address);
}

/** Public profile page for an account identity (the run for CI); wallets have none. */
export function profileHref(id: Identity): string | null {
	if (id.kind === 'twitter') return `/x/${id.handle}`;
	if (id.kind === 'github') return `/gh/${id.login}`;
	if (id.kind === 'ci') return id.runUrl;
	return null;
}

/** One key per person, for counting distinct independent identities. */
export function identityKey(id: Identity): string {
	if (id.kind === 'wallet') return id.address;
	if (id.kind === 'github') return `github:${id.userId ?? id.login}`;
	if (id.kind === 'ci') return `ci:${id.repo}`;
	return id.handle;
}

// Project ids contain slashes (`github/owner/repo`) and are served at the root as a
// rest path (`/github/owner/repo`). Tags are appended after a literal `releases` segment so the single rest
// route can split project id from version without encoding slashes.
export function projectHref(id: string): string {
	return `/${id}`;
}

export function releaseHref(id: string, tag: string): string {
	return `/${id}/releases/${tag}`;
}

export function timeAgo(iso: string | Date): string {
	const d = Date.now() - new Date(iso).getTime();
	const s = Math.floor(d / 1000);
	if (s < 60) return `${s}s ago`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m ago`;
	const h = Math.floor(m / 60);
	if (h < 24) return `${h}h ago`;
	return `${Math.floor(h / 24)}d ago`;
}
