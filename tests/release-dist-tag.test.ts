import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { resolvePublishDistTag } from '../scripts/release-dist-tag.mjs';

describe('resolvePublishDistTag', () => {
  test('infers next for a pre-release', () => {
    expect(resolvePublishDistTag('1.0.0-rc.6')).toBe('next');
  });

  test('treats an empty request as omitted', () => {
    expect(resolvePublishDistTag('1.0.0-rc.6', '')).toBe('next');
  });

  test('infers latest for a stable version', () => {
    expect(resolvePublishDistTag('1.0.0')).toBe('latest');
  });

  test('keeps a custom non-latest tag on a pre-release', () => {
    expect(resolvePublishDistTag('1.0.0-rc.6', 'beta')).toBe('beta');
  });

  test('refuses a pre-release that targets latest', () => {
    expect(() => resolvePublishDistTag('1.0.0-rc.6', 'latest')).toThrow(
      'pre-release versions must use next, not latest',
    );
  });

  test('keeps an explicit latest on a stable version', () => {
    expect(resolvePublishDistTag('1.0.0', 'latest')).toBe('latest');
  });

  test('keeps a custom non-latest tag on a stable version', () => {
    expect(resolvePublishDistTag('1.0.0', 'beta')).toBe('beta');
  });

  // A dist-tag reaches `$GITHUB_ENV`/`$GITHUB_OUTPUT` as one `NAME=VALUE` line
  // and is passed to `npm --tag`. Anything outside npm's tag grammar, and any
  // control character, is refused here rather than at the runner or the registry.
  describe('tag grammar', () => {
    test.each(['next', 'beta', 'rc.1', 'next-2', 'canary_1', '0x', 'x1'])('accepts %s', (tag) => {
      expect(resolvePublishDistTag('1.0.0', tag)).toBe(tag);
    });

    test.each([
      ['a newline that injects a second assignment', 'next\nDIST_TAG=latest'],
      ['a carriage return', 'next\rDIST_TAG=latest'],
      ['a NUL byte', 'next\u0000'],
      ['a space', 'next latest'],
      ['a leading dash', '-next'],
      ['a slash', 'next/latest'],
      ['a semver version', '1.2.3'],
      ['a partial version', '1.2'],
      ['a bare number', '123'],
      ['a version range', '1.x'],
      ['a wildcard range', '*'],
      ['a bare x range', 'x'],
      ['a v-prefixed version', 'v1.2.3'],
      ['a prerelease version', '1.2.3-rc.1'],
      ['a version with build metadata', '1.2.3-beta+build'],
      ['an empty-looking tag', ' '],
    ])('refuses %s', (_label, tag) => {
      expect(() => resolvePublishDistTag('1.0.0', tag)).toThrow(/invalid npm dist-tag/);
    });

    test('refuses a newline without echoing it raw into the message', () => {
      try {
        resolvePublishDistTag('1.0.0', 'next\nDIST_TAG=latest');
        throw new Error('expected a refusal');
      } catch (error) {
        expect((error as Error).message).not.toContain('\n');
        expect((error as Error).message).toContain('next\\nDIST_TAG=latest');
      }
    });

    test('still refuses a prerelease that targets latest', () => {
      expect(() => resolvePublishDistTag('1.0.0-rc.6', 'latest')).toThrow(
        'pre-release versions must use next, not latest',
      );
    });

    test('inference is unaffected', () => {
      expect(resolvePublishDistTag('1.0.0-rc.6', '')).toBe('next');
      expect(resolvePublishDistTag('1.0.0')).toBe('latest');
    });
  });
});

// A configuration-drift guard, not a substitute for the resolver tests above:
// these only pin that the workflow wires the shared resolver in and never
// regresses to an input that defaults the dist-tag to latest.
describe('publish workflow dist-tag wiring', () => {
  const workflowPath = fileURLToPath(new URL('../.github/workflows/publish.yml', import.meta.url));
  const workflow = readFileSync(workflowPath, 'utf8');

  test('resolves the dist-tag through the shared resolver', () => {
    expect(workflow).toContain('resolvePublishDistTag');
  });

  test('never defaults the dist_tag input to latest', () => {
    // A latest default would send a pre-release to the stable channel the
    // moment a dispatcher skips the tag field.
    expect(workflow).not.toMatch(/dist_tag:[\s\S]*?default:\s*latest\b/);
  });
});

// The resolver validates the tag; these pin how it reaches the stage step. The
// dispatch input must never become a job-wide environment assignment, because a
// newline in it would add a second entry that later steps inherit.
describe('publish workflow dist-tag transport', () => {
  const workflowPath = fileURLToPath(new URL('../.github/workflows/publish.yml', import.meta.url));
  const workflow = readFileSync(workflowPath, 'utf8');

  test('does not write the resolved tag to the job environment', () => {
    expect(workflow).not.toContain('$GITHUB_ENV');
  });

  test('carries the resolved tag through a step output', () => {
    expect(workflow).toContain('id: verify');
    expect(workflow).toContain('$GITHUB_OUTPUT');
    expect(workflow).toContain('steps.verify.outputs.dist_tag');
  });

  test('records the staged commit so the resume step can bind the tag', () => {
    expect(workflow).toMatch(/staged commit: \$GITHUB_SHA/);
  });

  test('gates the privileged job on main', () => {
    // Defense in depth only: this condition is ref-supplied workflow text, so
    // the npm-release environment rule remains the durable control.
    expect(workflow).toMatch(/^\s+if: github\.ref == 'refs\/heads\/main'$/m);
  });
});
