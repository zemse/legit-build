// Lint recipes/<forge>/<owner>/<repo>/{recipe.sh,meta.json} for pins that let a rebuild drift.
// Run: `node scripts/lint-recipes.mjs`. Prints one line per problem and exits 1 if any.
// Opt out of a recipe.sh rule on one line with `# lint-allow: <rule> <reason>`.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RECIPES = join(ROOT, 'recipes');
const RULES = ['image-digest', 'floating-tag', 'apt-snapshot'];
const TARGETS = ['official', 'rebuilders', 'none'];
const TEMPLATE_VARS = ['tag', 'version', 'commit', 'commit8'];
const DIGEST = /@sha256:[0-9a-f]{64}$/;
// name[:tag][@digest], with an optional registry host; needs a tag or digest to count as an image.
const IMAGE_REF =
	/^(?:[a-z0-9.-]+(?::[0-9]+)?\/)?[a-z0-9._-]+(?:\/[a-z0-9._-]+)*(?::[A-Za-z0-9._-]+)?(?:@sha256:[0-9a-f]{64})?$/;
// docker flags that take a separate value argument.
const VALUE_FLAGS = new Set([
	'-v',
	'--volume',
	'-w',
	'--workdir',
	'-e',
	'--env',
	'-u',
	'--user',
	'--platform',
	'--mount',
	'--name',
	'--entrypoint',
	'--network',
	'-p',
	'--publish',
	'--env-file',
	'-l',
	'--label',
	'-a',
	'--attach',
	'-h',
	'--hostname',
	'-m',
	'--memory',
	'--memory-swap',
	'--shm-size',
	'--cpus',
	'--tmpfs',
	'--device',
	'--add-host',
	'--ulimit',
	'--cap-add',
	'--cap-drop',
	'--security-opt',
	'--gpus',
	'--ipc',
	'--pid',
	'--restart',
	'--log-driver',
	'--log-opt',
	'--cidfile',
	'--dns',
	'--group-add',
	'--runtime',
	'--stop-signal',
	'--cgroupns',
	'--userns'
]);
// A flag value such as 2g or 4 is never an image name.
const SIZE = /^\d+(?:\.\d+)?[bkmgBKMG]?$/;

const problems = [];
const report = (file, line, rule, msg) =>
	problems.push(`${relative(ROOT, file)}${line ? `:${line}` : ''}: ${rule}: ${msg}`);

function recipeDirs() {
	const out = [];
	for (const forge of readdirSync(RECIPES, { withFileTypes: true })) {
		if (!forge.isDirectory()) continue;
		for (const owner of readdirSync(join(RECIPES, forge.name), { withFileTypes: true })) {
			if (!owner.isDirectory()) continue;
			for (const repo of readdirSync(join(RECIPES, forge.name, owner.name), {
				withFileTypes: true
			})) {
				if (repo.isDirectory())
					out.push([
						`${forge.name}/${owner.name}/${repo.name}`,
						join(RECIPES, forge.name, owner.name, repo.name)
					]);
			}
		}
	}
	return out;
}

// Code part of a shell line: a `#` at the start or after whitespace starts a comment.
const stripComment = (s) => s.replace(/(^|\s)#.*$/, '$1');

// Split into words, honouring simple quotes; quote characters are kept so `"$IMG"` reads as a variable.
const words = (s) => s.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];

// Physical lines joined across trailing backslashes; each logical line keeps its start line number.
function logicalLines(text) {
	const out = [];
	const raw = text.split('\n');
	for (let i = 0; i < raw.length; i++) {
		const start = i;
		const allows = new Set();
		let code = '';
		for (;;) {
			const m = raw[i].match(/#\s*lint-allow:\s*([\w-]+)\s+\S/);
			if (m) allows.add(m[1]);
			else if (/#\s*lint-allow:/.test(raw[i])) allows.add('(missing rule or reason)');
			const c = stripComment(raw[i]);
			if (/\\\s*$/.test(c) && i + 1 < raw.length) {
				code += c.replace(/\\\s*$/, ' ');
				i++;
			} else {
				code += c;
				break;
			}
		}
		out.push({ line: start + 1, code, allows });
	}
	return out;
}

function lintRecipe(file) {
	const lines = logicalLines(readFileSync(file, 'utf8'));
	const flag = (l, rule, msg) => {
		if (!l.allows.has(rule)) report(file, l.line, rule, msg);
	};
	for (const l of lines) {
		for (const r of l.allows) {
			if (!RULES.includes(r)) report(file, l.line, 'lint-allow', `unknown rule "${r}"`);
		}
	}

	// Images this recipe builds itself (`docker build -t name`) are not pulled, so need no digest.
	const local = new Set();
	for (const l of lines) {
		const w = words(l.code);
		if (w[0] !== 'docker' || w[1] !== 'build') continue;
		for (let i = 2; i < w.length; i++) if (w[i] === '-t' || w[i] === '--tag') local.add(w[i + 1]);
	}
	const seen = new Set();
	const checkRef = (l, raw, where) => {
		const ref = raw.replace(/^["']|["']$/g, '');
		if (ref.includes('$') || local.has(ref) || SIZE.test(ref) || !IMAGE_REF.test(ref)) return;
		if (DIGEST.test(ref) || seen.has(`${l.line} ${ref}`)) return;
		seen.add(`${l.line} ${ref}`);
		flag(l, 'image-digest', `${where} ${ref} is not pinned by @sha256 digest`);
	};

	let pinned = false;
	for (const l of lines) {
		const code = l.code;
		const w = words(code);

		const from = code.match(/^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)/);
		if (from) checkRef(l, from[1], 'FROM');

		// NAME="registry/name:tag" literal assignments (IMG=..., BUILDER=...).
		for (const m of code.matchAll(
			/(?:^|[\s;])[A-Za-z_][A-Za-z0-9_]*=("[^"$]*"|'[^']*'|[^\s"'$;]+)/g
		)) {
			const v = m[1].replace(/^["']|["']$/g, '');
			if (v.includes(':') && !v.includes('://')) checkRef(l, v, 'image');
		}

		for (const m of code.matchAll(/--build-arg[\s=]+[A-Za-z_]*IMAGE[A-Za-z_]*=(\S+)/g)) {
			checkRef(l, m[1], 'build-arg');
		}

		for (let i = 0; i < w.length - 1; i++) {
			if (w[i] !== 'docker' || !['run', 'create', 'pull'].includes(w[i + 1])) continue;
			let j = i + 2;
			while (j < w.length && w[j].startsWith('-')) j += VALUE_FLAGS.has(w[j]) ? 2 : 1;
			if (j < w.length) checkRef(l, w[j], `docker ${w[i + 1]}`);
		}

		for (const m of code.matchAll(/[A-Za-z0-9._/-]+:(main|latest)\b/g)) {
			flag(l, 'floating-tag', `${m[0]} is a moving tag`);
		}

		if (/snapshot\.(ubuntu\.com|debian\.org)/.test(code)) pinned = true;
		const inst = code.match(/\bapt(?:-get)?\s+(?:-\S+\s+)*install\b(.*)/);
		if (inst) {
			const pkgs = words(inst[1].split(/&&|;|\||>/)[0]).filter((p) => !p.startsWith('-'));
			const caOnly = pkgs.length > 0 && pkgs.every((p) => p === 'ca-certificates');
			if (!pinned && !caOnly) {
				flag(
					l,
					'apt-snapshot',
					'apt install before any snapshot.ubuntu.com / snapshot.debian.org pin'
				);
			}
		}
	}
}

function lintMeta(file, id) {
	let m;
	try {
		m = JSON.parse(readFileSync(file, 'utf8'));
	} catch (e) {
		return report(file, 0, 'meta', `invalid JSON: ${e.message}`);
	}
	const bad = (msg) => report(file, 0, 'meta', msg);
	if (typeof m.project !== 'string') bad('missing "project"');
	else if (m.project !== id) bad(`"project" is ${m.project}, expected ${id}`);
	if (typeof m.artifactPath !== 'string' || !m.artifactPath) bad('missing "artifactPath"');
	if (!Array.isArray(m.osArch) || !m.osArch.length || m.osArch.some((a) => !/^\w+\/\w+$/.test(a))) {
		bad('"osArch" must be a non-empty list of os/arch');
	}
	if (!TARGETS.includes(m.target)) bad(`"target" must be one of ${TARGETS.join(', ')}`);
	if (typeof m.ci !== 'object' || m.ci === null || typeof m.ci.enabled !== 'boolean') {
		bad('missing "ci": { "enabled": boolean }');
	}
	if (m.target === 'official') {
		const o = m.official;
		if (typeof o !== 'object' || o === null)
			return bad('target is official but "official" is missing');
		const hasUrl = typeof o.url === 'string';
		const hasImage = typeof o.image === 'string';
		if (hasUrl === hasImage) bad('"official" needs exactly one of "url" or "image"');
		if (hasImage && typeof o.path !== 'string')
			bad('"official.path" must be a string for an image');
		if (hasUrl && !(o.path === null || typeof o.path === 'string'))
			bad('"official.path" must be a string or null');
		if (hasUrl) {
			const archive = /\.(tar\.gz|tgz|zip|tar\.xz)$/.test(o.url.split('?')[0]);
			if (archive && o.path === null) bad('archive "official.url" needs "official.path"');
			if (!archive && o.path !== null)
				bad('raw-file "official.url" must have "official.path": null');
		}
		for (const s of [o.url, o.image, o.path]) {
			for (const v of String(s ?? '').matchAll(/\{([^}]*)\}/g)) {
				if (!TEMPLATE_VARS.includes(v[1])) bad(`unknown template var {${v[1]}} in "official"`);
			}
		}
	} else if (m.official !== undefined) {
		bad(`"official" is set but target is ${m.target}`);
	}
}

for (const [id, dir] of recipeDirs()) {
	const recipe = join(dir, 'recipe.sh');
	const meta = join(dir, 'meta.json');
	if (existsSync(recipe)) lintRecipe(recipe);
	else report(recipe, 0, 'missing', 'no recipe.sh');
	if (existsSync(meta)) lintMeta(meta, id);
	else report(meta, 0, 'missing', 'no meta.json');
}

for (const p of problems) console.log(p);
process.exit(problems.length ? 1 : 0);
