import { sql } from 'drizzle-orm';
import { db } from './db';
import { releases, type Project } from './db/schema';
import { pollReleases } from './forge';

/** Poll a project's forge and upsert its releases. Returns how many were polled. */
export async function refreshReleases(p: Project): Promise<number> {
	const polled = await pollReleases({ forge: p.forge, owner: p.owner, repo: p.repo });
	if (polled.length === 0) return 0;
	const rows = polled.map((r) => ({
		id: `${p.id}@${r.tag}`,
		projectId: p.id,
		tag: r.tag,
		commit: r.commit,
		name: r.name,
		url: r.url,
		prerelease: r.prerelease,
		platforms: r.platforms,
		publishedAt: r.publishedAt ? new Date(r.publishedAt) : null
	}));
	await db
		.insert(releases)
		.values(rows)
		.onConflictDoUpdate({
			target: releases.id,
			set: {
				// GitHub polls carry no commit; keep the one resolved lazily on first view.
				commit: sql`coalesce(excluded.commit, ${releases.commit})`,
				platforms: sql`excluded.platforms`,
				name: sql`excluded.name`,
				url: sql`excluded.url`
			}
		});
	return rows.length;
}
