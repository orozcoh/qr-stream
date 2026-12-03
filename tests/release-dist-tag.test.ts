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
