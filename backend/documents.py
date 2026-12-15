from copy import deepcopy
import hashlib
import subprocess
import sys
import threading

import json
import re
import os
import time
import uuid
from datetime import datetime
from urllib.parse import unquote, quote
from django.core.serializers.json import DjangoJSONEncoder
from django.conf import settings
from django.http import JsonResponse, HttpResponse
from django.db import transaction
from .db import one, query, decoded, encoded
from .security import ApiError, read_json, audit
from .accounts import pagination
from . import worker

_page_slots = threading.BoundedSemaphore(1)

def check_page_count(data):
    # Keep PDFium out of the threaded API process.
    with _page_slots:
        try:
            probe = subprocess.run([sys.executable, '-c',
                'import sys,pypdfium2 as pdf; doc=pdf.PdfDocument(sys.stdin.buffer.read()); print(len(doc))'],
                input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=15, check=True)
            count = int(probe.stdout)
        except (ValueError, subprocess.SubprocessError):
            raise ApiError(400,'Cannot open this PDF. Check that it is readable and unlocked.')
    if not 1 <= count <= 30:
        raise ApiError(400,'Please upload a PDF with 1 to 30 pages.')


DOCUMENT_SORTS = {
    'newest': 'created_at DESC, id DESC',
    'oldest': 'created_at, id',
    'name-asc': 'lower(name), id',
    'name-desc': 'lower(name) DESC, id DESC',
}

def add_field_readiness(rows, owner_id):
    # One lightweight lookup for the visible processing jobs, without pulling page data.
    pending = [row for row in rows if row['status'] == 'processing']
    if not pending:
        return
    try:
        result = worker.call('/jobs/ready-fields', 'POST', {
            'ownerId': str(owner_id), 'ids': [str(row['id']) for row in pending],
        }, timeout=0.5)
    except ApiError:
        return  # Keep the list usable during worker restarts.
    ready = set(result.get('readyIds', []))
    for row in pending:
        row['hasReadyFields'] = str(row['id']) in ready


def list_documents(request, owner_id):
    page, size, offset = pagination(request)
    name = request.GET.get('q', '').strip()
    status = request.GET.get('status', '')
    source = request.GET.get('source', '')
    duplicate = request.GET.get('duplicate', '')
    order = DOCUMENT_SORTS.get(request.GET.get('sort', 'newest'))
    if (len(name) > 200 or status not in ('', 'queued', 'processing', 'complete', 'error')
            or duplicate not in ('', 'any', 'confirmed', 'possible')
            or source not in ('', 'single', 'batch') or order is None):
        raise ApiError(400, 'Invalid document filters or sort order.')

    filters = ['owner_id=%s']
    params = [owner_id]
    if name:
        filters.append('strpos(lower(name), lower(%s)) > 0')
        params.append(name)
    if status:
        filters.append('status=%s')
        params.append(status)
    if source == 'single':
        filters.append('batch_id IS NULL')
    elif source == 'batch':
        filters.append('batch_id IS NOT NULL')

    if duplicate:
        # Match the badge before pagination. Other filters must not hide the
        # second occurrence, even when both occurrences are in the same PDF.
        filters.append('''id IN (
            SELECT i.document_id FROM document_icns i
            JOIN (
                SELECT icn, count(*) FILTER (WHERE confirmed)>=2 AS confirmed
                FROM document_icns WHERE owner_id=%s GROUP BY icn HAVING count(*)>=2
            ) r ON r.icn=i.icn
            WHERE i.owner_id=%s GROUP BY i.document_id
            HAVING %s='any' OR bool_or(i.confirmed AND r.confirmed)=%s
        )''')
        params.extend([owner_id, owner_id, duplicate, duplicate == 'confirmed'])

    where = ' AND '.join(filters)
    # Page the document list first. Match its ICNs against the owner's entire
    # index, including other pages of the same PDF and filtered-out files.
    rows = query(f'''WITH visible AS (
                         SELECT id, owner_id, name, status, created_at, batch_id FROM documents
                         WHERE {where} ORDER BY {order} LIMIT %s OFFSET %s
                     ), codes AS (
                         SELECT i.owner_id, i.document_id, i.icn, bool_or(i.confirmed) AS confirmed,
                                array_agg(DISTINCT i.page_number ORDER BY i.page_number) AS pages
                         FROM visible v JOIN document_icns i ON i.document_id=v.id AND i.owner_id=v.owner_id
                         GROUP BY i.owner_id, i.document_id, i.icn
                     ), repeats AS (
                         SELECT i.owner_id, i.icn, count(*) FILTER (WHERE i.confirmed)>=2 AS confirmed
                         FROM document_icns i JOIN (SELECT DISTINCT owner_id, icn FROM codes) c
                           ON i.owner_id=c.owner_id AND i.icn=c.icn
                         GROUP BY i.owner_id, i.icn HAVING count(*)>=2
                     ), badges AS (
                         SELECT c.document_id,
                                jsonb_agg(jsonb_build_object('code',c.icn,'pages',c.pages,
                                    'confirmed',c.confirmed,'duplicate',r.icn IS NOT NULL)
                                    ORDER BY c.pages[1], c.icn) AS icns,
                                CASE WHEN count(r.icn)=0 THEN NULL
                                     WHEN bool_or(c.confirmed AND r.confirmed)
                                THEN 'confirmed' ELSE 'possible' END AS duplicate_icn
                         FROM codes c LEFT JOIN repeats r ON c.owner_id=r.owner_id AND c.icn=r.icn
                         GROUP BY c.document_id
                     )
                     SELECT id, name, status, created_at, batch_id, duplicate_icn, icns
                     FROM visible LEFT JOIN badges ON document_id=id ORDER BY {order}''',
                 [*params, size, offset])
    add_field_readiness(rows, owner_id)
    for row in rows:
        row['icns'] = decoded(row['icns']) or []
    total = one(f'SELECT count(*) FROM documents WHERE {where}', params)['count']
    return JsonResponse({'rows': rows, 'total': total, 'page': page, 'size': size})

def document(row):
    data=deepcopy(decoded(row['result']))
    data.pop('workerAttempts', None)
    data.pop('readerCheckpoint', None)
    data.pop('fieldCorrections', None)
    data.update(id=str(row['id']),name=row['name'],sha256=row['sha256'],status=row['status'],version=row['version'])
    if row.get('batch_id'):
        data['batch_id'] = str(row['batch_id'])
    if 'created_at' in row:
        created_at = row['created_at']
        # Match JsonResponse's timestamp format before forwarding to the worker.
        data['created_at'] = DjangoJSONEncoder().default(created_at) if isinstance(created_at, datetime) else created_at
    return data

def parse_batch_id(value):
    try:
        return uuid.UUID(value)
    except ValueError:
        raise ApiError(400, 'Invalid document batch.')

def ensure_queue_space(owner_id):
    try:
        limit = int(os.getenv('MAX_QUEUED_DOCUMENTS', '60'))
        owner_limit = int(os.getenv('MAX_PENDING_DOCUMENTS_PER_USER', '20'))
    except ValueError:
        raise ApiError(503, 'Invalid document configuration.')
    if not 1 <= limit <= 100 or not 1 <= owner_limit <= 100:
        raise ApiError(503, 'Invalid document configuration.')
    counts = one("""SELECT count(*) AS count, count(*) FILTER (WHERE owner_id=%s) AS owner_count
                    FROM documents WHERE status IN ('queued','processing')""", [owner_id])
    if counts['count'] >= limit:
        raise ApiError(429, 'The processing queue is full. Please try again shortly.')
    if counts['owner_count'] >= owner_limit:
        raise ApiError(429, 'Your pending uploads are at capacity. Try again as your PDFs finish.')


def documents(request,actor,suffix=''):
    if not suffix and request.method=='GET':
        if 'batch' in request.GET:
            batch_id = parse_batch_id(request.GET['batch'])
            rows = query("""SELECT id, name, status, created_at,
                             CASE WHEN status='error' THEN result->>'message' END AS message
                             FROM documents WHERE owner_id=%s AND batch_id=%s
                             ORDER BY created_at,id LIMIT 100""", [actor['id'], batch_id])
            add_field_readiness(rows, actor['id'])
            return JsonResponse({'rows': rows})
        return list_documents(request, actor['id'])
    if not suffix and request.method=='POST':
        clock = time.perf_counter if os.getenv('OCR_PROFILE') == '1' else None
        started = clock() if clock else 0
        data=request.body
        body_read_at = clock() if clock else 0
        if len(data)>30*1024*1024: raise ApiError(413,'Maximum PDF size is 30 MB.')
        if b'%PDF-' not in data[:1024]: raise ApiError(400,'Choose a valid PDF file.')
        check_page_count(data)
        batch_id = parse_batch_id(request.headers['X-Batch-Id']) if 'X-Batch-Id' in request.headers else None
        job_id=str(uuid.uuid4()); name=unquote(request.headers.get('X-File-Name','Document.pdf'))[:200]
        checksum=hashlib.sha256(data).hexdigest()
        job={'id':job_id,'name':name,'sha256':checksum,'status':'queued','message':'Waiting to process…','pages':[],'completed':0,'total':0,'pageProgress':0}
        new_copy = request.headers.get('X-Process-New-Copy') == '1'
        if new_copy:
            job['forceFreshOcr'] = True
        admission_started = clock() if clock else 0
        with transaction.atomic():
            query('SELECT pg_advisory_xact_lock(4317011)')
            admission_locked = clock() if clock else 0
            if batch_id and not new_copy:
                existing = one('SELECT id FROM documents WHERE owner_id=%s AND batch_id=%s AND sha256=%s',
                               [actor['id'], batch_id, checksum])
                if existing:
                    return JsonResponse({'duplicate': {'id': existing['id'], 'name': name}}, status=409)
            if not new_copy:
                existing = one("""SELECT id,name,status FROM documents WHERE owner_id=%s AND sha256=%s
                                  ORDER BY CASE status WHEN 'complete' THEN 0 WHEN 'processing' THEN 1
                                           WHEN 'queued' THEN 1 ELSE 2 END, created_at DESC, id DESC LIMIT 1""",
                               [actor['id'], checksum])
                if existing:
                    return JsonResponse({'duplicate': existing}, status=409)
            ensure_queue_space(actor['id'])
            query("INSERT INTO documents(id,owner_id,name,sha256,status,result,batch_id) VALUES(%s,%s,%s,%s,'queued',%s,%s)",[job_id,actor['id'],name,checksum,encoded(job),batch_id])
            query("INSERT INTO document_assets(document_id,name,data) VALUES(%s,'input.pdf',%s)",[job_id,data])
            audit(request,actor,'document_created','documents',job_id)
        committed = clock() if clock else 0
        accepted_at = round(time.time()*1000) if clock else 0
        try: worker.call('/jobs','POST',{'id':job_id,'ownerId':str(actor['id'])},timeout=0.5)
        except ApiError: pass  # Durable discovery picks up the upload after worker recovery.
        if clock:
            ended = clock()
            try:
                print('OCR_PROFILE_UPLOAD:'+json.dumps({
                    'id': job_id, 'acceptedAtMs': accepted_at,
                    'bodyReadMs': round((body_read_at-started)*1000, 3),
                    'uploadChecksMs': round((admission_started-body_read_at)*1000, 3),
                    'admissionLockWaitMs': round((admission_locked-admission_started)*1000, 3),
                    'admissionCommitMs': round((committed-admission_started)*1000, 3),
                    'workerNotifyMs': round((ended-committed)*1000, 3),
                    'handlerMs': round((ended-started)*1000, 3),
                }), flush=True)
            except OSError:
                pass
        return JsonResponse({'id':job_id},status=202)
    match=re.fullmatch(r'([a-f0-9-]{36})(?:/(original\.pdf|page-\d+\.png|export\.xlsx|exports/(?:txt|json)|retry|icn-check))?',suffix)
    if not match: raise ApiError(404,'Document not found.')
    try: job_id=uuid.UUID(match[1])
    except ValueError: raise ApiError(404,'Document not found.')
    asset=match[2]
    if request.method=='POST' and asset=='icn-check':
        if not one('SELECT 1 FROM documents WHERE id=%s AND owner_id=%s',[job_id,actor['id']]):
            raise ApiError(404,'Document not found.')
        codes=read_json(request,65536).get('icns')
        if not isinstance(codes,list) or not 1<=len(codes)<=1000 or not all(
                isinstance(code,str) and re.fullmatch(r'[A-Z0-9-]{5,30}',code) and re.search('[0-9]',code)
                for code in codes):
            raise ApiError(400,'Invalid ICN list.')
        matches=query('''SELECT i.icn,i.document_id,d.name,i.page_number,bool_or(i.confirmed) AS confirmed
                         FROM document_icns i JOIN documents d ON d.id=i.document_id AND d.owner_id=i.owner_id
                         WHERE i.owner_id=%s AND i.document_id<>%s AND i.icn=ANY(%s)
                         GROUP BY i.icn,i.document_id,d.name,i.page_number
                         ORDER BY i.icn,i.document_id,i.page_number''',[actor['id'],job_id,codes])
        return JsonResponse({'matches':matches})
    if request.method=='DELETE' and not asset:
        with transaction.atomic():
            if request.GET.get('pending') == '1':
                deleted = one("""DELETE FROM documents WHERE id=%s AND owner_id=%s
                                  AND status IN ('queued','processing') RETURNING status""", [job_id, actor['id']])
                if not deleted and one('SELECT 1 FROM documents WHERE id=%s AND owner_id=%s', [job_id, actor['id']]):
                    raise ApiError(409, 'This document has already finished processing.')
            else:
                deleted = one('DELETE FROM documents WHERE id=%s AND owner_id=%s RETURNING status',
                              [job_id, actor['id']])
            if not deleted:
                raise ApiError(404, 'Document not found.')
            audit(request, actor, 'document_deleted', 'documents', job_id, {'status': deleted['status']})
        if deleted['status'] in ('queued', 'processing'):
            try:
                worker.call('/jobs/'+str(job_id), 'DELETE')
            except ApiError:
                pass  # The durable row is gone, so results cannot be saved or recovered.
        return JsonResponse({'ok':True,'cancelled':True})
    if request.method=='PATCH' and not asset:
        return correct(request,actor,job_id)
    if request.method=='GET' and asset and (asset=='original.pdf' or re.fullmatch(r'page-\d+\.png',asset)):
        stored=one('''SELECT a.data FROM document_assets a JOIN documents d ON d.id=a.document_id
                      WHERE d.id=%s AND d.owner_id=%s AND a.name=%s''',
                   [job_id,actor['id'],'input.pdf' if asset=='original.pdf' else asset])
        if not stored: raise ApiError(404,'Document not found.')
        content=bytes(stored['data'])
        if asset=='original.pdf': return HttpResponse(content,content_type='application/pdf')
        tag='"'+hashlib.sha256(content).hexdigest()+'"'
        response=HttpResponse(status=304) if request.headers.get('If-None-Match')==tag else HttpResponse(content,content_type='image/png')
        response['ETag']=tag
        response['Cache-Control']='private, no-cache, must-revalidate'
        response['Vary']='Cookie'
        return response
    if request.method=='GET' and not asset:
        row=one("""SELECT id,name,status,sha256,version,created_at,batch_id,
                  CASE WHEN status IN ('queued','processing')
                  THEN jsonb_build_object('fieldCorrections',result->'fieldCorrections')
                  ELSE result END AS result FROM documents WHERE id=%s AND owner_id=%s""",[job_id,actor['id']])
    else:
        row=one('SELECT * FROM documents WHERE id=%s AND owner_id=%s',[job_id,actor['id']])
    if not row: raise ApiError(404,'Document not found.')
    if asset == 'retry' and request.method == 'POST':
        with transaction.atomic():
            query('SELECT pg_advisory_xact_lock(4317011)')
            ensure_queue_space(actor['id'])
            reset = {'id': str(job_id), 'name': row['name'], 'status': 'queued',
                     'message': 'Waiting to process…', 'pages': [], 'completed': 0, 'total': 0,
                     'pageProgress': 0, 'forceFreshOcr': True}
            previous = decoded(row['result'])
            for key in ('pipelineMode', 'readerCheckpoint', 'fieldCorrections'):
                if key in previous:
                    reset[key] = previous[key]
            updated = one("""UPDATE documents SET status='queued',result=%s,version=version+1,updated_at=now()
                             WHERE id=%s AND owner_id=%s AND status='error' RETURNING id""",
                          [encoded(reset), job_id, actor['id']])
            if not updated:
                raise ApiError(409, 'Only a failed document can be retried.')
            audit(request, actor, 'document_retried', 'documents', job_id)
        try:
            worker.call('/jobs', 'POST', {'id': str(job_id), 'ownerId': str(actor['id'])},timeout=0.5)
        except ApiError:
            pass
        return JsonResponse({'id': job_id}, status=202)
    if asset == 'retry':
        raise ApiError(405, 'Method not allowed')
    if asset and asset.startswith('exports/') and request.method=='POST':
        if row['status']!='complete': raise ApiError(404,'Document not found.')
        audit(request,actor,'document_exported','documents',job_id,{'format':asset.split('/')[1]})
        return JsonResponse({'ok':True})
    if request.method!='GET': raise ApiError(405,'Method not allowed')
    if asset=='export.xlsx':
        if row['status']!='complete': raise ApiError(409,'Wait for the PDF to finish processing.')
        data=document(row); data['includeRaw']=request.GET.get('raw')=='1'
        content=worker.call('/export','POST',data,binary=True,timeout=150)
        audit(request,actor,'document_exported','documents',job_id,{'format':'xlsx'})
        response=HttpResponse(content,content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        filename=re.sub(r'\.pdf$','',row['name'],flags=re.I)+'.xlsx'
        response['Content-Disposition']="attachment; filename=\"claims.xlsx\"; filename*=UTF-8''"+quote(filename,safe='')
        return response
    if asset: raise ApiError(404,'Document preview unavailable.')
    if row['status'] in ('queued','processing'):
        try:
            path='/jobs/'+str(job_id)
            if request.GET.get('progress')=='1':
                path+='?progress=1'
            elif re.fullmatch(r'start|[0-9a-f-]{36}',request.GET.get('since','')) and not decoded(row['result']).get('fieldCorrections'):
                path+='?since='+request.GET['since']
            state=worker.call(path)
            if state.get('active'):
                live=state['document']
                if 'pages' in live:
                    merge_field_corrections(live,decoded(row['result']).get('fieldCorrections') or {})
                live['version']=row['version']
                live['previewRevision']=str(live.get('previewRevision',0))+':'+str(row['version'])
                return JsonResponse({**live, 'created_at': row['created_at'], 'batch_id': row['batch_id']})
            # Processing may have completed between the database and worker reads.
            row=one('SELECT * FROM documents WHERE id=%s AND owner_id=%s',[job_id,actor['id']])
        except ApiError:
            row=one('SELECT * FROM documents WHERE id=%s AND owner_id=%s',[job_id,actor['id']])
        if not row: raise ApiError(404,'Document not found.')
    return JsonResponse(document(row))

def apply_correction(doc,change):
    if 'acceptReading' in change:
        index=change['acceptReading']
        pi=change.get('page'); fi=change.get('field')
        if (type(index) is not int or index<0 or type(pi) is not int or pi<0
                or type(fi) is not int or fi<0 or type(change.get('version')) is not int
                or 'value' in change or 'confirm' in change):
            raise ApiError(400, 'Select a saved OCR reading using the current document version.')
        try: reading=doc['pages'][pi]['fields'][fi]['ocrComparison']['readings'][index]
        except (IndexError,KeyError,TypeError): raise ApiError(400, 'Invalid OCR reading.')
        value=reading.get('normalizedValue') or reading.get('text')
        if reading.get('state')!='read' or not isinstance(value,str) or not value.strip() or len(value)>4000:
            raise ApiError(400, 'This reader has no value to accept.')
        field=apply_correction(doc,{'page':pi,'field':fi,'value':value.strip()})
        field.update(manuallyConfirmed=True,acceptedReading=index)
        return field
    confirm_edit = change.get('confirmEdited', False)
    if type(confirm_edit) is not bool or (confirm_edit and (type(change.get('version')) is not int or not isinstance(change.get('value'),str) or change.get('confirm') or 'acceptReading' in change)):
        raise ApiError(400, 'Save and confirm an edited value using the current document version.')
    confirm = change.get('confirm', False)
    if type(confirm) is not bool or (confirm and ('value' in change or type(change.get('version')) is not int)):
        raise ApiError(400, 'Confirm the saved field using the current document version.')
    pi=change.get('page'); fi=change.get('field'); value=change.get('value')
    if type(pi) is not int or type(fi) is not int or pi<0 or fi<0 or (not confirm and (not isinstance(value,str) or len(value)>4000)):
        raise ApiError(400,'Invalid correction.')
    try: field=doc['pages'][pi]['fields'][fi]
    except (IndexError,KeyError): raise ApiError(400,'Invalid correction.')
    if confirm_edit and not value.strip() and not field.get('blankConfirmed'):
        raise ApiError(400, 'Enter a value before confirming this field.')
    if confirm:
        if not field.get('value') and not field.get('blankConfirmed'):
            raise ApiError(400, 'Enter a value before confirming this field.')
        field.update(reviewed=True, manuallyConfirmed=True)
    else:
        field.pop('manuallyConfirmed', None)
        field.pop('acceptedReading', None)
        if field.get('kind')=='checkbox':
            if value!='None selected' and value not in [o['label'] for o in field['options']]:
                raise ApiError(400,'Choose one of the printed options, or None selected.')
            for option in field['options']: option['state']='selected' if option['label']==value else 'unselected'
        field.setdefault('originalValue',field.get('rawValue',field.get('value','')))
        field.update(userEdited=True,value=value,reviewed=True,status='reviewed')
        if confirm_edit:
            field['manuallyConfirmed']=True
        if re.fullmatch(r'Service \d+',field['group']):
            line=next((r for r in doc['pages'][pi].get('serviceLines',[]) if r['line']==int(field['group'].split()[1])),None)
            names=['Service date from','Service date to','Place of service','Emergency indicator','CPT / HCPCS','Modifiers','Diagnosis pointer','Charge','Days / units','EPSDT / family plan','ID qualifier','Rendering provider ID']
            if line and field['label'] in names: line['values'][names.index(field['label'])]=value
            extra={'Revenue code':'revenueCode','Service description':'description','Non-covered charges':'nonCovered'}
            if line and field['label'] in extra: line[extra[field['label']]]=value
    return field


def merge_field_corrections(doc, corrections):
    for saved in corrections.values():
        pi, fi, field = saved['page'], saved['index'], saved['field']
        try: target=doc['pages'][pi]['fields'][fi]
        except (KeyError, IndexError): raise ApiError(409, 'Saved field is not available yet. Retry shortly.')
        if (target['group'],target['label']) != (field['group'],field['label']):
            raise ApiError(409, 'Saved field identity changed. Reload before editing.')
        apply_correction(doc,{'page':pi,'field':fi,'value':field.get('value','')})
        doc['pages'][pi]['fields'][fi]=field
    return doc


def correct(request,actor,job_id):
    payload = read_json(request, 16*1024*1024)
    batch = 'changes' in payload
    changes = payload['changes'] if batch else [payload]
    if batch and (set(payload) != {'version','changes'} or type(payload['version']) is not int
                  or not isinstance(changes,list) or not 1 <= len(changes) <= 10000):
        raise ApiError(400, 'Send the current version and a list of corrections.')
    if not batch and len(request.body)>8192:
        raise ApiError(413, 'Request is too large.')
    with transaction.atomic():
        row=one('SELECT * FROM documents WHERE id=%s AND owner_id=%s FOR UPDATE',[job_id,actor['id']])
        if not row: raise ApiError(404,'Document not found.')
        if row['status'] not in ('complete','processing'): raise ApiError(409,'This document is not editable.')
        if 'version' in payload and payload['version']!=row['version']:
            raise ApiError(409,'This document changed in another tab. Reload before editing.')
        stored=decoded(row['result'])
        corrections=stored.get('fieldCorrections',{})
        doc = document(row)
        processing=row['status']=='processing'
        if processing:
            if type(payload.get('version')) is not int:
                raise ApiError(400,'Send the current document version.')
            state=worker.call('/jobs/'+str(job_id))
            doc=state.get('document',{})
            if not state.get('active') or not doc.get('fieldSequence') or doc.get('status')!='processing':
                raise ApiError(409,'Results are being saved. Retry shortly.')
            merge_field_corrections(doc,corrections)
        fields = []
        seen = set()
        for change in changes:
            if batch and (not isinstance(change,dict) or set(change) != {'page','field','value'}):
                raise ApiError(400, 'Invalid correction.')
            if processing:
                pi,fi=change.get('page'),change.get('field')
                if type(pi) is not int or type(fi) is not int or pi<0 or fi<0:
                    raise ApiError(400,'Invalid correction.')
                try: ready=doc['pages'][pi]['fields'][fi].get('fieldReady') is True
                except (KeyError,IndexError): ready=False
                if not ready: raise ApiError(409,'This field is still being checked.')
            field = apply_correction(doc,change)
            if processing:
                corrections[str(change['page'])+':'+str(change['field'])]={'page':change['page'],'index':change['field'],'field':field}
            target = (change['page'],change['field'])
            if target in seen:
                raise ApiError(400, 'Each field can be edited once per save.')
            seen.add(target)
            fields.append({'page':target[0]+1,'field':field['label']})
        doc=worker.call('/verify','POST',doc)
        version=row['version']+1; doc['version']=version
        query('UPDATE documents SET result=%s,version=%s,updated_at=now() WHERE id=%s',[encoded({**doc,**({'workerAttempts':stored['workerAttempts']} if 'workerAttempts' in stored else {}),**({'fieldCorrections':corrections} if processing else {}),**({'readerCheckpoint':stored['readerCheckpoint']} if processing and 'readerCheckpoint' in stored else {})}),version,job_id])
        action = 'document_field_confirmed' if payload.get('confirm') or payload.get('confirmEdited') or 'acceptReading' in payload else 'document_updated'
        metadata = {'count':len(fields),'fields':fields} if batch else fields[0]
        if 'acceptReading' in payload: metadata['acceptedReading']=payload['acceptReading']
        audit(request,actor,action,'documents',job_id,metadata)
    response = {'version':version,'pages':doc['pages'],'verification':doc['verification']}
    if not batch:
        page = doc['pages'][payload['page']]
        response.update(field=page['fields'][payload['field']],serviceLines=page.get('serviceLines',[]))
    return JsonResponse(response)
