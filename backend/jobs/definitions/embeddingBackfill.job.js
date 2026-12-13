const Blog = require('../../models/blog');
const { batchGenerateEmbeddings } = require('../../services/embeddingService');

const SLICE_SIZE = 5;
const MAX_PER_RUN = 40;

module.exports = {
  key: 'embedding-backfill',
  name: 'Blog embedding backfill',
  description: 'Generates search embeddings for published blogs that do not have one yet.',
  defaultCron: '30 2 * * *',
  timeoutMs: 20 * 60 * 1000,
  handler: async (ctx) => {
    const blogs = await Blog.find({
      status: 'published',
      $or: [{ embedding: { $exists: false } }, { embedding: null }, { embedding: { $size: 0 } }]
    })
      .select('+embedding')
      .sort({ publishedAt: -1 })
      .limit(MAX_PER_RUN);

    ctx.log('info', `${blogs.length} published blog(s) without an embedding`);

    let succeeded = 0;
    let failed = 0;

    for (let index = 0; index < blogs.length; index += SLICE_SIZE) {
      ctx.throwIfAborted();
      const results = await batchGenerateEmbeddings(blogs.slice(index, index + SLICE_SIZE));

      for (const result of results) {
        if (result.success) {
          succeeded += 1;
          ctx.count({ processed: 1, succeeded: 1 });
        } else {
          failed += 1;
          ctx.count({ processed: 1, failed: 1 });
          ctx.log('error', `${result.title || result.blogId}: ${result.error}`);
        }
      }

      await ctx.sleep(1000);
    }

    ctx.log('info', `Embedded ${succeeded} blog(s), ${failed} failed`);
    return { succeeded, failed };
  }
};
