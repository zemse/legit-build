# TASKS

## Done (automated this session)

- [x] Neon connected to the `legit-build` Vercel project (all envs); `DATABASE_URL` wired.
- [x] Schema applied to Neon (`drizzle migrate`), 11 projects seeded.
- [x] Release backfill for the 5 execution clients (consensus pending — see GITHUB_TOKEN below).
- [x] `AUTH_SECRET` + `CRON_SECRET` generated and set in Vercel (prod/preview/dev) + local `.env`.
- [x] GitHub → Vercel auto-deploy connected (pushes to `main` deploy).
- [x] Deployed to production; **https://legit.build** live and serving from Neon.

## Blocked on you (external accounts / funds I can't provide)

- [x] **GITHUB_TOKEN in Vercel** so the daily cron backfills all 11 projects (the 6 consensus
      clients hit the unauthenticated rate limit; Vercel's shared egress IPs make unauthenticated
      polling unreliable). Create a fine-grained read-only PAT and:
      `printf '%s' <token> | vercel env add GITHUB_TOKEN production` (repeat preview/development),
      or add it in the Vercel dashboard. Optionally `GITLAB_TOKEN` if you add GitLab projects.
- [ ] **EAS schema + issuer key.** Generate an issuer key, set `EAS_ISSUER_PRIVATE_KEY`, fund its
      address with Base Sepolia ETH (faucet), run `pnpm eas:register`, set the printed UID as
      `PUBLIC_EAS_SCHEMA_UID` in Vercel. Until then browsing works; wallet/Twitter signing needs it.
- [ ] **Twitter OAuth app** (X developer portal): set `TWITTER_CLIENT_ID`, `TWITTER_CLIENT_SECRET`,
      `PUBLIC_TWITTER_REDIRECT_URI=https://legit.build/auth/twitter/callback` in Vercel.
- [ ] **NEYNAR_API_KEY** (optional) for ENS/Farcaster reputation display.

## Known gaps (from the spec, by design for v1)

- [ ] `uploadToken` is embedded in `/attest/:uuid/llms.txt`, so anyone with the `uuid` can read it
      (spec §7 OPEN). Move token delivery off the uuid-fetchable path. Owned by the other session.
- [ ] `/contribute` prompt body is a placeholder; final wording pending the recipe/build session.
- [ ] Recipes repo (deterministic builds) does not exist yet — `RECIPES_REPO` placeholder in
      `src/lib/server/instructions.ts`. Gates real corroboration (spec §12, §15.1).
- [ ] On-chain publishing (Base `multiTimestamp()` anchor + opt-in full on-chain) is v2.

## Automated rebuilds (GitHub Actions)

Trigger: poll, no cross-repo push exists. Actions `schedule` (15 min) + `workflow_dispatch` (manual/backfill)

- `repository_dispatch` fired by the daily Vercel cron as a heartbeat (schedules die after 60 idle days).
  Jobs: `plan` (no build) -> `build` matrix (no secrets, runs upstream code) -> `report` (holds BUILDER_TOKEN, posts).

Phase 0, recipes (before any automation, else the bot drifts like geth did)

- [x] ethrex: pin apt to snapshot.ubuntu.com at tag commit time (gcc/clang/cmake float today).
      Floored at the image date (older snapshots break on libc6-dev). Official match not re-verified.
- [x] ethrex: rebuild with the pin, compare to the release binary, then `ci.enabled`. v30.0.1 + v33.0.0 matched on CI.
- [x] teku, besu: no pin after all. Only `git`, never reaches the jar, and an old snapshot breaks on
      perl-base. `lint-allow` on the apt line.
- [x] reth: derive RUST_TOOLCHAIN per tag instead of a hand-passed value.
- [ ] erigon: patch vendored mdbx.c build timestamp to the commit date -> rebuilder agreement.
      SOURCE_DATE_EPOCH set; xx and g++/libc6-dev still float in erigon's Dockerfile; no double build yet.
- [x] meta.json `official`: asset name pattern + path inside archive, per recipe that targets the release binary
      (geth, ethrex, nethermind, lighthouse, besu jar). `target: official | rebuilders` field.
- [x] Recipe lint in CI: fail on unpinned image tags, `:main`/`:latest`, unpinned apt.

Phase 1, server

- [x] `build_runs` table: project, tag, osArch, recipeRepoCommit, status (queued/running/match/mismatch/
      diverged/failed), artifactHash, officialHash, runUrl, logUrl, error, timestamps. Unique on the first four.
      Migration 0002 applied to Neon 2026-12-01.
- [x] `POST /api/builds/plan` (Bearer BUILDER_TOKEN): refresh releases, return + claim pending jobs.
      Scope: non-prerelease, published after go-live; older via manual dispatch. Validate tag charset.
- [x] `POST /api/builds/report`: store run, upload result as attester `ci:legit.build`, source `ci`.
      Attester `ci:github.com/<BUILDER_REPO>`. Verified live: geth v1.17.9 run 46592699363 -> match row.
- [ ] UI: "legit.build CI" badge, official-binary verdict, run link; CI excluded from independent count.
      Release page text shows "legit.build CI" + "matches official" for geth v1.17.9; not reviewed visually.
- [x] Copy: llms.txt / about say "we do not run builds"; update.

Phase 2, workflow (geth + nethermind only, manual dispatch first)

- [x] `.github/workflows/rebuild.yml`: permissions contents:read, tag passed via env (no `${{ }}` in run),
      free-disk step, per-job timeout, concurrency group per project@tag@arch, log uploaded as artifact.
      Server claim replaces per-target concurrency. BUILDER_TOKEN set (Vercel prod + repo secret).
- [x] Official hash: download release asset, extract, hash, compare.
- [x] Turn on schedule after 3 clean manual runs: set repo variable `REBUILD_AUTO=true`
      (schedule, heartbeat and canary no-op until then). On since 2026-12-01 after geth v1.17.9,
      nethermind 2.2.2, geth v1.17.10 all matched the official binary.
- [x] Keep the schedule alive past 60 idle days: weekly `keepalive` job re-enables the workflow with
      GITHUB_TOKEN (actions: write), so no PAT is needed. `GITHUB_DISPATCH_TOKEN` (daily Vercel heartbeat) stays optional.

Phase 3, rollout

- [ ] Add one client at a time: rebuild its last known-good release first, require the recorded hash.
      On: geth, nethermind, ethrex, besu (each matched official on CI). Lighthouse stays off, see below.
      Next candidates target rebuilders (reth, teku, prysm): no official hash, so CI can only record `built`.
- [ ] IN PROGRESS (paused 2026-12-18): jemalloc LG_VADDR makes ethrex + lighthouse hashes vary by host.
      tikv-jemalloc-sys `configure` reads virtual address bits from host cpuid (leaf 0x80000008) and bakes
      LG_VADDR in. Upstream release CI also runs on mixed hosts, so each official binary carries 48 or 57.
      Evidence: ethrex v34.0.0 official = 57 (matched on Xeon 8573C unpinned and pinned 57, mismatched on
      EPYC 7763 unpinned). Pinning 57 broke ethrex v33.0.0 (EPYC 9V74), lighthouse v8.3.2 (EPYC 9V74),
      lighthouse v8.3.3 (Xeon 6973P-C), so those officials are presumably 48.
      Recipes now take `LG_VADDR` env (default 48, allowed 48|57), passed as JEMALLOC_SYS_WITH_LG_VADDR.
      Next:
      1. Check verification runs 50299940406 50299925842 50299912111 (ethrex v33, lighthouse v8.3.2, v8.3.3
         at 48). Expect all `match` regardless of CPU (CPU is in result `environment`). If not, theory is wrong.
      2. ethrex v34.0.0 needs LG_VADDR=57; its build_runs row currently says match from the 57 run.
      3. Make CI handle per-release variance: e.g. meta.json `ci.variants: [{"LG_VADDR":"48"},{"LG_VADDR":"57"}]`,
         and build.sh/rebuild.yml rebuild with the next variant on mismatch. Record the variant in toolchainHash
         (already done: `lg-vaddr=N`). Then close #6 (ethrex v34) and #3 (lighthouse), enable lighthouse CI.
      4. Other jemalloc users (reth uses tikv-jemallocator too) will need the same.
- [ ] Rebuild results for a tag overwrite one build_runs row (unique per release), so history of mismatch then
      match is lost; only issues keep it.
- [ ] Retry failed release builds. Seen 2026-12-15: besu 26.12.0 failed on Maven Central 429 (rerun matched). The planner treats `failed` as done, so a transient error (snapshot.ubuntu.com
      503 on ethrex v31/v32) leaves that release unattested until a manual dispatch. Needs an attempts count
      (migration) so a deterministic failure is not rebuilt every 15 min.
- [ ] Schedule fires every 6 to 22 h, not 15 min (GitHub best effort). GITHUB_DISPATCH_TOKEN (daily Vercel
      heartbeat) still optional and unset: needs a fine-grained PAT, Contents rw on zemse/legit-build, created
      by the user (the debug Chrome profile is not signed in to GitHub).
- [x] Nethermind canary failed 2026-12-14: NuGet audit advisory published after 2.3.0 (NU1903 as error).
      Recipe sets NuGetAudit=false; 2.3.0 rebuild matched official. Issue #7 closed.
- [x] The scheduled trigger had not fired ~2h after REBUILD_AUTO; fired after disable/enable of the workflow.
      First `schedule` run 2026-12-02 (run 46829638696) planned zero jobs, as expected.
- [ ] linux/arm64 on `ubuntu-24.04-arm` for JVM clients; no darwin (no Docker on macOS runners).
- [ ] Non-converging (nimbus x2, grandine, lodestar): build, record as expected divergence.

Phase 4, keep it honest

- [ ] Weekly canary: rebuild last verified release per recipe; hash change = drift alarm.
- [ ] Auto-open issue on failed/mismatch.
- [ ] Sigstore provenance (`actions/attest-build-provenance`), verified server side.

## Nice-to-have

- [ ] Reputation/divergence ranking surfaced in the UI (weights exist in `reputation.ts`).
- [ ] easscan GraphQL merge wired into a periodic job (`fetchEasscanAttestations` exists).
- [ ] Build-log storage decision (hash-only vs hosted link) — currently hash-only.
