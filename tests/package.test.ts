import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  exports?: Record<string, unknown>;
  files?: string[];
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  scripts?: Record<string, string>;
};

describe('package metadata', () => {
  test('the QR encoder is a runtime dependency', () => {
    // The sender imports it at runtime; shipping it as a dev dependency makes
    // the published package fail to import.
    expect(pkg.dependencies?.['qrcode-generator']).toBeTruthy();
    expect(pkg.devDependencies?.['qrcode-generator']).toBeUndefined();
  });

  test('the decoder is an optional peer so consumers choose its cost', () => {
    expect(pkg.dependencies?.['zxing-wasm']).toBeUndefined();
    expect(pkg.peerDependencies?.['zxing-wasm']).toBeTruthy();
    expect(pkg.peerDependenciesMeta?.['zxing-wasm']?.optional).toBe(true);
  });

  test('the GIF encoder is an optional peer', () => {
    expect(pkg.dependencies?.['gifenc']).toBeUndefined();
    expect(pkg.peerDependencies?.['gifenc']).toBeTruthy();
    expect(pkg.peerDependenciesMeta?.['gifenc']?.optional).toBe(true);
  });

  test('nothing under src/browser imports a decoder except the decoder folder', () => {
    const browserDir = join(root, 'src', 'browser');
    const offenders: string[] = [];
    for (const entry of readdirSync(browserDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
      const text = readFileSync(join(browserDir, entry.name), 'utf8');
      if (text.includes('zxing-wasm')) offenders.push(entry.name);
    }
    expect(offenders).toEqual([]);
  });

  test('the React peer range includes 18', () => {
    expect(pkg.peerDependencies?.react).toMatch(/>=\s*18/);
  });

  test('package.json is exported for tooling', () => {
    expect(pkg.exports?.['./package.json']).toBe('./package.json');
  });

  test('the React 18 typecheck script exists', () => {
    expect(pkg.scripts?.['typecheck:react18']).toBeTruthy();
  });

  test('the published files are the built output plus consumer docs', () => {
    // `files` is the pack allowlist: shipping `src/` or `tests/` would leak
    // sources and double the tarball. The consumer guides, the agent guide and
    // skill, and the runnable examples are deliberate; generated API docs and
    // internal planning notes stay out via the targeted globs.
    expect(pkg.files).toEqual([
      'dist',
      'AGENTS.md',
      'skills',
      'docs/*.md',
      'examples/*.html',
      'examples/src',
      'examples/vite.config.ts',
      'CHANGELOG.md',
      'SECURITY.md',
      'SUPPORT.md',
      'CONTRIBUTING.md',
      'CODE_OF_CONDUCT.md',
    ]);
    expect(pkg.files?.some((entry) => /^(src|tests|demo)\b/.test(entry))).toBe(false);
    expect(existsSync(join(root, 'AGENTS.md'))).toBe(true);
    expect(existsSync(join(root, 'skills/qr-stream/SKILL.md'))).toBe(true);
  });

  test('the core never depends on the QR encoder', () => {
    const coreDir = join(root, 'src', 'core');
    const offenders: string[] = [];
    for (const file of readdirSync(coreDir)) {
      if (!file.endsWith('.ts')) continue;
      const text = readFileSync(join(coreDir, file), 'utf8');
      if (/from\s+['"][^'"]*\/qr\//.test(text)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});

describe('API report', () => {
  // One committed report per public entry: the reports are the frozen surface,
  // and `pnpm api:check` fails when a declaration drifts from them.
  const reports: Record<string, string> = {
    '.': 'qr-stream.api.md',
    './browser': 'qr-stream-browser.api.md',
    './qr': 'qr-stream-qr.api.md',
    './gif': 'qr-stream-gif.api.md',
    './gif-export': 'qr-stream-gif-export.api.md',
    './react': 'qr-stream-react.api.md',
    './browser/zxing': 'qr-stream-zxing.api.md',
  };

  test('every public entry has a committed API report', () => {
    expect(
      Object.keys(pkg.exports ?? {})
        .filter((entry) => entry !== './package.json')
        .sort(),
    ).toEqual(Object.keys(reports).sort());
    for (const report of Object.values(reports)) {
      expect(existsSync(join(root, 'etc', report)), `etc/${report} is missing`).toBe(true);
    }
  });

  test('the report scripts exist and run API Extractor', () => {
    expect(pkg.scripts?.['api:build']).toContain('api-extractor run --local');
    expect(pkg.scripts?.['api:check']).toContain('api-extractor run');
    expect(pkg.scripts?.['api:check']).not.toContain('--local');
  });
});
