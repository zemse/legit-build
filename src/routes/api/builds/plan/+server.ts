import { error, json } from '@sveltejs/kit';
import { planJobs, requireBuilder, TAG_RE } from '$lib/server/builds';
import type { RequestHandler } from './$types';

const SHA_RE = /^[0-9a-f]{40}$/i;
const OS_ARCH_RE = /^[a-z0-9]+\/[a-z0-9_]+$/;
const MAX_BODY = 16 * 1024;

// POST /api/builds/plan  (auth: Bearer $BUILDER_TOKEN, called by the rebuild workflow)
// Body: { recipeRepoCommit, projects: [{ project, osArch[] }], only?: { project, tag }, canary?, sinceDays? }
// Refreshes releases, claims up to 10 unbuilt (project, tag, osArch) jobs and returns them.
export const POST: RequestHandler = async ({ request }) => {
	requireBuilder(request);
	const raw = await request.text();
	if (raw.length > MAX_BODY) throw error(413, 'body too large');
	let body: Record<string, unknown>;
	try {
		body = JSON.parse(raw);
	} catch {
		throw error(400, 'invalid json');
	}
	if (!body || typeof body !== 'object') throw error(400, 'invalid body');

	const recipeRepoCommit = String(body.recipeRepoCommit ?? '');
	if (!SHA_RE.test(recipeRepoCommit)) throw error(400, 'recipeRepoCommit must be 40 hex');

	if (!Array.isArray(body.projects) || body.projects.length === 0 || body.projects.length > 50)
		throw error(400, 'projects must be a non-empty array');
	const projects = body.projects.map((p: { project?: unknown; osArch?: unknown }) => {
		const osArch = Array.isArray(p?.osArch) ? p.osArch.map(String) : [];
		if (typeof p?.project !== 'string' || osArch.length === 0 || osArch.length > 8)
			throw error(400, 'each project needs a project id and osArch[]');
		if (!osArch.every((a) => OS_ARCH_RE.test(a))) throw error(400, 'invalid osArch');
		return { project: p.project, osArch: [...new Set(osArch)] };
	});

	let only: { project: string; tag: string } | undefined;
	if (body.only != null) {
		const o = body.only as { project?: unknown; tag?: unknown };
		if (typeof o.project !== 'string' || typeof o.tag !== 'string' || !TAG_RE.test(o.tag))
			throw error(400, 'only needs a project and a valid tag');
		if (!projects.some((p) => p.project === o.project))
			throw error(400, 'only.project must be in projects');
		only = { project: o.project, tag: o.tag };
	}

	let sinceDays: number | undefined;
	if (body.sinceDays != null) {
		sinceDays = Number(body.sinceDays);
		if (!Number.isFinite(sinceDays) || sinceDays <= 0 || sinceDays > 3650)
			throw error(400, 'sinceDays must be a positive number of days');
	}

	const jobs = await planJobs({
		recipeRepoCommit: recipeRepoCommit.toLowerCase(),
		projects,
		only,
		canary: body.canary === true,
		sinceDays
	});
	return json({ jobs });
};
