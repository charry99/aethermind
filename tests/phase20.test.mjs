import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

test('phase20 sale page is premium and truthful', () => {
  const html = read('public/sale/index.html');
  for (const needle of ['Make an offer', '$0', 'no claimed users', 'PASS WITH FINDINGS',
    'fixture-tested', 'Not production-ready', 'Escrow', '@alexagent987', 'alexagent690@gmail.com',
    'Phase 18', 'not yet deployed', 'SIM-USD', 'No mainnet'.toLowerCase()]) {
    assert.ok(html.toLowerCase().includes(needle.toLowerCase()), 'missing: ' + needle);
  }
  assert.ok(!/asking price:?\s*\$[\d,]/i.test(html), 'no invented asking price');
  assert.ok(!/\b\d[\d,]*\s+(users|customers)\b/i.test(html.replace('no claimed users', '')), 'no invented users');
  assert.ok(!/guaranteed (revenue|return|sale)/i.test(html), 'no guaranteed returns');
  assert.ok(!/<script(?![^>]*src=)/.test(html), 'no inline script, CSP safe');
  assert.ok(fs.existsSync(path.join(root, 'public/sale/sale.css')));
  assert.ok(fs.existsSync(path.join(root, 'public/sale/sale.js')));
});

test('phase20 buyer pack docs complete and honest', () => {
  const files = ['README.md', '01-one-pager.md', '02-feature-catalog.md', '03-security-summary.md',
    '04-architecture.md', '05-demo-script-storyboard.md', '06-valuation-research.md',
    '07-due-diligence-checklist.md', '08-transfer-handover-plan.md', '09-listing-copy-drafts.md',
    'gallery/GALLERY.md', 'build-deck.py'];
  for (const f of files) assert.ok(fs.existsSync(path.join(root, 'buyer-pack', f)), 'missing ' + f);
  const all = files.filter(f => f.endsWith('.md')).map(f => read('buyer-pack/' + f)).join('\n');
  for (const needle of ['$0 revenue', 'make an offer', 'escrow', 'fixture', 'PASS WITH FINDINGS']) {
    assert.ok(all.toLowerCase().includes(needle.toLowerCase()), 'pack missing: ' + needle);
  }
  assert.ok(!/asking price:?\s*\$[\d,]/i.test(all), 'no invented asking price in pack');
  const gallery = fs.readdirSync(path.join(root, 'buyer-pack/gallery')).filter(f => f.endsWith('.png'));
  assert.ok(gallery.length >= 10, 'gallery has 10+ screenshots');
});

test('phase20 in-app sale section links buyer page', () => {
  assert.ok(read('public/index.html').includes('href="/sale/"'));
});
