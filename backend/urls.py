import os
import logging
import re
from django.urls import re_path
from django.http import JsonResponse
from django.conf import settings
from django.db import DatabaseError
from django.core.exceptions import RequestDataTooBig
from .security import ApiError, auth, read_json, require_user, safe_user
from .accounts import accounts
from .documents import documents
from .db import one
from . import worker
from .manual_ai import manual_ai

def ocr_preferences(request, actor):
    if settings.LOCAL_READER:
        raise ApiError(404, 'Not found')
    path = f"/ocr-preferences/{actor['id']}"
    if request.method in ('GET', 'DELETE'):
        return JsonResponse(worker.call(path, request.method))
    if request.method == 'PATCH':
        payload = read_json(request, 4096)
        if settings.PRODUCTION and os.getenv('ALLOW_PERSONAL_AI_KEYS')!='1' and (payload.get('enabled') is not False or payload.get('apiKey')):
            raise ApiError(403,'External AI is disabled by your administrator.')
        if payload.keys() - {'enabled', 'apiKey', 'provider'} or type(payload.get('enabled')) is not bool:
            raise ApiError(400, 'Choose whether to use an OCR API key.')
        if payload.get('provider') not in (None, 'openai', 'claude', 'gemini'):
            raise ApiError(400, 'Choose OpenAI, Claude, or Gemini.')
        if 'apiKey' in payload:
            key = payload['apiKey']
            if not isinstance(key, str) or not re.fullmatch(r'[!-~]{1,512}', key.strip()):
                raise ApiError(400, 'Enter a valid API key without spaces.')
            payload['apiKey'] = key.strip()
        return JsonResponse(worker.call(path, 'PATCH', payload, timeout=20, allowed_errors=(409,)))
    response = JsonResponse({'error': 'Method not allowed.'}, status=405)
    response['Allow'] = 'GET, PATCH, DELETE'
    return response

def dispatch(request,path=''):
    try:
        if path=='healthz':
            if request.method not in ('GET', 'HEAD'):
                response = JsonResponse({'error': 'Method not allowed.'}, status=405)
                response['Allow'] = 'GET, HEAD'
                return response
            one('SELECT 1')
            if worker.call('/healthz', timeout=2).get('status') != 'ok':
                raise ApiError(503, 'Document worker is not ready.')
            return JsonResponse({'status': 'ok', 'backend': 'django'})
        if path.startswith('api/auth/'):
            if settings.LOCAL_READER:
                if path == 'api/auth/me' and request.method == 'GET':
                    user = require_user(request)
                    return JsonResponse({'user': safe_user(user), 'csrf': user['csrf'], 'localReader': True})
                raise ApiError(404, 'Not found')
            return auth(request,path.removeprefix('api/auth/'))
        if path.startswith('api/'):
            actor=require_user(request,admin=path.startswith('api/admin/'))
            if path.startswith('api/ai/'):
                return manual_ai(request, actor, path.removeprefix('api/ai/'))
            if path == 'api/settings/ocr':
                return ocr_preferences(request, actor)
            if path.startswith('api/admin/'):
                return accounts(request,actor,path.removeprefix('api/admin/'))
            if path=='api/documents' or path.startswith('api/documents/'):
                return documents(request,actor,path.removeprefix('api/documents').lstrip('/'))
            raise ApiError(404,'Not found')
        raise ApiError(404,'Not found')
    except ApiError as error:
        return JsonResponse({'error':error.message},status=error.status)
    except RequestDataTooBig:
        return JsonResponse({'error':'Maximum PDF size is 30 MB.'},status=413)
    except DatabaseError as error:
        code=getattr(error.__cause__,'sqlstate',None)
        if code=='23505': return JsonResponse({'error':'An account with that username already exists.'},status=409)
        if code in ('23503','23514','22P02'): return JsonResponse({'error':'Invalid record data.'},status=400)
        logging.exception('Database request failed: %s',request.request_id)
        return JsonResponse({'error':'The database is temporarily unavailable.'},status=503)
    except Exception:
        logging.exception('Request failed: %s',request.request_id)
        return JsonResponse({'error':'The request could not be completed.'},status=500)

urlpatterns=[re_path(r'^(?P<path>.*)$',dispatch)]
