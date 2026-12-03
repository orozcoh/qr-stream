/**
 * The tag a release creates must name the commit whose tarball npm serves.
 *
 * `release:signed` dispatches publish.yml, waits for the 2FA approval, and then
 * completes locally. A commit merged to `main` during that window would
 * otherwise be tagged and released while the published bytes came from an
 * earlier commit, so the completion step carries the staged commit forward and
 * refuses any other HEAD.
 */
export declare function assertStagedHead(current: string, expected: string | undefined): void;
