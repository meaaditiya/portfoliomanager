const Visitor = require('../../models/Visitor');
const VisitorDailyStat = require('../../models/visitorDailyStat');

const dayKey = (date) => date.toISOString().slice(0, 10);

const startOfUtcDay = (offsetDays) => {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date;
};

const rollupDay = async (from, to) => {
  const [facets] = await Visitor.aggregate([
    { $match: { firstVisit: { $gte: from, $lt: to } } },
    {
      $facet: {
        total: [{ $count: 'count' }],
        ips: [{ $group: { _id: '$ipAddress' } }, { $count: 'count' }],
        countries: [
          { $group: { _id: '$country', count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $limit: 10 }
        ],
        pages: [
          { $group: { _id: '$page', count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $limit: 10 }
        ]
      }
    }
  ]);

  return {
    totalVisitors: facets.total[0] ? facets.total[0].count : 0,
    uniqueIps: facets.ips[0] ? facets.ips[0].count : 0,
    countries: facets.countries.map((entry) => ({ country: entry._id || 'Unknown', count: entry.count })),
    pages: facets.pages.map((entry) => ({ page: entry._id || '/', count: entry.count }))
  };
};

module.exports = {
  key: 'visitor-stats-rollup',
  name: 'Visitor daily stats rollup',
  description: 'Saves per-day visitor totals, countries and top pages before live visitor records expire after 24 hours.',
  defaultCron: '5 * * * *',
  timeoutMs: 5 * 60 * 1000,
  handler: async (ctx) => {
    const days = [
      { from: startOfUtcDay(-1), to: startOfUtcDay(0) },
      { from: startOfUtcDay(0), to: startOfUtcDay(1) }
    ];
    const written = [];

    for (const day of days) {
      ctx.throwIfAborted();
      const key = dayKey(day.from);
      const stats = await rollupDay(day.from, day.to);
      const existing = await VisitorDailyStat.findOne({ date: key }).lean();

      if (existing && existing.totalVisitors > stats.totalVisitors) {
        ctx.log('info', `${key}: kept stored total ${existing.totalVisitors} (live records already expired)`);
        continue;
      }

      await VisitorDailyStat.updateOne({ date: key }, { $set: { ...stats, updatedAt: new Date() } }, { upsert: true });
      ctx.count({ processed: 1, succeeded: 1 });
      written.push({ date: key, totalVisitors: stats.totalVisitors });
      ctx.log('info', `${key}: ${stats.totalVisitors} visitors, ${stats.uniqueIps} unique IPs`);
    }

    return { days: written };
  }
};
