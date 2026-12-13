const mongoose = require('mongoose');

const visitorDailyStatSchema = new mongoose.Schema({
  date: { type: String, required: true, unique: true },
  totalVisitors: { type: Number, default: 0 },
  uniqueIps: { type: Number, default: 0 },
  countries: [{ _id: false, country: String, count: Number }],
  pages: [{ _id: false, page: String, count: Number }],
  updatedAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('VisitorDailyStat', visitorDailyStatSchema);
