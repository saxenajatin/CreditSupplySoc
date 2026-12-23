// Vercel serverless function: the whole NestJS API (apps/api) behind /api/*. Routing lives in vercel.json.
module.exports = require('../apps/api/dist/serverless.js').default;
