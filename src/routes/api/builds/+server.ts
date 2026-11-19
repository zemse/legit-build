import { error, json } from '@sveltejs/kit';
import { getReleaseRuns } from '$lib/server/builds';
import type { RequestHandler } from './$types';

// GET /api/builds?project=<id>[&tag=<tag>]
// Public: legit.build CI rebuilds of a project's releases, newest first.
export const GET: RequestHandler = async ({ url, setHeaders }) => {
	const project = url.searchParams.get('project');
	if (!project) throw error(400, 'project required');
	const tag = url.searchParams.get('tag') ?? undefined;
	setHeaders({ 'cache-control': 'public, max-age=0, s-maxage=30' });
	return json({ runs: await getReleaseRuns(project, tag) });
};
