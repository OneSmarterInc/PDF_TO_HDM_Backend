import uuid
from django.conf import settings
from django.http import HttpResponse, JsonResponse
from django.utils.cache import patch_vary_headers

API_METHODS = frozenset(('GET', 'HEAD', 'POST', 'PATCH', 'DELETE'))
API_HEADERS = frozenset(('content-type', 'x-csrf-token', 'x-file-name', 'x-batch-id', 'x-process-new-copy'))

class PortalMiddleware:
    def __init__(self,get_response):
        self.get_response=get_response
    def __call__(self,request):
        request.request_id=str(uuid.uuid4())
        # Load balancers probe the target's private IP, which can change on restart.
        if request.path_info != '/healthz':
            request.get_host()
        api_request = request.path_info.startswith('/api/')
        origin = request.headers.get('Origin')
        allowed = api_request and origin in settings.FRONTEND_ALLOWED_ORIGINS and not settings.LOCAL_READER
        preflight = api_request and request.method == 'OPTIONS' and 'Access-Control-Request-Method' in request.headers
        if preflight:
            method = request.headers['Access-Control-Request-Method']
            expected = {name.strip().lower() for name in
                        request.headers.get('Access-Control-Request-Headers', '').split(',') if name.strip()}
            if allowed and method in API_METHODS and expected <= API_HEADERS:
                response = HttpResponse(status=204)
                response['Access-Control-Allow-Methods'] = ', '.join(sorted(API_METHODS))
                response['Access-Control-Allow-Headers'] = ', '.join(sorted(API_HEADERS))
            else:
                response = JsonResponse({'error':'Request origin, method or headers are not allowed.'},status=403)
            patch_vary_headers(response, ('Access-Control-Request-Method', 'Access-Control-Request-Headers'))
        else:
            response=self.get_response(request)
        if api_request:
            patch_vary_headers(response, ('Origin',))
        if allowed and (not preflight or response.status_code == 204):
            response['Access-Control-Allow-Origin'] = origin
            response['Access-Control-Allow-Credentials'] = 'true'
        response['X-Request-ID']=request.request_id
        response['X-Content-Type-Options']='nosniff'
        response['X-Frame-Options']='SAMEORIGIN'
        response['Referrer-Policy']='no-referrer'
        response['Permissions-Policy']='camera=(), microphone=(), geolocation=()'
        response['Content-Security-Policy']="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'"
        response.setdefault('Cache-Control','no-store')
        if settings.PRODUCTION:
            response['Strict-Transport-Security']='max-age=31536000'
        return response
