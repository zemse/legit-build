import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { db } from '$lib/server/db';
import { projects } from '$lib/server/db/schema';
import { dispatchRebuild } from '$lib/server/builds';
import { refreshReleases } from '$lib/server/releases';
import { expireStale } from '$lib/server/sessions';
import type { RequestHandler } from './$types';

// GET /api/cron/poll-releases  (Vercel Cron sends Authorization: Bearer $CRON_SECRET)
export const GET: RequestHandler = async ({ request }) => {
	if (env.CRON_SECRET) {
		const auth = request.headers.get('authorization');
		if (auth !== `Bearer ${env.CRON_SECRET}`) {
			return new Response('unauthorized', { status: 401 });
		}
	}

	const all = await db.select().from(projects);
	const summary: Record<string, number> = {};
	const errors: Record<string, string> = {};

	for (const p of all) {
		try {
			const n = await refreshReleases(p);
			if (n > 0) summary[p.id] = n;
		} catch (e) {
			errors[p.id] = e instanceof Error ? e.message : String(e);
		}
	}

	const expired = await expireStale();
	// Heartbeat for the rebuild workflow, whose schedule GitHub pauses after 60 idle days.
	const dispatch = await dispatchRebuild();
	return json({ ok: true, polled: summary, expiredSessions: expired, dispatch, errors });
};
