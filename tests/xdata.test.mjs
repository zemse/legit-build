import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const modules = {
	'$env/dynamic/private': 'export const env = {}',
	'drizzle-orm': 'export const eq = () => true',
	'./db/schema': 'export const xFollowing = {}',
	'./db': 'export const db = {}'
};
const hooks = registerHooks({
	resolve(name, context, next) {
		if (!Object.hasOwn(modules, name)) return next(name, context);
		return { url: 'data:text/javascript,' + encodeURIComponent(modules[name]), shortCircuit: true };
	}
});
const { env } = await import('$env/dynamic/private');
const { db } = await import('./db');
const { fetchPost, getFollowingIds, searchPosts } = await import('../src/lib/server/xdata.ts');
hooks.deregister();

const viewer = { userId: '1', handle: 'reader' };
const saved = [];
const query = {
	from: () => query,
	where: () => query,
	limit: () => [],
	values: (row) => {
		saved.push(row);
		return query;
	},
	onConflictDoUpdate: () => {}
};
db.select = db.insert = () => query;

test.beforeEach(() => {
	saved.length = 0;
	env.TWITTERAPI_IO_KEY = 'legacy';
	env.X_READ_PROVIDER = 'blipbird';
	env.BLIPBIRD_API_KEY = 'separate';
	delete env.SCRAPEBADGER_API_KEY;
});

test('matches the exact post ID and uses the selected key for both reads', async (t) => {
	const post = { id: '42', author: { id: '7', userName: 'alice' }, text: 'hi' };
	const get = t.mock.method(globalThis, 'fetch', async () =>
		Response.json({ tweets: [{ id: '12' }, post] })
	);
	assert.equal((await fetchPost('42')).authorId, '7');
	assert.equal((await searchPosts('from:alice'))[1].text, 'hi');
	for (const {
		arguments: [url, options]
	} of get.mock.calls) {
		assert.equal(new URL(url).origin, 'https://api.blipbird.com');
		assert.equal(options.headers['x-api-key'], 'separate');
		assert.equal(options.redirect, 'error');
	}
});

test('followings deduplicate overlap and pass the cursor through intact', async (t) => {
	const pages = [
		{ followings: [{ id: '7' }], has_next_page: true, next_cursor: 'a+b=' },
		{ followings: [{ id: '7' }, { id: '8' }], has_next_page: false }
	];
	const get = t.mock.method(globalThis, 'fetch', async () => Response.json(pages.shift()));
	assert.deepEqual((await getFollowingIds(viewer)).ids, ['7', '8']);
	assert.equal(new URL(get.mock.calls[1].arguments[0]).searchParams.get('cursor'), 'a+b=');
	assert.deepEqual(saved[0].followingIds, ['7', '8']);
});

test('stalled pagination does not replace yesterday’s list', async (t) => {
	query.limit = () => [{ fetchedAt: new Date(0), followingIds: ['9'], truncated: false }];
	t.after(() => {
		query.limit = () => [];
	});
	const pages = Array(2).fill({ followings: [], has_next_page: true, next_cursor: 'same' });
	const get = t.mock.method(globalThis, 'fetch', async () =>
		Response.json(pages.shift() ?? { followings: [] })
	);
	assert.deepEqual((await getFollowingIds(viewer)).ids, ['9']);
	assert.equal(get.mock.callCount(), 2);
	assert.equal(saved.length, 0);
});

test('changing cursors still have a page budget', async (t) => {
	let n = 0;
	t.mock.method(globalThis, 'fetch', async () =>
		Response.json({
			followings: [],
			has_next_page: ++n < 30,
			next_cursor: String(n)
		})
	);
	await assert.rejects(getFollowingIds(viewer), /page limit/);
	assert.equal(n, 25);
	assert.equal(saved.length, 0);
});

test('an absent key never borrows the legacy credential', async (t) => {
	delete env.BLIPBIRD_API_KEY;
	const get = t.mock.method(globalThis, 'fetch', async () => Response.json({ tweets: [] }));
	await assert.rejects(searchPosts('test'), /no X data provider/);
	assert.equal(get.mock.callCount(), 0);
});

test('legacy 410 still falls back to ScrapeBadger with its own key', async (t) => {
	delete env.X_READ_PROVIDER;
	env.SCRAPEBADGER_API_KEY = 'fallback';
	const seen = [];
	t.mock.method(globalThis, 'fetch', async (url, options) => {
		seen.push([new URL(url).host, options.headers['x-api-key']]);
		return seen.length === 1 ? new Response(null, { status: 410 }) : Response.json({ data: [] });
	});
	assert.deepEqual(await searchPosts('test'), []);
	assert.deepEqual(seen, [
		['api.twitterapi.io', 'legacy'],
		['scrapebadger.com', 'fallback']
	]);
});
