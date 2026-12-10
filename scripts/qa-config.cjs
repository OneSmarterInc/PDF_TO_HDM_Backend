const path=require('node:path');
const dotenv = require('dotenv');
const fs = require('node:fs');
const alternateConfig=process.argv.includes('--ovis')&&process.env.CLARITY_QA_CONFIG;
const result=dotenv.config({path:alternateConfig||path.resolve(__dirname,'../.env.qa'),override:true,quiet:true});
if(result.error)throw Error('QA configuration missing. Create an isolated .env.qa; never run infrastructure tests against live data.');
// Prevent the portal and worker from loading the main portal's API settings into QA.
for (const name of ['OCR_AI_API_KEY','OCR_AI_ENDPOINT','OCR_AI_MODEL']) {
  process.env[name]=result.parsed[name] ?? '';
}
const url=new URL(process.env.DATABASE_URL);
const qaPort=alternateConfig ? Number(process.env.PORT) : 4318;
const qaOrigin = 'http://127.0.0.1:'+qaPort;
const loopback = new Set(['127.0.0.1', 'localhost', '[::1]']);
if (!Number.isInteger(qaPort) || qaPort<1024 || qaPort>65533 ||
    !loopback.has(url.hostname) || !/^\/(clarity_portal|[a-z0-9_]+_qa)$/.test(url.pathname)
    || process.env.APP_ORIGIN !== qaOrigin || (process.env.TEST_URL && process.env.TEST_URL !== qaOrigin)) {
 throw Error('Refusing tests: use an isolated local database and matching loopback QA portal.');
}

const livePath = path.resolve(__dirname, '../.env');
const live = fs.existsSync(livePath) ? dotenv.parse(fs.readFileSync(livePath)).DATABASE_URL : null;
const migration = process.env.MIGRATION_DATABASE_URL;
const databasePort = value => value.port || '5432';
if (!live && url.pathname === '/clarity_portal') {
 throw Error('Refusing tests: use a database ending in _qa when a separate local app database cannot be verified.');
}
if (live) {
 const target = new URL(live);
 if (loopback.has(target.hostname) && databasePort(target) === databasePort(url) && target.pathname === url.pathname) {
  throw Error('Refusing tests: the QA database matches the local application database.');
 }
}
if (migration) {
 const target = new URL(migration);
 if (!loopback.has(target.hostname) || databasePort(target) !== databasePort(url) || target.pathname !== url.pathname) {
  throw Error('Refusing tests: QA migration credentials must reference the QA database.');
 }
}
