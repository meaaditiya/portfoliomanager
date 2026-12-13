const nodeCron = require('node-cron');

const RANGES = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7]
];

const parseField = (field, range, isDayOfWeek) => {
  const [min, max] = range;
  const values = new Set();

  for (const part of field.split(',')) {
    if (!part) return null;
    const [rangePart, stepPart] = part.split('/');
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) return null;

    let start;
    let end;
    if (rangePart === '*') {
      start = min;
      end = max;
    } else if (rangePart.includes('-')) {
      const pieces = rangePart.split('-');
      if (pieces.length !== 2) return null;
      start = Number(pieces[0]);
      end = Number(pieces[1]);
    } else {
      start = Number(rangePart);
      end = stepPart === undefined ? start : max;
    }

    if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
    if (start < min || end > max || start > end) return null;

    for (let value = start; value <= end; value += step) {
      values.add(isDayOfWeek && value === 7 ? 0 : value);
    }
  }

  return values;
};

const parse = (expression) => {
  if (typeof expression !== 'string') return null;
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;

  const parsed = fields.map((field, index) => parseField(field, RANGES[index], index === 4));
  if (parsed.some((entry) => entry === null || entry.size === 0)) return null;

  return {
    minute: parsed[0],
    hour: parsed[1],
    dayOfMonth: parsed[2],
    month: parsed[3],
    dayOfWeek: parsed[4],
    dayOfMonthRestricted: fields[2] !== '*',
    dayOfWeekRestricted: fields[4] !== '*'
  };
};

const validate = (expression) => {
  if (!parse(expression)) return false;
  try {
    return nodeCron.validate(expression.trim());
  } catch (error) {
    return false;
  }
};

const dayMatches = (parsed, date) => {
  const dom = parsed.dayOfMonth.has(date.getDate());
  const dow = parsed.dayOfWeek.has(date.getDay());
  if (parsed.dayOfMonthRestricted && parsed.dayOfWeekRestricted) return dom || dow;
  return dom && dow;
};

const nextRun = (expression, from = new Date()) => {
  const parsed = parse(expression);
  if (!parsed) return null;

  const cursor = new Date(from.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);

  const limit = from.getTime() + 5 * 366 * 24 * 60 * 60 * 1000;

  while (cursor.getTime() <= limit) {
    if (!parsed.month.has(cursor.getMonth() + 1)) {
      cursor.setMonth(cursor.getMonth() + 1, 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    if (!dayMatches(parsed, cursor)) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    if (!parsed.hour.has(cursor.getHours())) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!parsed.minute.has(cursor.getMinutes())) {
      cursor.setMinutes(cursor.getMinutes() + 1, 0, 0);
      continue;
    }
    return new Date(cursor.getTime());
  }

  return null;
};

module.exports = { parse, validate, nextRun };
