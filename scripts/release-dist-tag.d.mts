/**
 * Shared npm dist-tag policy for every publish path: the local `pnpm
 * release:publish`, `pnpm release:signed`, and the publish.yml workflow.
 *
 * An omitted or empty request is inferred from the version — `next` for a
 * pre-release, `latest` for stable — and a custom non-`latest` tag is kept.
 * A pre-release explicitly targeting `latest` is refused: `npm publish` would
 * otherwise move the stable channel to a candidate.
 */
export declare function resolvePublishDistTag(version: string, requested?: string): string;
