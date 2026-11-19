import { createHash } from 'node:crypto';
import { error, json } from '@sveltejs/kit';
import { storeSubjects } from '$lib/server/attestations';
import { bearer, pickResult, resultProblem, tokenOk } from '$lib/server/build-result';
import { canonicalResultPayload, verifyGpgSignature } from '$lib/server/github-verify';
import { appendResult, getSession, MAX_RESULT_BYTES } from '$lib/server/sessions';
import { resultsToBatchFields } from '$lib/eas/schema';
import type { GitHubIdentity } from '$lib/types';
import type { RequestHandler } from './$types';

// POST /api/sessions/:uuid/results  (auth: Bearer uploadToken)
// Body: { result: { ...10 fields, githubUsername?, gpgSignature? } }
// A valid GPG signature is self-authorizing: we write a source:"github"
// attestation immediately (no browser step). Invalid signatures are stored
// unsigned and flagged; the user falls back to wallet, X or GitHub account in the browser.
export const POST: RequestHandler = async ({ params, request }) => {
	const raw = await request.text();
	if (raw.length > MAX_RESULT_BYTES) throw error(413, 'result too large');

	const row = await getSession(params.uuid);
	if (!row) throw error(404, 'Unknown session');
	if (!tokenOk(bearer(request), row.uploadToken)) throw error(401, 'bad upload token');

	const parsed = JSON.parse(raw) as { result?: unknown };
	if (!parsed.result || typeof parsed.result !== 'object') throw error(400, 'invalid result shape');
	const input = parsed.result as Record<string, unknown>;
	const problem = resultProblem(input);
	if (problem) throw error(400, problem);
	const result = pickResult(input)!;
	if (!row.projects.includes(result.project))
		throw error(400, `project ${result.project} not in session`);

	// Optional GitHub signing. SSH is accepted in the shape but not yet verified.
	const githubUsername = typeof input.githubUsername === 'string' ? input.githubUsername : null;
	const gpgSignature = typeof input.gpgSignature === 'string' ? input.gpgSignature : null;
	let githubIdentity: GitHubIdentity | null = null;
	if (githubUsername && gpgSignature) {
		const v = await verifyGpgSignature(githubUsername, result, gpgSignature);
		result.githubSig = {
			status: v.ok ? 'valid' : 'invalid',
			login: v.login,
			userId: v.userId,
			keyType: 'gpg'
		};
		if (v.ok) {
			githubIdentity = {
				kind: 'github',
				login: v.login,
				userId: v.userId,
				keyFingerprint: v.keyFingerprint,
				keyType: 'gpg'
			};
		}
	}

	const seq = await appendResult(params.uuid, result);
	if (seq === null) throw error(409, 'session not accepting results (expired?)');

	// A verified GitHub signature is a complete attestation on its own.
	if (githubIdentity) {
		const f = resultsToBatchFields([result]);
		const subject = {
			project: f.project[0],
			version: f.version[0],
			osArch: f.osArch[0],
			artifactHash: f.artifactHash[0],
			sourceCommit: f.sourceCommit[0],
			recipeHash: f.recipeHash[0],
			toolchainHash: f.toolchainHash[0]
		};
		const who =
			githubIdentity.userId != null ? String(githubIdentity.userId) : githubIdentity.login;
		const digest = createHash('sha256').update(canonicalResultPayload(result)).digest('hex');
		await storeSubjects({
			subjects: [subject],
			identity: githubIdentity,
			attester: `github:${who}`,
			source: 'github',
			uidPrefix: `github:${who}:${digest}`,
			sessionUuid: params.uuid,
			raw: { githubUsername, gpgSignature }
		});
	}

	return json({ ok: true, seq, github: result.githubSig?.status ?? null });
};
