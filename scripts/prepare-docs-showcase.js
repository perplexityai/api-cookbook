#!/usr/bin/env node
// Prepares community showcase pages for ppl-ai/api-docs.
//
// Only content that passes validate-showcase.js is written. Each page gets:
//   - frontmatter rewritten as quoted values, so the docs YAML parser reads
//     the same values that the validator checked.
//   - a `published` timestamp. validate-showcase.js rejects unknown keys, and
//     the docs generator rejects a page without the field.
//   - image paths under /docs/cookbook/static/showcase/, where the images
//     committed under static/showcase/ are copied.
//
// `published` is the date of the newest commit on the checked-out branch that
// added the page, so a later sync writes the same value. A page that was
// deleted and added again, or renamed, gets the date of that change.
//
// Usage: node scripts/prepare-docs-showcase.js <cookbook-root> <docs-root>
// Writes <docs-root>/docs/cookbook/showcase/<slug>.mdx for every
// <cookbook-root>/docs/showcase/*.mdx and copies the images. Add or
// overwrite, never delete.

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { parseFrontmatter, validateFile, validateStatic } from './validate-showcase.js';

const [cookbookArg, docsArg] = process.argv.slice(2);
if (!cookbookArg || !docsArg) {
  console.error('Usage: node scripts/prepare-docs-showcase.js <cookbook-root> <docs-root>');
  process.exit(1);
}
const docsRoot = path.resolve(docsArg);
// validate-showcase.js resolves image paths from the repository root.
process.chdir(cookbookArg);

function fail(errors) {
  for (const error of errors) console.error(error);
  process.exit(1);
}

function addedAt(file) {
  const date = execFileSync(
    'git', ['log', '-1', '--first-parent', '--diff-filter=A', '--format=%cI', '--', file],
    { encoding: 'utf8' },
  ).trim();
  if (!date) fail([`${file}: no commit adds this file; check out this repo with full history (fetch-depth: 0)`]);
  return date;
}

function prepare(file) {
  const { fm, body } = parseFrontmatter(fs.readFileSync(file, 'utf8'), []);
  const frontmatter = Object.entries({ ...fm, published: addedAt(file) }).map(([key, value]) => (
    `${key}: ${Array.isArray(value) ? `[${value.map((item) => JSON.stringify(item)).join(', ')}]` : JSON.stringify(value)}`
  ));
  const rewritten = body
    .replace(/(!\[[^\]]*\]\()\/static\/showcase\//g, '$1/docs/cookbook/static/showcase/')
    .replace(/(<img\b[^>]*\bsrc\s*=\s*["'])\/static\/showcase\//gi, '$1/docs/cookbook/static/showcase/');
  return `---\n${frontmatter.join('\n')}\n---\n${rewritten}`;
}

function copyImages(from, to) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.isDirectory()) copyImages(path.join(from, entry.name), path.join(to, entry.name));
    else if (entry.name !== '.gitkeep') {
      fs.mkdirSync(to, { recursive: true });
      fs.copyFileSync(path.join(from, entry.name), path.join(to, entry.name));
    }
  }
}

const sourceDir = path.join('docs', 'showcase');
const pages = fs.existsSync(sourceDir) ? fs.readdirSync(sourceDir).filter((name) => name.endsWith('.mdx')).sort() : [];

const errors = validateStatic();
for (const name of pages) {
  const file = path.join(sourceDir, name);
  errors.push(...validateFile(file).map((error) => `${file}: ${error}`));
}
if (errors.length) fail(errors);

const prepared = pages.map((name) => [name, prepare(path.join(sourceDir, name))]);

const targetDir = path.join(docsRoot, 'docs', 'cookbook', 'showcase');
fs.mkdirSync(targetDir, { recursive: true });
for (const [name, content] of prepared) {
  fs.writeFileSync(path.join(targetDir, name), content);
  console.log(`${path.join(sourceDir, name)} -> docs/cookbook/showcase/${name}`);
}

const imageDir = path.join('static', 'showcase');
if (fs.existsSync(imageDir)) copyImages(imageDir, path.join(docsRoot, 'docs', 'cookbook', 'static', 'showcase'));
