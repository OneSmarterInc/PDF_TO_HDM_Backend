import {createExternalCropReader} from './ovis-ocr.mjs';

export const providerIds = ['openai', 'claude', 'gemini'];
export function pageFirstVerification(reader,env={}) {
  const mode=env.OCR_PAGE_FIRST;
  if(mode!==undefined&&!['0','1'].includes(mode))throw Error('OCR_PAGE_FIRST must be 0 or 1');
  return Boolean(reader?.page)&&(mode==='1'||(mode!=='0'&&reader.providerId==='gemini'));
}
export function providerConfig(id, env = {}) {
  if (!providerIds.includes(id)) return null;
  const models = {openai:env.OCR_OPENAI_MODEL || 'gpt-4.1-mini', claude:env.OCR_CLAUDE_MODEL || 'claude-sonnet-4-5', gemini:env.OCR_GEMINI_MODEL || 'gemini-3.5-flash-lite'};
  return {id, model:models[id], endpoint:new URL(id === 'openai' ? 'https://api.openai.com/v1/chat/completions' : id === 'claude' ? 'https://api.anthropic.com/v1/messages' : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(models[id])}:generateContent`)};
}

// Translate the existing crop-reader contract to each provider's native protocol.
export function providerTransport(provider, apiKey, fetchImpl = fetch) {
  return async (_endpoint, options) => {
    const original = JSON.parse(options.body);
    const content = original.messages[0].content;
    const schema = original.response_format?.json_schema?.schema;
    let body = original;
    const headers = {'content-type':'application/json'};
    if (provider.id === 'openai') headers.authorization = 'Bearer '+apiKey;
    if (provider.id === 'claude') {
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
      body = {model:provider.model, max_tokens:original.max_completion_tokens, messages:[{role:'user',content:content.map(part => part.type === 'image_url'
        ? {type:'image',source:{type:'base64',media_type:'image/png',data:part.image_url.url.split(',')[1]}} : part)}],
      ...(schema ? {system:'Return only a JSON object matching this schema, with no markdown: '+JSON.stringify(schema)} : {})};
    }
    if (provider.id === 'gemini') {
      headers['x-goog-api-key'] = apiKey;
      body = {contents:[{role:'user',parts:content.map(part => part.type === 'image_url'
        ? {inlineData:{mimeType:'image/png',data:part.image_url.url.split(',')[1]}} : {text:part.text})}],
      generationConfig:{maxOutputTokens:Math.max(1024,original.max_completion_tokens),
        ...(/^gemini-2\.5-flash/.test(provider.model) ? {thinkingConfig:{thinkingBudget:0}}
          : /^gemini-3\.(1|5)-flash-lite$/.test(provider.model) ? {thinkingConfig:{thinkingLevel:'minimal'}} : {}),
        ...(schema ? {responseMimeType:'application/json',responseJsonSchema:schema} : {})}};
    }
    const response = await fetchImpl(provider.endpoint, {...options,headers,body:JSON.stringify(body),redirect:'error'});
    if (!response.ok || provider.id === 'openai') return response;
    const result = await response.json();
    const text = provider.id === 'claude' ? result.content?.filter(item=>item.type==='text').map(item=>item.text).join('')
      : result.candidates?.[0]?.content?.parts?.filter(item=>!item.thought).map(item=>item.text||'').join('');
    const complete = provider.id === 'claude' ? result.stop_reason === 'end_turn' : result.candidates?.[0]?.finishReason === 'STOP';
    return Response.json({choices:[{finish_reason:complete?'stop':'length',message:{content:text}}]});
  };
}
export function providerReader(provider, apiKey, options = {}) {
  const ratePolicy=provider.id==='gemini'?options.geminiPacing?.():undefined;
  const reader=createExternalCropReader(provider, apiKey, {...options,ratePolicy,fetchImpl:providerTransport(provider,apiKey,options.fetchImpl)});
  reader.providerId=provider.id;
  if (ratePolicy) reader.forDocument=()=>providerReader(provider,apiKey,options);
  return reader;
}

export function defaultProviderReader(env, limits, readerOptions = {}) {
  const id = env.OCR_AI_PROVIDER?.trim();
  const apiKey = env.OCR_AI_API_KEY?.trim();
  if (!id && !apiKey) return null;
  const provider = providerConfig(id, env);
  if (!provider || !apiKey || /[^\x21-\x7e]/.test(apiKey)) {
    throw Error('Configure OCR_AI_PROVIDER (openai, claude or gemini) and a valid OCR_AI_API_KEY together.');
  }
  return providerReader(provider, apiKey, {...readerOptions,limit:limits[id]});
}
export class ProviderConnectionError extends Error {
  constructor(message,code) {super(message);this.code=code;}
}
function connectionFailure(provider,status,payload) {
  const name={openai:'OpenAI',claude:'Claude',gemini:'Gemini'}[provider.id];
  const detail=JSON.stringify(payload?.error||{});
  let code='provider_request', advice='The provider rejected the connection request. Ask your administrator to check the configured model.';
  if(status===401 || /API_KEY_INVALID|API key not valid|invalid_api_key|invalid x-api-key/i.test(detail)) {
    code='invalid_key';advice='The API key was rejected. Check that you selected the correct provider and copied the complete key.';
  } else if(status===429) {
    code='quota';advice='The API quota or rate limit was exceeded. Check your project quota and billing, then retry.';
  } else if(status===402 || /insufficient_quota|credit balance|billing|FAILED_PRECONDITION/i.test(detail)) {
    code='billing';advice='This account cannot run the connection check. Check billing, API eligibility and available credits.';
  } else if(status===403) {
    code='permission';advice='Access was denied. Check API-key restrictions, project permissions and whether the key is blocked.';
  } else if(status===404) {
    code='model';advice='The configured model is unavailable for this API key. Ask your administrator to check the model configuration.';
  } else if(status>=500) {
    code='provider_unavailable';advice='The provider is temporarily unavailable. Try again shortly.';
  }
  return new ProviderConnectionError(`${name} (HTTP ${status}): ${advice}`,code);
}
export async function verifyProviderKey(provider, apiKey, fetchImpl, onFailure) {
  const deadline=AbortSignal.timeout(15000);
  try {
    const response = await providerTransport(provider,apiKey,fetchImpl)(provider.endpoint, {method:'POST',signal:deadline,
      body:JSON.stringify({model:provider.model,messages:[{role:'user',content:[{type:'text',text:'Reply OK.'}]}],max_completion_tokens:32})});
    if (!response.ok) {
      const payload=await response.json().catch(()=>null);
      throw connectionFailure(provider,response.status,payload);
    }
    const result = await response.json();
    if(result.choices?.[0]?.finish_reason !== 'stop' || !result.choices[0].message?.content) {
      throw new ProviderConnectionError('The provider accepted the request but did not complete the test response. Please retry.','incomplete_response');
    }
    return true;
  } catch(error) {
    const failure=error instanceof ProviderConnectionError ? error : new ProviderConnectionError(
      deadline.aborted ? 'The provider connection timed out. Please retry.' : 'The server could not complete the provider request. Check outbound network access and retry.',
      deadline.aborted?'timeout':'network');
    onFailure?.(failure);
    return false;
  }
}
