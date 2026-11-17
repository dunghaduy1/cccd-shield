import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createThreadsClient } from './threads-api.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATE_PATH = path.join(__dirname, 'data', 'state.json');
const CATALOG_PATH = path.join(__dirname, 'data', 'affiliate-catalog.json');

function readJson(filePath, fallback = {}) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    return fallback;
  }
}

function writeJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

export function loadCatalog() {
  const data = readJson(CATALOG_PATH, { products: {} });
  return data.products || {};
}

export function matchProductByQuery(text, catalog) {
  const norm = String(text || '').toLowerCase();
  for (const [id, prod] of Object.entries(catalog)) {
    if (prod.keywords && Array.isArray(prod.keywords)) {
      for (const kw of prod.keywords) {
        if (norm.includes(kw.toLowerCase())) {
          return prod;
        }
      }
    }
  }
  return null;
}

export function generateSeedComment(product, customText = '') {
  if (customText) return customText;
  const templates = product.templates || [];
  if (templates.length > 0) {
    const idx = Math.floor(Math.random() * templates.length);
    return templates[idx];
  }
  return `Mình dùng món này thấy rất êm và tiện, gửi mom tham khảo nè: ${product.url}`;
}

export async function dropLinkSeed({
  postId,
  productId,
  customText = '',
  dryRun = true,
  statePath = STATE_PATH,
  client = createThreadsClient(),
}) {
  const state = readJson(statePath, {});
  const token = state?.auth?.access_token || process.env.INIT_THREADS_TOKEN;
  const userId = state?.auth?.user_id || process.env.THREADS_USER_ID;

  if (!token) throw new Error('Missing Threads access token');
  if (!userId) throw new Error('Missing Threads user ID');

  const catalog = loadCatalog();
  const product = catalog[productId];
  if (!product) {
    throw new Error(`Product not found: "${productId}". Available: ${Object.keys(catalog).join(', ')}`);
  }

  const commentText = generateSeedComment(product, customText);

  if (dryRun) {
    return {
      status: 'dry_run',
      postId,
      product: product.name,
      url: product.url,
      commentText,
      chars: commentText.length,
      note: 'Simulated drop link (DRY RUN). Pass --commit to post for real.'
    };
  }

  // replyToComment with commentId = postId creates a top-level reply on the thread
  const res = await client.replyToComment(userId, postId, commentText, token);

  // Record history
  state.affiliate_drops = state.affiliate_drops || [];
  state.affiliate_drops.push({
    post_id: postId,
    product_id: productId,
    comment_id: res.id,
    text: commentText,
    url: product.url,
    timestamp: Math.floor(Date.now() / 1000)
  });
  writeJson(statePath, state);

  return {
    status: 'published',
    postId,
    commentId: res.id,
    product: product.name,
    text: commentText,
    url: product.url
  };
}

export async function dropLinkReply({
  commentId,
  productId,
  customText = '',
  dryRun = true,
  statePath = STATE_PATH,
  client = createThreadsClient(),
}) {
  const state = readJson(statePath, {});
  const token = state?.auth?.access_token || process.env.INIT_THREADS_TOKEN;
  const userId = state?.auth?.user_id || process.env.THREADS_USER_ID;

  if (!token) throw new Error('Missing Threads access token');
  if (!userId) throw new Error('Missing Threads user ID');

  const catalog = loadCatalog();
  const product = catalog[productId];
  if (!product) {
    throw new Error(`Product not found: "${productId}". Available: ${Object.keys(catalog).join(', ')}`);
  }

  const commentText = generateSeedComment(product, customText);

  if (dryRun) {
    return {
      status: 'dry_run',
      commentId,
      product: product.name,
      url: product.url,
      commentText,
      chars: commentText.length,
      note: 'Simulated reply (DRY RUN). Pass --commit to post for real.'
    };
  }

  const res = await client.replyToComment(userId, commentId, commentText, token);

  state.affiliate_drops = state.affiliate_drops || [];
  state.affiliate_drops.push({
    target_comment_id: commentId,
    product_id: productId,
    reply_id: res.id,
    text: commentText,
    url: product.url,
    timestamp: Math.floor(Date.now() / 1000)
  });
  writeJson(statePath, state);

  return {
    status: 'published',
    commentId,
    replyId: res.id,
    product: product.name,
    text: commentText,
    url: product.url
  };
}

export async function scanAndDrop({
  postId,
  dryRun = true,
  statePath = STATE_PATH,
  client = createThreadsClient(),
}) {
  const state = readJson(statePath, {});
  const token = state?.auth?.access_token || process.env.INIT_THREADS_TOKEN;
  const userId = state?.auth?.user_id || process.env.THREADS_USER_ID;

  if (!token) throw new Error('Missing Threads access token');
  if (!userId) throw new Error('Missing Threads user ID');

  const catalog = loadCatalog();
  const postIds = postId ? [postId] : Object.keys(state.watched_posts || {});
  if (postIds.length === 0) {
    return { status: 'no_posts', message: 'No posts to scan' };
  }

  const alreadyDroppedCommentIds = new Set(
    (state.affiliate_drops || []).map((d) => d.target_comment_id).filter(Boolean)
  );

  const candidates = [];

  for (const pid of postIds) {
    try {
      const replies = await client.getReplies(pid, token);
      for (const rep of replies) {
        if (alreadyDroppedCommentIds.has(rep.id)) continue;
        if (rep.username === '6unpp') continue; // Don't reply to self

        const matched = matchProductByQuery(rep.text, catalog);
        if (matched) {
          candidates.push({
            post_id: pid,
            comment_id: rep.id,
            author: rep.username,
            comment_text: rep.text,
            product: matched,
            suggested_reply: generateSeedComment(matched)
          });
        }
      }
    } catch (err) {
      // Ignore single post errors
    }
  }

  if (dryRun) {
    return {
      status: 'scanned_dry_run',
      candidates_count: candidates.length,
      candidates
    };
  }

  const results = [];
  for (const cand of candidates) {
    try {
      const res = await client.replyToComment(userId, cand.comment_id, cand.suggested_reply, token);
      results.push({
        status: 'published',
        commentId: cand.comment_id,
        replyId: res.id,
        product: cand.product.name
      });
      state.affiliate_drops = state.affiliate_drops || [];
      state.affiliate_drops.push({
        target_comment_id: cand.comment_id,
        product_id: cand.product.id,
        reply_id: res.id,
        text: cand.suggested_reply,
        url: cand.product.url,
        timestamp: Math.floor(Date.now() / 1000)
      });
      // Safety delay between drops: 5 seconds
      await new Promise(r => setTimeout(r, 5000));
    } catch (err) {
      results.push({
        status: 'error',
        commentId: cand.comment_id,
        error: err.message
      });
    }
  }

  writeJson(statePath, state);
  return {
    status: 'completed',
    processed: results.length,
    results
  };
}

// CLI handler
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const command = args[0] || 'help';
  const isReal = args.includes('--commit') || args.includes('--real');
  const dryRun = !isReal;

  function getArg(flag) {
    const idx = args.indexOf(flag);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : null;
  }

  const postId = getArg('--post');
  const commentId = getArg('--comment');
  const productId = getArg('--product');
  const text = getArg('--text');

  switch (command) {
    case 'list': {
      const catalog = loadCatalog();
      console.log('\n=== KHO LINK SHOPEE AFFILIATE & TOOL (@6unpp) ===\n');
      for (const [id, prod] of Object.entries(catalog)) {
        console.log(`[${id.padEnd(5)}] ${prod.name}`);
        console.log(`        Link: ${prod.url}`);
        console.log(`        Giá: ${prod.price_hint} | Từ khóa: ${prod.keywords?.slice(0, 3).join(', ')}`);
        console.log('');
      }
      break;
    }

    case 'seed': {
      if (!postId) {
        console.error('Error: Missing --post <postId>');
        process.exit(1);
      }
      if (!productId) {
        console.error('Error: Missing --product <productId>');
        process.exit(1);
      }
      try {
        const res = await dropLinkSeed({ postId, productId, customText: text, dryRun });
        console.log(JSON.stringify(res, null, 2));
      } catch (err) {
        console.error('Error:', err.message);
        process.exit(1);
      }
      break;
    }

    case 'reply': {
      if (!commentId) {
        console.error('Error: Missing --comment <commentId>');
        process.exit(1);
      }
      if (!productId) {
        console.error('Error: Missing --product <productId>');
        process.exit(1);
      }
      try {
        const res = await dropLinkReply({ commentId, productId, customText: text, dryRun });
        console.log(JSON.stringify(res, null, 2));
      } catch (err) {
        console.error('Error:', err.message);
        process.exit(1);
      }
      break;
    }

    case 'scan': {
      try {
        const res = await scanAndDrop({ postId, dryRun });
        console.log(JSON.stringify(res, null, 2));
      } catch (err) {
        console.error('Error:', err.message);
        process.exit(1);
      }
      break;
    }

    case 'stats': {
      const state = readJson(STATE_PATH, {});
      const drops = state.affiliate_drops || [];
      console.log(`\nTổng số link đã rải: ${drops.length}`);
      drops.slice(-10).forEach((d, i) => {
        console.log(`[${i + 1}] Post ${d.post_id || d.target_comment_id}: [${d.product_id}] ${d.url}`);
      });
      break;
    }

    default:
      console.log(`
Hướng dẫn sử dụng Tool Rải Link Threads (drop-link.mjs):

1. Xem danh sách link sản phẩm:
   node drop-link.mjs list

2. Rải comment mồi (Seeding) dưới bài viết của mình:
   node drop-link.mjs seed --post <POST_ID> --product m2 [--commit]
   (Thêm --text "Nội dung tùy chỉnh" nếu không muốn dùng template tự động)

3. Trả lời trực tiếp vào 1 bình luận của người xem kèm link:
   node drop-link.mjs reply --comment <COMMENT_ID> --product phao [--commit]

4. Tự động quét các comment hỏi mua / xin link và rải link phù hợp:
   node drop-link.mjs scan [--post <POST_ID>] [--commit]

5. Xem thống kê link đã rải:
   node drop-link.mjs stats

Lưu ý: Mặc định tool chạy ở chế độ DRY-RUN (an toàn). Thêm cờ --commit để gửi thật.
      `);
      break;
  }
}
