import os
import re
from django.conf import settings
from django.http import JsonResponse
from .security import ApiError, read_json
from . import worker

def manual_ai(request, actor, suffix):
    # Personal provider accounts are disabled by default on production deployments.
    external = not settings.PRODUCTION or os.getenv('ALLOW_PERSONAL_AI_KEYS') == '1'
    owner = str(actor['id'])
    match = re.fullmatch(r'checks/([a-f0-9-]{36})', suffix)
    if suffix == 'options' and request.method == 'GET':
        options=worker.call('/manual-ai/'+owner+'/options')
        return JsonResponse({**options,'externalAllowed':external})
    if suffix == 'connections' and request.method == 'DELETE':
        return JsonResponse(worker.call('/manual-ai/'+owner+'/connections','DELETE',allowed_errors=(409,)))
    if suffix == 'connections' and request.method == 'POST':
        data = read_json(request, 4096)
        if not external: raise ApiError(403,'External AI is disabled by your administrator.')
        if set(data) != {'provider','apiKey'}:
            raise ApiError(400, 'Choose a provider and enter an API key.')
        return JsonResponse(worker.call('/manual-ai/'+owner+'/connections','POST',data,timeout=20,allowed_errors=(400,409)))
    if suffix == 'checks' and request.method == 'POST':
        data = read_json(request, 4096)
        if not external and data.get('method') != 'local': raise ApiError(403,'External AI is disabled by your administrator.')
        if set(data) - {'documentId','page','field','method','connection','provider'}:
            raise ApiError(400, 'Invalid field check.')
        return JsonResponse(worker.call('/manual-ai/'+owner+'/checks','POST',data,allowed_errors=(400,404,409)),status=202)
    if match and request.method in ('GET','DELETE'):
        return JsonResponse(worker.call('/manual-ai/'+owner+'/'+suffix,request.method,allowed_errors=(404,409)))
    raise ApiError(404, 'AI operation not found.')
