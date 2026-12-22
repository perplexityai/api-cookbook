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

// Strips quotes only when one pair of the same quote wraps the whole value,
// then undoes that style's YAML escape. Any other value stays as written.
function unquote(value) {
  if (/^"(?:[^"\\]|\\.)*"$/.test(value)) return value.slice(1, -1).replace(/\\(["\\])/g, '$1');
  if (/^'(?:[^']|'')*'$/.test(value)) return value.slice(1, -1).replace(/''/g, "'");
  return value;
}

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
      // An item is one quoted value, which may hold a comma, or the text up to the next comma.
      const items = value.slice(1, -1).match(/\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s*(?=,|$)|[^,]+/g) ?? [];
      value = items.map((s) => unquote(s.trim())).filter(Boolean);
    } else {
      value = unquote(value);
    }
    fm[key] = value;
  }
  return { fm, body: src.slice(m[0].length) };
}

const FRAME_ATTRIBUTES = new Set(['src', 'title', 'width', 'height', 'frameborder', 'allow', 'allowfullscreen', 'loading', 'referrerpolicy']);

function checkBody(body, slug, errors, offsets) {
  const prefix = '/static/showcase/' + slug + '/';
  const root = path.resolve('static', 'showcase', slug);
  function checkUrl(node, url, image = false) {
    if (typeof url !== 'string' || /[\s\\\x00-\x1f]/.test(url)) {
      errors.push('expected a URL without whitespace or backslashes');
      return;
    }
    if ((/^https:\/\/[^/?#]+/.test(url) && URL.canParse(url)) || (!image && url.startsWith('#'))) return;
    if (!url.startsWith(prefix)) {
      errors.push('use HTTPS, a page anchor or a project image; javascript:, vbscript:, and data: URLs are not allowed');
      return;
    }
    const relative = url.slice(prefix.length);
    const file = path.resolve(root, relative);
    if (!file.startsWith(root + path.sep) || relative.split('/').includes('..') ||
        !/^[\w./-]+$/.test(relative) || !IMAGE_FILE.test(file) ||
        !fs.existsSync(file) || !fs.lstatSync(file).isFile()) {
      errors.push('expected a local image inside ' + prefix);
      return;
    }
    const start = node.position.start.offset;
    const source = body.slice(start, node.position.end.offset);
    const index = source.indexOf(url);
    if (index < 0 || index !== source.lastIndexOf(url)) errors.push('use a literal, unambiguous local image path');
    else offsets.push(start + index);
  }

  let length = body.trim().length;
  const nodes = [createProcessor().parse(body)];
  while (nodes.length) {
    const node = nodes.pop();
    if (node.type === 'code' || node.type === 'inlineCode') {
      length -= node.position.end.offset - node.position.start.offset;
    }
    if (['mdxjsEsm', 'mdxFlowExpression', 'mdxTextExpression'].includes(node.type)) {
      errors.push('imports, exports, and executable expressions are not allowed');
    }
    if (['link', 'definition', 'image'].includes(node.type)) checkUrl(node, node.url, node.type === 'image');
    if (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') {
      if (!ALLOWED_TAGS.has(node.name)) errors.push('tag not allowed: ' + node.name);
      const frame = node.name === 'iframe';
      const seen = new Set();
      for (const attribute of node.attributes) {
        const { type, name, value } = attribute;
        if (type !== 'mdxJsxAttribute' || (value !== null && typeof value !== 'string')) {
          errors.push('executable expressions are not allowed');
          continue;
        }
        if (seen.has(name) || /^(on|srcdoc$|dangerouslySetInnerHTML$|srcset$)/i.test(name) ||
            (frame && !FRAME_ATTRIBUTES.has(name.toLowerCase()))) errors.push('attribute not allowed: ' + name);
        seen.add(name);
        if (frame && name === 'src') {
          if (!YOUTUBE_EMBED.test(value)) errors.push('iframe src must be a YouTube embed URL');
        } else if (/^(href|src|poster)$/i.test(name)) {
          checkUrl(attribute, value, name !== 'href');
        }
      }
      if ((frame || node.name === 'img') && !seen.has('src')) errors.push('missing src');
    }
    nodes.push(...(node.children || []));
  }
  if (length < 300) errors.push('body is too short; describe the project and how it uses the Perplexity API');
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

export function validateFile(file, offsets = []) {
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

  try {
    checkBody(body, slug, errors, offsets);
  } catch {
    errors.push('invalid MDX syntax');
  }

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
