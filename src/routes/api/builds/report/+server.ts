import { error, json } from '@sveltejs/kit';
import { builderRepo, reportJob, requireBuilder } from '$lib/server/builds';
import { pickResult, resultProblem } from '$lib/server/build-result';
import type { RequestHandler } from './$types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_RE = /^sha256:[0-9a-f]{64}$/i;
const MAX_BODY = 16 * 1024;

// POST /api/builds/report  (auth: Bearer $BUILDER_TOKEN, called by the rebuild workflow)
// Body: { id, status: built|failed, result?, officialHash?, runUrl, logUrl?, error? }
// Finishes a planned job; a built release job is attested as "legit.build CI".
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

	const id = String(body.id ?? '');
	if (!UUID_RE.test(id)) throw error(400, 'id must be a job uuid');
	const status = body.status;
	if (status !== 'built' && status !== 'failed') throw error(400, 'status must be built or failed');

	const runUrl = String(body.runUrl ?? '');
	if (
		!runUrl.startsWith(`https://github.com/${builderRepo()}/actions/runs/`) ||
		runUrl.length > 300
	)
		throw error(400, 'runUrl must be a run of the builder repo');
	const logUrl = body.logUrl == null ? null : String(body.logUrl);
	if (logUrl !== null && (!logUrl.startsWith('https://') || logUrl.length > 500))
		throw error(400, 'logUrl must be an https url');
	const officialHash = body.officialHash == null ? null : String(body.officialHash);
	if (officialHash !== null && !SHA256_RE.test(officialHash))
		throw error(400, 'officialHash must be sha256:<64 hex>');
	const message = body.error == null ? null : String(body.error).slice(0, 2000);

	let result = null;
	if (body.result != null) {
		if (typeof body.result !== 'object') throw error(400, 'invalid result shape');
		const input = body.result as Record<string, unknown>;
		const problem = resultProblem(input);
		if (problem) throw error(400, problem);
		result = pickResult(input);
	}

	const final = await reportJob({
		id,
		status,
		result,
		officialHash,
		runUrl,
		logUrl,
		error: message
	});
	return json({ ok: true, status: final });
};
