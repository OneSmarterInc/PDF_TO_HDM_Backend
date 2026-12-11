import {setTimeout as delay} from 'node:timers/promises';

const maximumRetryDelay = 60_000;
const maximumConsecutiveFailures = 6;

async function retryHint(response) {
  const header = response.headers.get('retry-after');
  const headerMs = !header ? 0 : /^\d+$/.test(header) ? Number(header)*1000 : Date.parse(header)-Date.now();
  const payload = await response.json().catch(() => null);
  const details = Array.isArray(payload?.error?.details) ? payload.error.details : [];
  const retry = details.find(detail=>detail?.['@type']==='type.googleapis.com/google.rpc.RetryInfo');
  const seconds = /^(\d+(?:\.\d+)?)s$/.exec(retry?.retryDelay||'');
  const dailyQuota = details.some(detail=>detail?.['@type']==='type.googleapis.com/google.rpc.QuotaFailure' &&
    Array.isArray(detail.violations) && detail.violations.some(violation=>
      /per[_ -]?day|daily/i.test(String(violation?.quotaId||'')+' '+String(violation?.quotaMetric||''))));
  return {waitMs:Math.max(0,headerMs||0,seconds?Number(seconds[1])*1000:0),dailyQuota};
}

// A worker paces Gemini across documents because distinct keys can share a quota.
// A document's exhausted quota or credentials do not disable another user's reader.
export function createGeminiPacing(minIntervalMs) {
  let nextStart = 0;
  return function createDocumentPolicy() {
    let consecutiveFailures = 0;
    let retryAt = 0;
    let stoppedError;
    return {
      get blockedError() {return stoppedError;},
      async wait(signal) {
        for (;;) {
          signal.throwIfAborted();
          if (stoppedError) return stoppedError;
          const now = performance.now();
          const remaining = Math.max(nextStart,retryAt)-now;
          if (remaining<=0) {
            nextStart=now+minIntervalMs;
            return null;
          }
          await delay(Math.ceil(remaining),undefined,{signal});
        }
      },
      success() {consecutiveFailures=0;},
      async failure(response, attempt) {
        const status=response.status;
        if ([401,403,404].includes(status)) stoppedError='http_'+status;
        if (status!==429 && status!==503) return false;
        const {waitMs,dailyQuota}=await retryHint(response);
        if (dailyQuota || waitMs>maximumRetryDelay || ++consecutiveFailures>=maximumConsecutiveFailures) {
          stoppedError='http_'+status;
          return false;
        }
        const backoff=(status===429?Math.max(2000,minIntervalMs):500)*2**attempt;
        const fallbackDelay=Math.min(maximumRetryDelay,backoff+Math.random()*backoff/2);
        retryAt=Math.max(retryAt,performance.now()+Math.max(waitMs,fallbackDelay));
        if (status===429) nextStart=Math.max(nextStart,retryAt);
        return true;
      },
    };
  };
}
