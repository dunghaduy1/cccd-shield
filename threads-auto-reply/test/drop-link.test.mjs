import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  loadCatalog,
  matchProductByQuery,
  generateSeedComment,
  dropLinkSeed,
  dropLinkReply,
  scanAndDrop
} from '../drop-link.mjs';

test('loadCatalog loads products correctly', () => {
  const catalog = loadCatalog();
  assert.ok(catalog.m2, 'm2 should exist');
  assert.ok(catalog.phao, 'phao should exist');
  assert.ok(catalog.tool, 'tool should exist');
  assert.equal(typeof catalog.m2.url, 'string');
});

test('matchProductByQuery matches keywords', () => {
  const catalog = loadCatalog();
  const match1 = matchProductByQuery('Chị ơi cho em xin link quần lót giấy với', catalog);
  assert.ok(match1);
  assert.equal(match1.id, 'm2');

  const match2 = matchProductByQuery('Mùa đông lạnh quá mua áo phao ở đâu vậy', catalog);
  assert.ok(match2);
  assert.equal(match2.id, 'phao');

  const noMatch = matchProductByQuery('Hôm nay trời đẹp quá', catalog);
  assert.equal(noMatch, null);
});

test('generateSeedComment produces text containing product url', () => {
  const catalog = loadCatalog();
  const comment = generateSeedComment(catalog.m2);
  assert.ok(comment.includes(catalog.m2.url));

  const custom = generateSeedComment(catalog.m2, 'Custom text here');
  assert.equal(custom, 'Custom text here');
});

test('dropLinkSeed runs in dry_run mode safely', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droplink-'));
  const statePath = path.join(tmpDir, 'state.json');
  fs.writeFileSync(statePath, JSON.stringify({
    auth: { access_token: 'fake_token', user_id: 'fake_user' }
  }));

  const res = await dropLinkSeed({
    postId: 'post_123',
    productId: 'm2',
    dryRun: true,
    statePath
  });

  assert.equal(res.status, 'dry_run');
  assert.equal(res.postId, 'post_123');
  assert.ok(res.commentText.includes('s.shopee.vn'));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('dropLinkReply runs in dry_run mode safely', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droplink-'));
  const statePath = path.join(tmpDir, 'state.json');
  fs.writeFileSync(statePath, JSON.stringify({
    auth: { access_token: 'fake_token', user_id: 'fake_user' }
  }));

  const res = await dropLinkReply({
    commentId: 'cmt_456',
    productId: 'phao',
    dryRun: true,
    statePath
  });

  assert.equal(res.status, 'dry_run');
  assert.equal(res.commentId, 'cmt_456');
  assert.ok(res.commentText.includes('shopee.vn'));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
