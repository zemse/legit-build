# Shared helpers for scripts/ci/*.sh. Source it, do not run it.

die() { echo "ERROR: $*" >&2; exit "${CODE:-1}"; }

# Same charset the server accepts for tags.
valid_tag() { [[ "$1" =~ ^[A-Za-z0-9._+/-]{1,100}$ ]] && [[ "$1" != *..* ]]; }

# Recipe dir for "github/<owner>/<repo>", or die.
recipe_dir() {
	local project="$1" root="$2"
	[[ "$project" =~ ^github/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] && [[ "$project" != *..* ]] ||
		die "bad project: $project"
	[ -f "$root/recipes/$project/recipe.sh" ] && [ -f "$root/recipes/$project/meta.json" ] ||
		die "no recipe for $project"
	printf '%s' "$root/recipes/$project"
}

# Commit a tag points at; prefers the peeled ^{} entry of an annotated tag.
resolve_commit() {
	local project="$1" tag="$2" refs sha
	refs="$(git ls-remote "https://github.com/${project#github/}" "refs/tags/$tag" "refs/tags/$tag^{}")"
	sha="$(awk -v r="refs/tags/$tag^{}" '$2 == r { print $1 }' <<<"$refs")"
	[ -n "$sha" ] || sha="$(awk -v r="refs/tags/$tag" '$2 == r { print $1 }' <<<"$refs")"
	[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || die "cannot resolve tag $tag of $project"
	printf '%s' "$sha"
}

sha256_file() {
	if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}
