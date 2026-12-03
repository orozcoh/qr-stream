import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const docsPath = fileURLToPath(new URL('../docs/integration.md', import.meta.url));
const text = readFileSync(docsPath, 'utf8');

// A drift guard, not documentation coverage: these exact terms are the ones a
// host needs to avoid the silent offline failure and the stale lifecycle API.
describe('integration guide', () => {
  test('covers the silent offline failure', () => {
    for (const term of ['globPatterns', 'wasm-unsafe-eval', 'wasmUrl', 'zxing_reader', 'createDecoder']) {
      expect(text).toContain(term);
    }
  });

  test('covers GIF export', () => {
    for (const term of [
      'gif-export',
      'encodeQrStreamGif',
      'createQrStreamFrames',
      'gifenc',
      'alignArtLoop',
      'maxBytes',
    ]) {
      expect(text).toContain(term);
    }
  });

  test('covers the headless lifecycle, limits, and error recovery', () => {
    const terms = [
      'writer.version',
      'frameText',
      'enabled',
      'start()',
      'stop()',
      'maxWireBytes',
      'maxInputBytes',
      'React 18',
      'recovery',
      'WRONG_PASSPHRASE',
      'isQrStreamError',
    ];
    for (const term of terms) {
      expect(text).toContain(term);
    }
  });
});

type PackManifest = { files?: { path: string }[] };

describe('shipped docs', () => {
  /**
   * `npm pack --json` prints an array of manifests on npm 11 and a
   * name-keyed object on npm 12; accept both so the guard survives a local
   * npm upgrade.
   */
  function packFilePaths(stdout: string): Set<string> {
    const manifest = JSON.parse(stdout) as PackManifest[] | Record<string, PackManifest>;
    const manifests = Array.isArray(manifest) ? manifest : Object.values(manifest as Record<string, PackManifest>);
    return new Set(manifests.flatMap((entry) => entry.files?.map((file) => file.path) ?? []));
  }

  test('packFilePaths accepts npm 11 array and npm 12 keyed-object manifests', () => {
    // npm 11 emits `[{ files }]`; npm 12 emits `{ "<name>": { files } }`. The
    // packed-link guard must survive a local npm upgrade either way.
    const npm11 = JSON.stringify([{ files: [{ path: 'README.md' }, { path: 'docs/a.md' }] }]);
    const npm12 = JSON.stringify({
      '@orozcoh/qr-stream': { files: [{ path: 'README.md' }, { path: 'docs/a.md' }] },
    });
    expect(packFilePaths(npm11)).toEqual(new Set(['README.md', 'docs/a.md']));
    expect(packFilePaths(npm12)).toEqual(new Set(['README.md', 'docs/a.md']));
  });

  test('shipped Markdown links resolve inside the npm tarball', () => {
    // `npm pack` is the ground truth for what a consumer unpacks: the allowlist
    // in `files` decides the set, so the guard belongs here, not on disk. A
    // relative link that leaves the tarball is dead on a consumer's machine.
    const pack = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(pack.status, `npm pack failed: ${pack.stderr}`).toBe(0);
    const packed = packFilePaths(pack.stdout);

    expect(packed.size).toBeGreaterThan(0);
    const markdown = [...packed].filter((path) => path.endsWith('.md')).sort();
    expect(markdown.length).toBeGreaterThan(0);

    for (const source of markdown) {
      const raw = readFileSync(join(root, source), 'utf8');
      // Fenced code blocks are examples, not rendered links.
      const prose = raw.replace(/^(?:```|~~~)[\s\S]*?^(?:```|~~~)$/gm, '');
      for (const match of prose.matchAll(/\[[^\]]*\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        const target = match[1];
        if (!target) continue; // the capture always participates; satisfies index-access checking
        if (target.startsWith('#')) continue; // fragment-only
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // URI scheme: http, mailto, …
        if (target.startsWith('//')) continue; // protocol-relative
        const anchorless = target.split('#')[0];
        if (!anchorless) continue;
        const resolved = posix.normalize(posix.join(posix.dirname(source), anchorless)).replace(/\/+$/, '');
        const resolves = packed.has(resolved) || [...packed].some((path) => path.startsWith(`${resolved}/`));
        expect(resolves, `${source} links to ${target}, which is not in the tarball`).toBe(true);
      }
    }

    // Generated API docs, internal planning notes, and build output never ship.
    for (const forbidden of ['docs/superpowers/', 'docs/api/', 'examples/dist/']) {
      expect(
        [...packed].some((path) => path.includes(forbidden)),
        `${forbidden} must not ship`,
      ).toBe(false);
    }
  });
});

describe('generated API reference', () => {
  test('typedoc covers all seven public entries', () => {
    const typedoc = JSON.parse(readFileSync(join(root, 'typedoc.json'), 'utf8')) as {
      entryPoints: string[];
    };
    expect(typedoc.entryPoints).toEqual([
      'src/index.ts',
      'src/browser.ts',
      'src/qr.ts',
      'src/react/index.ts',
      'src/browser/decoders/zxing.ts',
      'src/gif.ts',
      'src/gif-export.ts',
    ]);
    for (const entry of typedoc.entryPoints) {
      expect(existsSync(join(root, entry)), `${entry} does not exist`).toBe(true);
    }
  });

  test('the three root-entry tables do not advertise packet or crypto helpers', () => {
    // The root entry is writer, reader, gzip helpers, errors, limits, and types;
    // packet and crypto helpers are internal to `src/core`.
    for (const doc of ['README.md', 'AGENTS.md', 'docs/integration.md']) {
      const docText = readFileSync(join(root, doc), 'utf8');
      expect(docText, `${doc} must not describe the root entry as packet codec, crypto`).not.toContain(
        'packet codec, crypto',
      );
    }
  });
});
