import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walkFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'data'].includes(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

// Construct forbidden legacy/personal patterns via char codes so this test file itself stays clean.
const FORBIDDEN_PATTERNS = [
  {
    label: 'legacy_persona_cn',
    // Block legacy persona single chars while allowing ordinary Chinese words containing the 3rd char (概念/观念/信念/念头/纪念/理念)
    re: new RegExp('[\u59ec\u67a2\u66dc]|(?<![\u6982\u89c2\u4fe1\u7eaa\u7406\u6000\u60f3\u6267])\u5ff5(?![\u5934])'),
  },
  { label: 'legacy_brand_cn', re: new RegExp('\u543e\u5bb6') },
  { label: 'legacy_brand_en', re: new RegExp('wujia', 'i') },
  { label: 'personal_home_path', re: new RegExp('Users[\\\\/]mwu' + '62665', 'i') },
  { label: 'personal_tailscale_ip', re: new RegExp('100\\.11[89]\\.\\d+\\.\\d+') },
  { label: 'personal_drive_path', re: new RegExp('\u6211\u7684\u4e91\u7aef\u786c\u76d8') },
  { label: 'hardcoded_api_key', re: /sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{20,}/ },
];

test('open-source repository contains zero personal info, zero legacy personas, and zero secrets', () => {
  const files = walkFiles(ROOT);
  const violations = [];

  for (const f of files) {
    const rel = path.relative(ROOT, f).replace(/\\/g, '/');
    if (rel === 'test/privacy-audit.test.mjs') continue;
    const text = fs.readFileSync(f, 'utf8');
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.re.test(text)) {
        violations.push(`${rel} matched ${rule.label}`);
      }
    }
  }

  assert.deepEqual(violations, []);
});
