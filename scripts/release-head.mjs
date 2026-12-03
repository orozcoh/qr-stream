/**
 * The tag a release creates must name the commit whose tarball npm serves.
 *
 * `release:signed` dispatches publish.yml, waits for the 2FA approval, and then
 * completes locally. A commit merged to `main` during that window would
 * otherwise be tagged and released while the published bytes came from an
 * earlier commit, so the completion step carries the staged commit forward and
 * refuses any other HEAD.
 */

function short(sha) {
  return String(sha).slice(0, 7);
}

/**
 * @param current HEAD of the checkout that is about to tag.
 * @param expected Commit whose tarball was staged, from `--expect-head`.
 */
export function assertStagedHead(current, expected) {
  if (expected === undefined || expected === '') {
    throw new Error(
      'resume requires --expect-head <sha>: the commit whose tarball was staged, printed as "staged commit" in the publish run summary',
    );
  }
  if (current !== expected) {
    throw new Error(
      `HEAD ${short(current)} is not the staged commit ${short(expected)}; do not pull — rerun from the staged commit so the tag names the published bytes`,
    );
  }
}
