const path=require('node:path');
const dotenv = require('dotenv');
const fs = require('node:fs');
const result=dotenv.config({path:path.resolve(__dirname,'../.env.qa'),override:true,quiet:true});
if(result.error)throw Error('QA configuration missing. Create an isolated .env.qa; never run infrastructure tests against live data.');
const url=new URL(process.env.DATABASE_URL);
const qaOrigin = 'http://127.0.0.1:4318';
const loopback = new Set(['127.0.0.1', 'localhost', '[::1]']);
if (!loopback.has(url.hostname) || !/^\/(clarity_portal|[a-z0-9_]+_qa)$/.test(url.pathname)
    || process.env.APP_ORIGIN !== qaOrigin || (process.env.TEST_URL && process.env.TEST_URL !== qaOrigin)) {
 throw Error('Refusing tests: use the isolated local database and QA portal on port 4318.');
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
