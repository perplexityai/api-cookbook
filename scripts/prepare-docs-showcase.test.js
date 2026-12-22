import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { validateFile } from './validate-showcase.js';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'prepare-docs-showcase.js');
const page = 'docs/showcase/demo.mdx';
const frontmatter = [
  '---', 'title: Demo: a project', 'description: A demo project.',
  'keywords: [demo, search, agents]', 'products: [agent-api]', '---',
];
const body = [
  '', '![Home screen](/static/showcase/demo/home.png)', '',
  '<img src="/static/showcase/demo/chart.png" alt="Chart" />', '',
  '![Remote](https://example.com/static/showcase/demo/remote.png)', '',
  'This project sends each question to the Agent API and shows the answer with its sources.'.repeat(4), '',
];

function validate(t, markdown) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'showcase-page-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'demo.mdx');
  fs.writeFileSync(file, [...frontmatter, body[7], '', markdown].join('\n'));
  return validateFile(file).join('\n');
}

test('uses parsed tags outside inline code', (t) => {
  assert.match(validate(t, '```one``` <Example /> ```two```'), /tag not allowed/);
  assert.equal(validate(t, '`<Example />`'), '');
});

test('only accepts supported frame attributes', (t) => {
  const frame = '<iframe src="https://www.youtube.com/embed/demo"';
  assert.equal(validate(t, frame + ' title="Demo" />'), '');
  assert.equal(validate(t, frame + ' allowfullscreen />'), '');
  assert.equal(validate(t, frame + ' allowFullScreen />'), '');
  for (const name of ['srcdoc', 'dangerouslySetInnerHTML', 'onLoad', 'unknown']) {
    assert.match(validate(t, frame + ' ' + name + '="example" />'), /attribute not allowed/);
  }
});

test('requires HTTPS or an anchor for external and page links', (t) => {
  assert.equal(validate(t, '[intro](#intro) [docs](https://example.com)'), '');
  for (const url of ['mailto:demo', 'http&#58;//example.com']) {
    assert.match(validate(t, '[demo](' + url + ')'), /use HTTPS/);
    assert.match(validate(t, '[demo]: ' + url), /use HTTPS/);
  }
});

test('keeps local images inside the project directory', (t) => {
  assert.match(validate(t, '![demo](/static/showcase/demo/../other/demo.png)'), /inside/);
});

function git(cwd, date, ...args) {
  const result = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  assert.equal(result.status, 0, result.stderr);
}

test('only validated pages and images reach the docs repo', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-docs-showcase-'));
  try {
    const cookbook = path.join(directory, 'cookbook');
    const docs = path.join(directory, 'docs');
    const images = path.join(cookbook, 'static', 'showcase', 'demo');
    const write = () => {
      fs.mkdirSync(path.join(cookbook, 'docs', 'showcase'), { recursive: true });
      fs.writeFileSync(path.join(cookbook, page), [...frontmatter, ...body].join('\n'));
    };
    const run = () => spawnSync(process.execPath, [script, cookbook, docs], { encoding: 'utf8' });
    const rejects = (pattern) => {
      const result = run();
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, pattern);
    };

    fs.mkdirSync(images, { recursive: true });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    fs.writeFileSync(path.join(images, 'home.png'), png);
    fs.writeFileSync(path.join(images, 'chart.png'), png);
    git(cookbook, '2024-12-01T00:00:00Z', 'init', '-q', '-b', 'main');
    git(cookbook, '2024-12-01T00:00:00Z', 'commit', '-q', '--allow-empty', '-m', 'Start');

    write();
    rejects(/fetch-depth: 0/);

    git(cookbook, '2025-01-01T00:00:00Z', 'add', '.');
    git(cookbook, '2025-01-01T00:00:00Z', 'commit', '-q', '-m', 'Add page');
    git(cookbook, '2025-02-01T00:00:00Z', 'rm', '-q', page);
    git(cookbook, '2025-02-01T00:00:00Z', 'commit', '-q', '-m', 'Remove page');
    write();
    git(cookbook, '2026-03-01T00:00:00Z', 'add', '.');
    git(cookbook, '2026-03-01T00:00:00Z', 'commit', '-q', '-m', 'Add page again');

    for (const [name, pattern] of [['notes.mdx', /only \.png/], ['site.css', /only \.png/], ['text.png', /does not match/], ['link.png', /regular file/]]) {
      const file = path.join(images, name);
      if (name === 'link.png') fs.symlinkSync(path.join(cookbook, page), file);
      else fs.writeFileSync(file, '---js\n{ title: "x" }\n---\n');
      rejects(pattern);
      fs.rmSync(file);
    }
    fs.copyFileSync(path.join(cookbook, page), path.join(cookbook, 'docs', 'showcase', 'index.mdx'));
    rejects(/reserved name/);
    fs.rmSync(path.join(cookbook, 'docs', 'showcase', 'index.mdx'));
    const moved = path.join(directory, 'moved');
    fs.renameSync(path.join(cookbook, 'static', 'showcase'), moved);
    fs.symlinkSync(moved, path.join(cookbook, 'static', 'showcase'));
    rejects(/must be a folder/);
    fs.rmSync(path.join(cookbook, 'static', 'showcase'));
    fs.renameSync(moved, path.join(cookbook, 'static', 'showcase'));
    assert.equal(fs.existsSync(docs), false);

    const prepared = run();
    assert.equal(prepared.status, 0, prepared.stderr);
    assert.equal(fs.readFileSync(path.join(docs, 'docs', 'cookbook', 'showcase', 'demo.mdx'), 'utf8'), [
      '---', 'title: "Demo: a project"', 'description: "A demo project."',
      'keywords: ["demo", "search", "agents"]', 'products: ["agent-api"]',
      'published: "2026-03-01T00:00:00Z"', '---',
      '', '![Home screen](/docs/cookbook/static/showcase/demo/home.png)', '',
      '<img src="/docs/cookbook/static/showcase/demo/chart.png" alt="Chart" />', '',
      ...body.slice(5),
    ].join('\n'));
    assert.deepEqual(
      fs.readdirSync(path.join(docs, 'docs', 'cookbook', 'static', 'showcase'), { recursive: true }).sort(),
      ['demo', 'demo/chart.png', 'demo/home.png'],
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('keeps quotes that are part of a metadata value', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-docs-showcase-'));
  try {
    const cookbook = path.join(directory, 'cookbook');
    const docs = path.join(directory, 'docs');
    fs.mkdirSync(path.join(cookbook, 'docs', 'showcase'), { recursive: true });
    fs.writeFileSync(path.join(cookbook, page), [
      '---', 'title: The "Morning Brief"', "description: 'Editor''s choice'",
      'keywords: [news, "say \\"hi\\"", \'it\'\'s\', "C:\\\\temp", "search, web"]', 'products: [agent-api]', '---', '', body[7], '',
    ].join('\n'));
    git(cookbook, '2026-03-01T00:00:00Z', 'init', '-q', '-b', 'main');
    git(cookbook, '2026-03-01T00:00:00Z', 'add', '.');
    git(cookbook, '2026-03-01T00:00:00Z', 'commit', '-q', '-m', 'Add page');

    const prepared = spawnSync(process.execPath, [script, cookbook, docs], { encoding: 'utf8' });
    assert.equal(prepared.status, 0, prepared.stderr);
    const lines = fs.readFileSync(path.join(docs, 'docs', 'cookbook', 'showcase', 'demo.mdx'), 'utf8').split('\n');
    // Each emitted value is a double-quoted YAML scalar, which the docs parser reads as this text.
    assert.deepEqual(lines.slice(1, 4), [
      'title: "The \\"Morning Brief\\""',
      'description: "Editor\'s choice"',
      'keywords: ["news", "say \\"hi\\"", "it\'s", "C:\\\\temp", "search, web"]',
    ]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
