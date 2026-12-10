import os
import requests
from .security import ApiError

def call(path, method='GET', data=None, binary=False, timeout=10, allowed_errors=()):
    token=os.environ.get('OCR_WORKER_TOKEN','')
    if len(token)<32: raise ApiError(503,'Document worker is not configured.')
    try:
        with requests.Session() as session:
            session.trust_env=False
            response=session.request(method,'http://127.0.0.1:'+os.getenv('OCR_WORKER_PORT','4319')+path,
                headers={'X-Worker-Token':token},json=data,timeout=timeout)
        if response.ok and binary:
            return response.content
        payload = response.json()
        if not isinstance(payload, dict):
            raise ApiError(503, 'Invalid document worker response. Please retry shortly.')
        if not response.ok:
            status = response.status_code if response.status_code in (429, 503, *allowed_errors) else 503
            raise ApiError(status, payload.get('error', 'Document worker unavailable.'))
        return payload
    except requests.RequestException:
        raise ApiError(503,'Document worker is restarting or unavailable. Please retry shortly.')
