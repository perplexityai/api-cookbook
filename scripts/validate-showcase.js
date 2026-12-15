#!/usr/bin/env node
// Validates community showcase pages under docs/showcase/.
//
// Showcase files come from outside contributors and are copied into the docs
// build, so this is a content gate, not just an MDX compile check:
//   - flat frontmatter with a fixed schema
//   - products limited to current APIs (Sonar is rejected)
//   - no imports, exports, scripts, styles, or event handlers
//   - only an allowlisted set of tags; iframes only from YouTube
//   - images over https or committed under static/showcase/<slug>/
//   - static/showcase/ holds raster images only, as regular files
//
// Usage: node scripts/validate-showcase.js [files...]
// With no arguments it validates every docs/showcase/*.mdx.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { glob } from 'glob';
import { createProcessor } from '@mdx-js/mdx';

const ALLOWED_PRODUCTS = ['agent-api', 'search-api', 'context-api', 'monitor-api', 'embeddings-api', 'decisions-api'];
const ALLOWED_CATEGORIES = [
  'finance', 'people', 'sandbox', 'multimodal', 'rag', 'deep-research', 'code-mode',
  'structured-outputs', 'function-calling', 'streaming', 'memory',
  'search-filtering', 'orchestration', 'integrations', 'mcp',
];
const ALLOWED_TAGS = new Set(['img', 'iframe', 'br', 'Note', 'Tip', 'Warning', 'Info', 'Frame']);
const YOUTUBE_EMBED = /^https:\/\/www\.youtube(-nocookie)?\.com\/embed\/[A-Za-z0-9_-]+(\?[A-Za-z0-9_=&-]*)?$/;
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
// The docs repo owns docs/cookbook/showcase/index.mdx.
const RESERVED_SLUGS = new Set(['index']);
const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i;
const IMAGE_SIGNATURES = [
  [/\.png$/i, (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  [/\.jpe?g$/i, (b) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))],
  [/\.gif$/i, (b) => ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('latin1'))],
  [/\.webp$/i, (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'],
];

export function parseFrontmatter(src, errors) {
  src = src.replace(/\r\n/g, '\n');
  const m = src.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) { errors.push('missing frontmatter block'); return { fm: {}, body: src }; }
  const fm = {};
  for (const raw of m[1].split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    if (/^\s/.test(line)) { errors.push(`frontmatter must be flat; unexpected indented line: "${line.trim()}"`); continue; }
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) { errors.push(`frontmatter line is not key: value: "${line}"`); continue; }
    const [, key, valueRaw] = kv;
    let value = valueRaw.trim();
    if (value.startsWith('[') && value.endsWith(']')) {
      value = value.slice(1, -1).split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    } else {
      value = value.replace(/^['"]|['"]$/g, '');
    }
    fm[key] = value;
  }
  return { fm, body: src.slice(m[0].length) };
}

function stripCode(body) {
  return body.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
}

// Everything under static/showcase/ is copied into the docs repo, where build
// scripts read .mdx files and the site loads .css and .js files. Accept raster
// images only, and no symlinks, including the folders on the way there.
export function validateStatic(dir = path.join('static', 'showcase')) {
  const errors = [];
  if (dir === path.join('static', 'showcase')) {
    for (const folder of ['docs', path.join('docs', 'showcase'), 'static', dir]) {
      if (fs.existsSync(folder) && !fs.lstatSync(folder).isDirectory()) errors.push(`${folder}: must be a folder, not a link`);
    }
    if (errors.length || !fs.existsSync(dir)) return errors;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) errors.push(...validateStatic(full));
    else if (!entry.isFile()) errors.push(`${full}: must be a regular file, not a link`);
    else if (entry.name === '.gitkeep') continue;
    else if (!IMAGE_FILE.test(entry.name)) errors.push(`${full}: only .png, .jpg, .jpeg, .gif, and .webp files are accepted`);
    else if (!IMAGE_SIGNATURES.find(([extension]) => extension.test(entry.name))[1](fs.readFileSync(full))) errors.push(`${full}: file content does not match its extension`);
  }
  return errors;
}

export function validateFile(file) {
  const errors = [];
  const slug = path.basename(file, '.mdx');
  if (!SLUG.test(slug)) errors.push(`filename must be lowercase letters, digits, and hyphens: ${slug}.mdx`);
  if (RESERVED_SLUGS.has(slug)) errors.push(`${slug}.mdx is a reserved name; use the project name`);
  if (!fs.lstatSync(file).isFile()) return [...errors, 'page must be a regular file, not a link'];

  const src = fs.readFileSync(file, 'utf8');
  const { fm, body } = parseFrontmatter(src, errors);

  const allowedKeys = new Set(['title', 'description', 'keywords', 'products', 'categories']);
  for (const k of Object.keys(fm)) if (!allowedKeys.has(k)) errors.push(`unknown frontmatter key: ${k}`);

  if (typeof fm.title !== 'string' || !fm.title) errors.push('title is required');
  else if (fm.title.length > 60) errors.push(`title is ${fm.title.length} chars; keep it under 60`);

  if (typeof fm.description !== 'string' || !fm.description) errors.push('description is required');
  else if (fm.description.length > 160) errors.push(`description is ${fm.description.length} chars; keep it under 160`);

  if (!Array.isArray(fm.keywords) || fm.keywords.length < 3 || fm.keywords.length > 8) {
    errors.push('keywords must be a list of 3 to 8 items');
  }

  if (!Array.isArray(fm.products) || fm.products.length === 0) {
    errors.push(`products is required; allowed: ${ALLOWED_PRODUCTS.join(', ')}`);
  } else {
    for (const p of fm.products) {
      if (p === 'sonar-api') errors.push(`sonar-api is not accepted; Sonar is deprecated. Use ${ALLOWED_PRODUCTS.join(', ')}`);
      else if (!ALLOWED_PRODUCTS.includes(p)) errors.push(`unknown product "${p}"; allowed: ${ALLOWED_PRODUCTS.join(', ')}`);
    }
  }

  if (fm.categories !== undefined) {
    if (!Array.isArray(fm.categories)) errors.push('categories must be a list');
    else for (const c of fm.categories) if (!ALLOWED_CATEGORIES.includes(c)) errors.push(`unknown category "${c}"; allowed: ${ALLOWED_CATEGORIES.join(', ')}`);
  }

  const text = stripCode(body);

  try {
    const nodes = [createProcessor().parse(body)];
    while (nodes.length) {
      const node = nodes.pop();
      if (['mdxjsEsm', 'mdxFlowExpression', 'mdxTextExpression', 'mdxJsxExpressionAttribute', 'mdxJsxAttributeValueExpression'].includes(node.type)) {
        errors.push('imports, exports, and executable expressions are not allowed');
      }
      nodes.push(...(node.children || []), ...(node.attributes || []));
      if (node.value && typeof node.value === 'object') nodes.push(node.value);
    }
  } catch {
    errors.push('invalid MDX syntax');
  }
  if (/<\s*(script|style|object|embed|form|input|link|meta|base)\b/i.test(text)) errors.push('script, style, object, embed, form, and similar tags are not allowed');
  if (/\son[a-z]+\s*=/i.test(text)) errors.push('inline event handlers (onClick, onLoad, ...) are not allowed');
  if (/javascript:/i.test(text) || /(\]\(|\]:|=)\s*["']?\s*(vbscript|data):/i.test(text)) errors.push('javascript:, vbscript:, and data: URLs are not allowed');
  if (/http:\/\//.test(text)) errors.push('http:// URLs are not allowed; use https');

  for (const tag of text.matchAll(/<\s*\/?\s*([A-Za-z][\w.-]*)/g)) {
    if (!ALLOWED_TAGS.has(tag[1])) errors.push(`tag <${tag[1]}> is not allowed; allowed: ${[...ALLOWED_TAGS].join(', ')}`);
  }

  for (const iframe of text.matchAll(/<iframe\b[^>]*>/gi)) {
    const src = iframe[0].match(/\bsrc\s*=\s*["']([^"']+)["']/i);
    if (!src || !YOUTUBE_EMBED.test(src[1])) errors.push(`iframe src must be a YouTube embed URL: ${src ? src[1] : '(missing src)'}`);
  }

  const imageUrls = [];
  for (const md of text.matchAll(/!\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)) imageUrls.push(md[1]);
  for (const img of text.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) imageUrls.push(img[1]);
  for (const url of imageUrls) {
    if (url.startsWith('https://')) continue;
    const localPrefix = `/static/showcase/${slug}/`;
    if (url.startsWith(localPrefix)) {
      const onDisk = path.join('static', 'showcase', slug, url.slice(localPrefix.length));
      if (!fs.existsSync(onDisk)) errors.push(`image not found in repo: ${url}`);
      continue;
    }
    errors.push(`image must be an https URL or live under ${localPrefix}: ${url}`);
  }

  if (text.trim().length < 300) errors.push('body is too short; describe the project and how it uses the Perplexity API');

  return [...new Set(errors)];
}

async function main() {
  const args = process.argv.slice(2);
  const files = args.length ? args : await glob('docs/showcase/*.mdx');
  const staticErrors = validateStatic();
  for (const e of staticErrors) console.error(`❌ ${e}`);
  if (staticErrors.length) process.exitCode = 1;
  if (files.length === 0) { console.log('No showcase files to validate.'); return; }

  let failed = 0;
  for (const file of files.sort()) {
    const errors = validateFile(file);
    if (errors.length) {
      failed += 1;
      console.error(`\n❌ ${file}`);
      for (const e of errors) console.error(`   - ${e}`);
    } else {
      console.log(`✅ ${file}`);
    }
  }
  if (failed) {
    console.error(`\n${failed} of ${files.length} showcase file(s) failed validation. See CONTRIBUTING.md for the template.`);
    process.exit(1);
  }
  console.log(`\n🎉 ${files.length} showcase file(s) valid.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
