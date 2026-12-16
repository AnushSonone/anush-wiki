/**
 * Agent-facing copies of the wiki, generated from `src/*.html` into `public/`:
 *
 *   /index.md, /blog.md, /blog/<slug>.md   markdown version of each page
 *   /llms-full.txt                         llms.txt plus every page, one file
 *   /feed.xml                              rss 2.0 feed of the blog posts
 *
 * Runs after `sync-wiki-public.mjs` (see `npm run sync-wiki`). Output is build
 * output: `public/` is gitignored, so edit the html in `src/`, never these files.
 * No dependencies on purpose: the html here is hand-kept and well formed, so a
 * small tolerant parser is enough.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(fileURLToPath(new URL('..', import.meta.url)));
const srcDir = path.join(root, 'src');
const outDir = path.join(root, 'public');
const SITE = 'https://anush.wiki';

const VOID = new Set(['meta', 'link', 'img', 'br', 'hr', 'input', 'source', 'wbr']);
const SKIP_TAGS = new Set(['script', 'style', 'nav', 'iframe', 'noscript', 'button', 'head']);
const BLOCK = new Set([
  'h1', 'h2', 'h3', 'h4', 'p', 'div', 'section', 'article', 'main', 'figure', 'figcaption',
  'blockquote', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'pre', 'svg', 'header', 'footer',
]);
/** Sections that only work in a browser; replaced by one line pointing at the page. */
const INTERACTIVE_IDS = new Set(['raft-lab', 'faultline-demo-root']);

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', mdash: '—', ndash: '–', hellip: '…', rarr: '→', larr: '←', times: '×' };
function decode(s) {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function parse(html) {
  const rootNode = { tag: '#root', attrs: {}, children: [] };
  const stack = [rootNode];
  const re = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-zA-Z][a-zA-Z0-9]*)\s*>|<([a-zA-Z][a-zA-Z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/gi;
  let m;
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[1]) {
      const name = m[1].toLowerCase();
      const at = stack.map((n) => n.tag).lastIndexOf(name);
      if (at > 0) stack.length = at;
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const attrs = {};
      for (const a of m[3].matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
        attrs[a[1].toLowerCase()] = decode(a[2] ?? a[3] ?? a[4] ?? '');
      }
      const node = { tag, attrs, children: [] };
      top.children.push(node);
      if (!VOID.has(tag) && !/\/\s*$/.test(m[3])) stack.push(node);
    } else if (m[4]) {
      top.children.push({ text: m[4] });
    }
  }
  return rootNode;
}

function find(node, pred) {
  if (node.text !== undefined) return null;
  if (pred(node)) return node;
  for (const c of node.children) {
    const hit = find(c, pred);
    if (hit) return hit;
  }
  return null;
}

const hasClass = (n, c) => (n.attrs.class || '').split(/\s+/).includes(c);
const skipped = (n) =>
  SKIP_TAGS.has(n.tag) || n.attrs['aria-hidden'] === 'true' || hasClass(n, 'skip-link') || hasClass(n, 'site-chrome');
const squash = (s) => s.replace(/\s+/g, ' ').replace(/([*)`]) ([,.;:!?])(?=\s|$)/g, '$1$2').trim();
const rawText = (n) => (n.text !== undefined ? decode(n.text) : n.children.map(rawText).join(''));

function diagram(svg) {
  const title = find(svg, (n) => n.tag === 'title');
  const desc = find(svg, (n) => n.tag === 'desc');
  const parts = [title, desc].filter(Boolean).map((n) => squash(rawText(n))).filter(Boolean);
  return parts.length ? `[diagram: ${parts.join('. ')}]` : '';
}

function inline(node, base) {
  if (node.text !== undefined) return decode(node.text);
  if (skipped(node)) return '';
  const kids = () => node.children.map((c) => inline(c, base)).join('');
  switch (node.tag) {
    case 'a': {
      const text = squash(kids()) || node.attrs['aria-label'] || '';
      const href = node.attrs.href;
      if (!href || !text) return text;
      if (href.startsWith('mailto:')) return text.includes('@') ? text : `${text} (${href.slice(7)})`;
      return `[${text}](${new URL(href, base).href})`;
    }
    case 'strong':
    case 'b': {
      const t = squash(kids());
      return t ? `**${t}**` : '';
    }
    case 'em':
    case 'i': {
      const t = squash(kids());
      return t ? `*${t}*` : '';
    }
    case 'code':
      return '`' + squash(rawText(node)) + '`';
    case 'img':
      return `![${node.attrs.alt || ''}](${new URL(node.attrs.src, base).href})`;
    case 'br':
      return ' ';
    case 'svg':
      return diagram(node);
    default: {
      // A row built only from sibling boxes (school, degree, date) has no punctuation of its own.
      const boxes = node.children.filter((c) => c.text === undefined && !skipped(c));
      const looseText = node.children.some((c) => c.text !== undefined && c.text.trim());
      if ((node.tag === 'li' || node.tag === 'div') && boxes.length > 1 && !looseText) {
        return boxes.map((c) => squash(inline(c, base))).filter(Boolean).join(' · ') + ' ';
      }
      return kids() + (BLOCK.has(node.tag) ? ' ' : '');
    }
  }
}

function blocks(node, base, out) {
  if (node.text !== undefined) {
    const t = squash(decode(node.text));
    if (t) out.push(t);
    return;
  }
  if (skipped(node)) return;
  if (INTERACTIVE_IDS.has(node.attrs.id)) {
    out.push(`[interactive: ${node.attrs['aria-label'] || 'live demo'}. it runs in a browser at ${base}]`);
    return;
  }
  const t = node.tag;
  if (/^h[1-6]$/.test(t)) {
    const text = squash(inline(node, base).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'));
    if (text) out.push('#'.repeat(Number(t[1])) + ' ' + text);
  } else if (t === 'p' || t === 'figcaption' || t === 'dt' || t === 'dd') {
    const text = squash(inline(node, base));
    if (text) out.push(t === 'dt' ? `**${text}**` : text);
  } else if (t === 'ul' || t === 'ol') {
    const items = node.children.filter((c) => c.tag === 'li');
    const lines = items.map((li, i) => `${t === 'ol' ? `${i + 1}.` : '-'} ${squash(inline(li, base))}`);
    if (lines.length) out.push(lines.join('\n'));
  } else if (t === 'table') {
    const rows = [];
    (function walk(n) {
      if (n.text !== undefined) return;
      if (n.tag === 'tr') {
        rows.push(n.children.filter((c) => c.tag === 'th' || c.tag === 'td').map((c) => squash(inline(c, base)).replace(/\|/g, '\\|')));
      } else n.children.forEach(walk);
    })(node);
    if (rows.length) {
      const width = Math.max(...rows.map((r) => r.length));
      const line = (r) => '| ' + Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ') + ' |';
      out.push([line(rows[0]), line(Array(width).fill('---')), ...rows.slice(1).map(line)].join('\n'));
    }
  } else if (t === 'pre') {
    out.push('```\n' + rawText(node).replace(/^\n+|\s+$/g, '') + '\n```');
  } else if (t === 'blockquote') {
    const inner = [];
    node.children.forEach((c) => blocks(c, base, inner));
    if (inner.length) out.push(inner.join('\n\n').split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n'));
  } else if (t === 'svg') {
    const d = diagram(node);
    if (d) out.push(d);
  } else if (node.children.some((c) => c.tag && BLOCK.has(c.tag) && !skipped(c))) {
    // Container: keep block children as blocks, and fold runs of loose inline children into paragraphs.
    let run = [];
    const flush = () => {
      const text = squash(run.map((c) => inline(c, base)).join(''));
      if (text) out.push(text);
      run = [];
    };
    for (const c of node.children) {
      if (c.tag && BLOCK.has(c.tag)) {
        flush();
        blocks(c, base, out);
      } else run.push(c);
    }
    flush();
  } else {
    const text = squash(inline(node, base));
    if (text) out.push(text);
  }
}

function metaContent(doc, key) {
  const n = find(doc, (x) => x.tag === 'meta' && (x.attrs.name === key || x.attrs.property === key));
  return n ? n.attrs.content : '';
}

/** `index.html` → `/`, `blog/index.html` → `/blog`, `blog/raft.html` → `/blog/raft`. */
function routeFor(rel) {
  const clean = rel.replace(/\\/g, '/').replace(/\.html$/, '');
  if (clean === 'index') return '/';
  return '/' + clean.replace(/\/index$/, '');
}

function listHtml(dir, rel = '') {
  const out = [];
  for (const ent of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = path.posix.join(rel, ent.name);
    // `*-demo/` folders are embedded app bundles, not wiki pages.
    if (ent.isDirectory() && !ent.name.endsWith('-demo')) out.push(...listHtml(dir, r));
    else if (ent.isFile() && ent.name.endsWith('.html')) out.push(r);
  }
  return out;
}

const pages = listHtml(srcDir).map((rel) => {
  const doc = parse(fs.readFileSync(path.join(srcDir, rel), 'utf8'));
  const route = routeFor(rel);
  const url = SITE + route;
  const main = find(doc, (n) => n.tag === 'main') || doc;
  const out = [];
  blocks(main, url, out);
  const titleNode = find(doc, (n) => n.tag === 'title');
  const page = {
    route,
    url,
    mdPath: route === '/' ? '/index.md' : `${route}.md`,
    title: titleNode ? squash(rawText(titleNode)) : route,
    description: metaContent(doc, 'description'),
    published: metaContent(doc, 'article:published_time'),
    updated: metaContent(doc, 'article:modified_time'),
  };
  const front = ['---', `title: ${JSON.stringify(page.title)}`, `url: ${url}`];
  if (page.description) front.push(`description: ${JSON.stringify(page.description)}`);
  if (page.published) front.push(`published: ${page.published}`);
  if (page.updated) front.push(`updated: ${page.updated}`);
  front.push('---');
  page.markdown = front.join('\n') + '\n\n' + out.join('\n\n') + '\n';
  return page;
});

// Home first, then the hub, then posts newest first.
const order = (p) => (p.route === '/' ? '0' : p.route === '/blog' ? '1' : '2' + (99999999 - Number((p.published || '0').replace(/-/g, ''))));
pages.sort((a, b) => order(a).localeCompare(order(b)));

for (const p of pages) {
  const dest = path.join(outDir, p.mdPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, p.markdown);
}

const llms = fs.readFileSync(path.join(srcDir, 'llms.txt'), 'utf8').replace(/\r\n/g, '\n').trimEnd();
fs.writeFileSync(
  path.join(outDir, 'llms-full.txt'),
  llms + '\n\n' + pages.map((p) => `\n<!-- ${p.url} -->\n\n${p.markdown}`).join('\n'),
);

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const posts = pages.filter((p) => p.published);
const rfc822 = (d) => new Date(d + 'T12:00:00Z').toUTCString();
const feed = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>anush sonone</title>
    <link>${SITE}/blog</link>
    <atom:link href="${SITE}/feed.xml" rel="self" type="application/rss+xml"/>
    <description>writing and project notes by anush sonone.</description>
    <language>en</language>
${posts
  .map(
    (p) => `    <item>
      <title>${xml(p.title.replace(/\s+[-—]\s+anush sonone$/, ''))}</title>
      <link>${p.url}</link>
      <guid isPermaLink="true">${p.url}</guid>
      <pubDate>${rfc822(p.published)}</pubDate>
      <description>${xml(p.description)}</description>
    </item>`,
  )
  .join('\n')}
  </channel>
</rss>
`;
fs.writeFileSync(path.join(outDir, 'feed.xml'), feed);

console.warn(`build-agent-files: ${pages.length} markdown pages, llms-full.txt, feed.xml → public/`);
