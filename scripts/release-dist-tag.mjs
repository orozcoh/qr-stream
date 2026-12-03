/**
 * Shared npm dist-tag policy for every publish path: the local `pnpm
 * release:publish`, `pnpm release:signed`, and the publish.yml workflow.
 *
 * An omitted or empty request is inferred from the version — `next` for a
 * pre-release, `latest` for stable — and a custom non-`latest` tag is kept.
 * A pre-release explicitly targeting `latest` is refused: `npm publish` would
 * otherwise move the stable channel to a candidate.
 */

/**
 * npm refuses a dist-tag that is a valid semver version or range, and the tag
 * crosses a line-based `$GITHUB_ENV` / `$GITHUB_OUTPUT` file on its way to
 * `npm --tag`. Restricting it to this grammar keeps a newline, and any other
 * control character, out of both: a value like `next\nDIST_TAG=latest` would
 * otherwise become a second assignment in the job environment.
 */
const TAG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SEMVER_LIKE = /^[vV]?(?:\d+|[xX*])(?:\.(?:\d+|[xX*])){0,2}(?:[-+][0-9A-Za-z.+-]+)?$/;

function assertPublishTag(tag) {
  const value = String(tag);
  if (!TAG_PATTERN.test(value) || SEMVER_LIKE.test(value)) {
    // JSON.stringify escapes control characters, so the refusal can be logged
    // without a newline of its own; the shown value is capped to keep a long
    // dispatch input out of the job log.
    const shown = value.length > 64 ? `${value.slice(0, 64)}…` : value;
    throw new Error(
      `invalid npm dist-tag ${JSON.stringify(shown)}: use letters, digits, dot, hyphen, or underscore, and not a version or range`,
    );
  }
}

export function resolvePublishDistTag(version, requested) {
  const inferred = version.includes('-') ? 'next' : 'latest';
  const tag = requested === undefined || requested === '' ? inferred : requested;
  assertPublishTag(tag);
  if (version.includes('-') && tag === 'latest') {
    throw new Error('pre-release versions must use next, not latest');
  }
  return tag;
}
