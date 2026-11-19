import { randomUUID } from 'node:crypto';
import { error } from '@sveltejs/kit';
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { env } from '$env/dynamic/private';
import { db } from './db';
import { buildRuns, projects, releases, type BuildRun, type Project } from './db/schema';
import { storeSubjects } from './attestations';
import { bareHash, bearer, tokenOk } from './build-result';
import { resolveCommit } from './forge';
import { refreshReleases } from './releases';
import { resultsToBatchFields } from '$lib/eas/schema';
import type {
	BuildResult,
	BuildRunKind,
	BuildRunStatus,
	BuildRunView,
	CiIdentity
} from '$lib/types';

// legit.build's own rebuild bot (.github/workflows/rebuild.yml). The workflow asks
// /api/builds/plan what to build, builds without secrets, then posts each result to
// /api/builds/report. CI attestations are labelled and never counted as independent.

export const TAG_RE = /^[A-Za-z0-9._+\-/]{1,100}$/;
const MAX_JOBS = 10;
const DEFAULT_SINCE_DAYS = 30;
// A queued job never reported (cancelled run, crashed runner) is planned again after this.
const STALE_QUEUED_MS = 12 * 3600 * 1000;
const WORKFLOW = '.github/workflows/rebuild.yml';

export function builderRepo(): string {
	return env.BUILDER_REPO || 'zemse/legit-build';
}

/** Gate for the bot endpoints: Bearer $BUILDER_TOKEN, 503 while it is unset. */
export function requireBuilder(request: Request): void {
	if (!env.BUILDER_TOKEN) throw error(503, 'builder not configured');
	if (!tokenOk(bearer(request), env.BUILDER_TOKEN)) throw error(401, 'bad builder token');
}

/** Wake the rebuild workflow (repository_dispatch). Never throws; returns what happened. */
export async function dispatchRebuild(): Promise<string> {
	if (!env.GITHUB_DISPATCH_TOKEN) return 'skipped';
	try {
		const res = await fetch(`https://api.github.com/repos/${builderRepo()}/dispatches`, {
			method: 'POST',
			headers: {
				Accept: 'application/vnd.github+json',
				Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
				'X-GitHub-Api-Version': '2022-11-28',
				'User-Agent': 'legit.build-cron',
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({ event_type: 'rebuild' }),
			signal: AbortSignal.timeout(10_000)
		});
		return res.ok ? 'ok' : `error: ${res.status}`;
	} catch (e) {
		return `error: ${e instanceof Error ? e.message : String(e)}`;
	}
}

export interface PlanInput {
	recipeRepoCommit: string;
	projects: { project: string; osArch: string[] }[];
	only?: { project: string; tag: string };
	canary?: boolean;
	sinceDays?: number;
}

export interface PlannedJob {
	id: string;
	kind: BuildRunKind;
	project: string;
	tag: string;
	osArch: string;
	commit: string | null;
	expectedHash: string | null;
}

/** Release commit, resolved from the forge and cached when the poller has not stored one. */
async function forgeCommit(p: Project, tag: string): Promise<string | null> {
	const [rel] = await db
		.select({ id: releases.id, commit: releases.commit })
		.from(releases)
		.where(and(eq(releases.projectId, p.id), eq(releases.tag, tag)))
		.limit(1);
	if (rel?.commit) return rel.commit;
	const commit = await resolveCommit({ forge: p.forge, owner: p.owner, repo: p.repo }, tag);
	if (commit && rel) await db.update(releases).set({ commit }).where(eq(releases.id, rel.id));
	return commit;
}

/** forgeCommit, or null on a forge error; the build resolves the tag itself anyway. */
function releaseCommit(p: Project, tag: string): Promise<string | null> {
	return forgeCommit(p, tag).catch(() => null);
}

/** Pick and claim (insert as queued) the jobs the workflow should run now. */
export async function planJobs(input: PlanInput): Promise<PlannedJob[]> {
	const archs = new Map(input.projects.map((p) => [p.project, p.osArch]));
	const known = await db
		.select()
		.from(projects)
		.where(inArray(projects.id, [...archs.keys()]));
	const byId = new Map(known.map((p) => [p.id, p]));

	if (input.canary) return planCanary(input, known);

	if (input.only) {
		const p = byId.get(input.only.project);
		if (!p) throw error(400, `unknown project ${input.only.project}`);
		return planOnly(input, p, input.only.tag, archs.get(p.id)!);
	}

	// A forge error only skips that project's refresh; already known releases still plan.
	await Promise.all(known.map((p) => refreshReleases(p).catch(() => 0)));

	const ids = known.map((p) => p.id);
	if (ids.length === 0) return [];
	await db
		.delete(buildRuns)
		.where(
			and(
				eq(buildRuns.kind, 'release'),
				eq(buildRuns.status, 'queued'),
				inArray(buildRuns.projectId, ids),
				lt(buildRuns.createdAt, new Date(Date.now() - STALE_QUEUED_MS))
			)
		);

	const since = new Date(Date.now() - (input.sinceDays ?? DEFAULT_SINCE_DAYS) * 86_400_000);
	const [rels, existing] = await Promise.all([
		db
			.select()
			.from(releases)
			.where(
				and(
					inArray(releases.projectId, ids),
					eq(releases.prerelease, false),
					gte(releases.publishedAt, since)
				)
			)
			.orderBy(desc(releases.publishedAt)),
		db
			.select({ projectId: buildRuns.projectId, tag: buildRuns.tag, osArch: buildRuns.osArch })
			.from(buildRuns)
			.where(and(eq(buildRuns.kind, 'release'), inArray(buildRuns.projectId, ids)))
	]);
	const done = new Set(existing.map((r) => `${r.projectId}@${r.tag}|${r.osArch}`));

	const picked: { project: Project; tag: string; osArch: string }[] = [];
	for (const r of rels) {
		if (!TAG_RE.test(r.tag)) continue;
		for (const osArch of archs.get(r.projectId) ?? []) {
			if (picked.length >= MAX_JOBS) break;
			if (done.has(`${r.projectId}@${r.tag}|${osArch}`)) continue;
			picked.push({ project: byId.get(r.projectId)!, tag: r.tag, osArch });
		}
	}
	if (picked.length === 0) return [];

	// Resolve before claiming, so nothing after the insert can fail and strand queued rows.
	const commits = new Map<string, Promise<string | null>>();
	for (const j of picked) {
		const k = `${j.project.id}@${j.tag}`;
		if (!commits.has(k)) commits.set(k, releaseCommit(j.project, j.tag));
	}
	const commitOf = new Map(
		await Promise.all([...commits].map(async ([k, c]) => [k, await c] as const))
	);

	const rows = picked.map((j) => ({
		id: randomUUID(),
		kind: 'release' as const,
		projectId: j.project.id,
		tag: j.tag,
		osArch: j.osArch,
		recipeRepoCommit: input.recipeRepoCommit
	}));
	// A concurrent plan may have claimed some already; only what we inserted is ours.
	const claimed = new Set(
		(
			await db.insert(buildRuns).values(rows).onConflictDoNothing().returning({ id: buildRuns.id })
		).map((r) => r.id)
	);

	return rows
		.filter((r) => claimed.has(r.id))
		.map((r) => ({
			id: r.id,
			kind: 'release' as const,
			project: r.projectId,
			tag: r.tag,
			osArch: r.osArch,
			commit: commitOf.get(`${r.projectId}@${r.tag}`) ?? null,
			expectedHash: null
		}));
}

/** Manual dispatch: (re)build one tag on every listed target, replacing any finished run. */
async function planOnly(
	input: PlanInput,
	p: Project,
	tag: string,
	osArchs: string[]
): Promise<PlannedJob[]> {
	if (!TAG_RE.test(tag)) throw error(400, 'invalid tag');
	await refreshReleases(p).catch(() => 0);
	const commit = await releaseCommit(p, tag);
	const jobs: PlannedJob[] = [];
	for (const osArch of osArchs) {
		const id = randomUUID();
		const claimed = await db
			.insert(buildRuns)
			.values({
				id,
				kind: 'release',
				projectId: p.id,
				tag,
				osArch,
				recipeRepoCommit: input.recipeRepoCommit
			})
			.onConflictDoUpdate({
				target: [buildRuns.projectId, buildRuns.tag, buildRuns.osArch],
				targetWhere: sql`kind = 'release'`,
				set: {
					id,
					recipeRepoCommit: input.recipeRepoCommit,
					status: 'queued',
					artifactHash: null,
					officialHash: null,
					expectedHash: null,
					runUrl: null,
					logUrl: null,
					error: null,
					createdAt: new Date(),
					finishedAt: null
				},
				// A run still in flight keeps its id, unless it is stale.
				setWhere: sql`${buildRuns.status} not in ('queued', 'running') or ${buildRuns.createdAt} < ${new Date(Date.now() - STALE_QUEUED_MS).toISOString()}::timestamptz`
			})
			.returning({ id: buildRuns.id });
		if (claimed.length === 0) continue;
		jobs.push({ id, kind: 'release', project: p.id, tag, osArch, commit, expectedHash: null });
	}
	if (jobs.length === 0) throw error(409, `${p.id} ${tag} is already queued or running`);
	return jobs;
}

/** Weekly drift check: rebuild each project's latest good release build and expect the same hash. */
// "Good" is match (equals the official binary) or built (no official target to compare against).
async function planCanary(input: PlanInput, known: Project[]): Promise<PlannedJob[]> {
	const jobs: PlannedJob[] = [];
	for (const p of known) {
		if (jobs.length >= MAX_JOBS) break;
		const [last] = await db
			.select()
			.from(buildRuns)
			.where(
				and(
					eq(buildRuns.kind, 'release'),
					eq(buildRuns.projectId, p.id),
					inArray(buildRuns.status, ['match', 'built'])
				)
			)
			.orderBy(desc(buildRuns.createdAt))
			.limit(1);
		if (!last?.artifactHash) continue;
		const commit = await releaseCommit(p, last.tag);
		const id = randomUUID();
		await db.insert(buildRuns).values({
			id,
			kind: 'canary',
			projectId: p.id,
			tag: last.tag,
			osArch: last.osArch,
			recipeRepoCommit: input.recipeRepoCommit,
			expectedHash: last.artifactHash
		});
		jobs.push({
			id,
			kind: 'canary',
			project: p.id,
			tag: last.tag,
			osArch: last.osArch,
			commit,
			expectedHash: last.artifactHash
		});
	}
	return jobs;
}

export interface ReportInput {
	id: string;
	status: 'built' | 'failed';
	result: BuildResult | null;
	officialHash: string | null;
	runUrl: string;
	logUrl: string | null;
	error: string | null;
}

function finalStatus(run: BuildRun, input: ReportInput): BuildRunStatus {
	if (input.status === 'failed') return 'failed';
	const built = bareHash(input.result!.artifactHash);
	if (run.kind === 'canary') return built === bareHash(run.expectedHash ?? '') ? 'match' : 'drift';
	if (input.officialHash) return built === bareHash(input.officialHash) ? 'match' : 'mismatch';
	return 'built';
}

/** Finish a claimed job and, for a successful release build, attest it as legit.build CI. */
export async function reportJob(input: ReportInput): Promise<BuildRunStatus> {
	const [run] = await db.select().from(buildRuns).where(eq(buildRuns.id, input.id)).limit(1);
	if (!run) throw error(404, 'unknown job');
	if (run.status !== 'queued' && run.status !== 'running') throw error(409, 'job already reported');

	const result = input.result;
	if (input.status === 'built') {
		if (!result) throw error(400, 'result required when status is built');
		if (
			result.project !== run.projectId ||
			result.tag !== run.tag ||
			result.version !== run.tag ||
			result.osArch !== run.osArch
		)
			throw error(400, 'result does not match the job');
		if (bareHash(result.recipeRepoCommit) !== bareHash(run.recipeRepoCommit))
			throw error(400, 'recipeRepoCommit does not match the job');
	}
	const status = finalStatus(run, input);

	// Claim the row before attesting, so a duplicate or superseded report never attests.
	const updated = await db
		.update(buildRuns)
		.set({
			status,
			artifactHash: input.status === 'built' ? result!.artifactHash : null,
			officialHash: input.officialHash,
			runUrl: input.runUrl,
			logUrl: input.logUrl,
			error: input.error,
			finishedAt: new Date()
		})
		.where(and(eq(buildRuns.id, run.id), inArray(buildRuns.status, ['queued', 'running'])))
		.returning({ id: buildRuns.id });
	if (updated.length === 0) throw error(409, 'job already reported');

	if (run.kind === 'release' && input.status === 'built' && result) {
		const identity: CiIdentity = {
			kind: 'ci',
			name: 'legit.build CI',
			repo: `github.com/${builderRepo()}`,
			workflow: WORKFLOW,
			runUrl: input.runUrl,
			commit: run.recipeRepoCommit
		};
		const f = resultsToBatchFields([result]);
		const runId = input.runUrl.match(/\/actions\/runs\/(\d+)/)?.[1] ?? 'run';
		try {
			await storeSubjects({
				subjects: [
					{
						project: f.project[0],
						version: f.version[0],
						osArch: f.osArch[0],
						artifactHash: f.artifactHash[0],
						sourceCommit: f.sourceCommit[0],
						recipeHash: f.recipeHash[0],
						toolchainHash: f.toolchainHash[0]
					}
				],
				identity,
				attester: `ci:github.com/${builderRepo()}`,
				source: 'ci',
				// Matrix jobs share a run id, so the job id keeps each row's key distinct.
				uidPrefix: `ci:${runId}:${run.id}`,
				raw: { result, officialHash: input.officialHash, status, buildRun: run.id }
			});
		} catch (e) {
			// Hand the job back so the workflow's retry can report it again.
			await db
				.update(buildRuns)
				.set({ status: 'queued', artifactHash: null, officialHash: null, finishedAt: null })
				.where(eq(buildRuns.id, run.id));
			throw e;
		}
	}
	return status;
}

function toRunView(r: BuildRun): BuildRunView {
	return {
		id: r.id,
		kind: r.kind,
		project: r.projectId,
		tag: r.tag,
		osArch: r.osArch,
		recipeRepoCommit: r.recipeRepoCommit,
		status: r.status,
		artifactHash: r.artifactHash,
		officialHash: r.officialHash,
		runUrl: r.runUrl,
		logUrl: r.logUrl,
		error: r.error,
		createdAt: r.createdAt.toISOString(),
		finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null
	};
}

/** Release-kind CI runs for a project, optionally one tag, newest first. */
export async function getReleaseRuns(projectId: string, tag?: string): Promise<BuildRunView[]> {
	const scope = [eq(buildRuns.kind, 'release'), eq(buildRuns.projectId, projectId)];
	if (tag !== undefined) scope.push(eq(buildRuns.tag, tag));
	const rows = await db
		.select()
		.from(buildRuns)
		.where(and(...scope))
		.orderBy(desc(buildRuns.createdAt), buildRuns.osArch)
		.limit(200);
	return rows.map(toRunView);
}
