"""Contract tests for the Django boundary, without touching a live database."""
import json
import uuid
from datetime import datetime, timezone
from contextlib import nullcontext
from unittest.mock import patch
from django.test import SimpleTestCase, RequestFactory, override_settings
from . import security, documents, accounts, urls

class DocumentFilterContracts(SimpleTestCase):
    def test_invalid_duplicate_filter_is_rejected(self):
        request = RequestFactory().get('/api/documents', {'duplicate': 'unknown'})
        with self.assertRaises(security.ApiError):
            documents.list_documents(request, uuid.uuid4())

    def test_duplicate_filter_applies_to_page_and_total(self):
        owner = uuid.uuid4()
        for choice in ('any', 'confirmed', 'possible'):
            request = RequestFactory().get('/api/documents', {
                'duplicate': choice, 'q': 'claim', 'source': 'batch', 'page': 2, 'size': 10})
            with patch.object(documents, 'query', return_value=[]) as rows, patch.object(
                    documents, 'one', return_value={'count': 0}) as count:
                documents.list_documents(request, owner)
                self.assertEqual(rows.call_args.args[1], [*count.call_args.args[1], 10, 10])
                self.assertIn(choice, count.call_args.args[1])
                self.assertIn(count.call_args.args[0].split('WHERE ', 1)[1], rows.call_args.args[0])


class ReadinessContracts(SimpleTestCase):
    def test_field_readiness_only_checks_visible_processing_documents(self):
        owner = uuid.uuid4()
        rows = [{'id': uuid.uuid4(), 'status': status}
                for status in ('processing', 'processing', 'queued', 'complete')]
        ids = [str(row['id']) for row in rows]
        with patch.object(documents.worker, 'call', return_value={'readyIds': [ids[0]]}) as call:
            documents.add_field_readiness(rows, owner)
            call.assert_called_once_with('/jobs/ready-fields', 'POST',
                                         {'ownerId': str(owner), 'ids': ids[:2]}, timeout=0.5)
            self.assertEqual([row.get('hasReadyFields') for row in rows], [True, False, None, None])
            documents.add_field_readiness(rows[2:], owner)
            self.assertEqual(call.call_count, 1)

    def test_document_list_survives_worker_restart(self):
        rows = [{'id': uuid.uuid4(), 'status': 'processing'}]
        with patch.object(documents.worker, 'call', side_effect=security.ApiError(503, 'Restarting')):
            documents.add_field_readiness(rows, uuid.uuid4())
        self.assertNotIn('hasReadyFields', rows[0])

    def test_health_accepts_load_balancer_target_host_but_requires_worker(self):
        with patch.object(urls, 'one', return_value={'db': 1}), \
             patch.object(urls.worker, 'call', side_effect=[{'status': 'ok'}, {'status': 'stopping'}]):
            self.assertEqual(self.client.get('/healthz', HTTP_HOST='10.0.0.8:4317').status_code, 200)
            self.assertEqual(self.client.get('/healthz', HTTP_HOST='10.0.0.8:4317').status_code, 503)
        self.assertEqual(self.client.post('/healthz', HTTP_HOST='10.0.0.8:4317').status_code, 405)
        self.assertEqual(self.client.get('/login', HTTP_HOST='10.0.0.8:4317').status_code, 400)

    def test_unavailable_worker_model_keeps_backend_unready(self):
        with patch.object(urls, 'one', return_value={'db':1}), \
             patch.object(urls.worker, 'call', side_effect=security.ApiError(503, 'Unavailable.')):
            self.assertEqual(self.client.get('/healthz', HTTP_HOST='10.0.0.8:4317').status_code, 503)

@override_settings(FRONTEND_ALLOWED_ORIGINS=frozenset({'https://frontend.example.invalid'}), LOCAL_READER=False)
class SplitFrontendCorsContracts(SimpleTestCase):
    def test_only_the_exact_frontend_origin_can_preflight(self):
        options = {'HTTP_HOST':'localhost','HTTP_ACCESS_CONTROL_REQUEST_METHOD':'POST',
                   'HTTP_ACCESS_CONTROL_REQUEST_HEADERS':'content-type, x-csrf-token, x-batch-id'}
        origin = 'https://frontend.example.invalid'
        allowed = self.client.options('/api/documents', HTTP_ORIGIN=origin, **options)
        self.assertEqual(allowed.status_code, 204)
        self.assertEqual(allowed.headers['Access-Control-Allow-Origin'], origin)
        self.assertEqual(allowed.headers['Access-Control-Allow-Credentials'], 'true')
        denied = self.client.options('/api/documents', HTTP_ORIGIN='https://different.example.invalid', **options)
        self.assertEqual(denied.status_code, 403)
        self.assertNotIn('Access-Control-Allow-Origin', denied.headers)
        options['HTTP_ACCESS_CONTROL_REQUEST_HEADERS'] = 'x-worker-token'
        denied = self.client.options('/api/documents', HTTP_ORIGIN=origin, **options)
        self.assertEqual(denied.status_code, 403)
        self.assertNotIn('Access-Control-Allow-Origin', denied.headers)

    def test_cors_does_not_grant_a_session(self):
        response = self.client.get('/api/documents', HTTP_HOST='localhost', HTTP_ORIGIN='https://frontend.example.invalid')
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.headers['Access-Control-Allow-Origin'], 'https://frontend.example.invalid')

@override_settings(LOCAL_READER=False)
class OcrPreferenceContracts(SimpleTestCase):
    def test_key_updates_require_session_and_csrf_and_use_only_the_actor_id(self):
        url = '/api/settings/ocr'
        self.assertEqual(self.client.get(url).status_code, 401)
        actor = {'id': uuid.uuid4(), 'csrf': 'test-csrf', 'role': 'user', 'must_change_password': False}
        payload = {'enabled': True, 'apiKey': 'test-key'}
        headers = {'HTTP_ORIGIN': security.settings.APP_ORIGIN, 'HTTP_X_CSRF_TOKEN': 'test-csrf'}
        with patch.object(security, 'identify', return_value=actor), patch.object(urls.worker, 'call') as worker:
            self.assertEqual(self.client.patch(url, payload, content_type='application/json').status_code, 403)
            self.assertEqual(self.client.patch(url, {**payload, 'userId': 'another-user'}, content_type='application/json', **headers).status_code, 400)
            self.assertEqual(self.client.patch(url, {**payload, 'apiKey': 'invalid key'}, content_type='application/json', **headers).status_code, 400)
            worker.assert_not_called()
            worker.return_value = {'enabled': True, 'hasKey': True}
            response = self.client.patch(url, payload, content_type='application/json', **headers)
            self.assertEqual(response.status_code, 200)
            self.assertNotContains(response, 'test-key')
            worker.assert_called_once_with(f"/ocr-preferences/{actor['id']}", 'PATCH', payload, timeout=20, allowed_errors=(409,))

class AuthenticationContracts(SimpleTestCase):
    def setUp(self):
        self.factory=RequestFactory()
    def test_unsupported_auth_methods_have_allow_header(self):
        for path in ('login', 'logout', 'password'):
            response = self.client.get('/api/auth/'+path)
            self.assertEqual(response.status_code, 405)
            self.assertEqual(response.headers['Allow'], 'POST')
        self.assertEqual(self.client.get('/api/auth/unknown').status_code, 404)
    def test_pending_account_cannot_use_legacy_shared_password(self):
        legacy = 'QaOnly-shared-42'
        user = {'id': uuid.uuid4(), 'active': True, 'must_change_password': True,
                'password_hash': security.password_hash(legacy)}
        request = self.factory.post('/api/auth/login',
                                    {'username': 'qa_user', 'password': legacy},
                                    content_type='application/json', HTTP_ORIGIN=security.settings.APP_ORIGIN)
        with patch.dict(security.os.environ, {'TEMPORARY_PASSWORD': legacy}), \
             patch.object(security.transaction, 'atomic', side_effect=nullcontext), \
             patch.object(security, 'rate_limit', return_value=1), \
             patch.object(security, 'one', return_value=user), \
             patch.object(security, 'audit'), patch.object(security, 'new_session') as session:
            with self.assertRaises(security.ApiError) as error:
                security.auth(request, 'login')
        self.assertEqual(error.exception.status, 401)
        session.assert_not_called()
    def test_existing_node_argon2_hash_format_is_accepted(self):
        hashed=security.password_hash('Migration!Example42')
        self.assertTrue(hashed.startswith('$argon2id$v=19$m=65536,t=3,p=1$'))
        self.assertTrue(security.password_verify(hashed,'Migration!Example42'))
        node_format=hashed.replace('m=65536,t=3,p=1','m=65536,p=1,t=3')
        self.assertTrue(security.password_verify(node_format,'Migration!Example42'))
        self.assertFalse(security.password_verify(hashed,'incorrect'))
    def test_csrf_rejects_cross_origin_and_missing_token(self):
        actor={'csrf':'expected','must_change_password':False,'role':'user'}
        with patch.object(security,'identify',return_value=actor):
            for headers in ({},{'HTTP_ORIGIN':'https://evil.invalid','HTTP_X_CSRF_TOKEN':'expected'}):
                with self.assertRaises(security.ApiError) as error:
                    security.require_user(self.factory.post('/api/documents',**headers))
                self.assertEqual(error.exception.status,403)
    def test_forced_change_and_admin_role_are_enforced(self):
        with patch.object(security,'identify',return_value={'must_change_password':True,'role':'user'}):
            with self.assertRaises(security.ApiError) as error: security.require_user(self.factory.get('/api/documents'))
            self.assertEqual(error.exception.message,'PASSWORD_CHANGE_REQUIRED')
        with patch.object(security,'identify',return_value={'must_change_password':False,'role':'user'}):
            with self.assertRaises(security.ApiError): security.require_user(self.factory.get('/api/admin/users'),admin=True)
    def test_existing_session_cookie_and_csrf_digest_are_compatible(self):
        token='a'*64
        actor={'active':True}
        request=self.factory.get('/api/auth/me');request.COOKIES[security.cookie_name]=token
        with patch.object(security,'one',return_value=actor),patch.object(security,'query'):
            self.assertEqual(security.identify(request)['csrf'],security.digest('csrf:'+token))
    def test_invalid_account_and_pagination_input(self):
        with self.assertRaises(security.ApiError): accounts.account_input({'username':'bad','full_name':'Name','role':'user','active':'true'})
        for value in ('-1','1.5','100001','1;drop'):
            with self.assertRaises(security.ApiError): accounts.pagination(self.factory.get('/api/documents',{'page':value}))

class DocumentContracts(SimpleTestCase):
    def setUp(self): self.factory=RequestFactory()
    def test_cancel_succeeds_when_worker_is_down(self):
        job_id, owner_id = uuid.uuid4(), uuid.uuid4()
        actor = {'id': owner_id}
        with patch.object(documents.transaction, 'atomic', side_effect=nullcontext), \
                patch.object(documents, 'one', return_value={'status': 'processing'}) as delete, \
                patch.object(documents, 'audit') as audit, \
                patch.object(documents.worker, 'call', side_effect=security.ApiError(503, 'Offline')) as cancel:
            response = documents.documents(self.factory.delete('/api/documents/'+str(job_id)), actor, str(job_id))
        self.assertEqual(response.status_code, 200)
        self.assertIn('owner_id=%s', delete.call_args.args[0])
        self.assertEqual(delete.call_args.args[1], [job_id, owner_id])
        cancel.assert_called_once_with('/jobs/'+str(job_id), 'DELETE')
        self.assertEqual(audit.call_args.args[2], 'document_deleted')

    def test_other_owner_does_not_reach_worker(self):
        with patch.object(documents,'one',return_value=None),patch.object(documents.worker,'call') as call:
            with self.assertRaises(security.ApiError) as error:
                documents.documents(self.factory.get('/api/documents/x'),{'id':uuid.uuid4()},str(uuid.uuid4()))
            self.assertEqual(error.exception.status,404);call.assert_not_called()

    def test_batch_lookup_is_scoped_to_the_owner(self):
        batch_id, owner_id = uuid.uuid4(), uuid.uuid4()
        request = self.factory.get('/api/documents', {'batch': str(batch_id)})
        with patch.object(documents, 'query', return_value=[]) as query:
            response = documents.documents(request, {'id': owner_id})
        self.assertEqual(json.loads(response.content), {'rows': []})
        sql, params = query.call_args.args
        self.assertIn('owner_id=%s AND batch_id=%s', sql)
        self.assertEqual(params, [owner_id, batch_id])

    def test_batch_cancel_does_not_delete_a_completed_document(self):
        job_id, owner_id = uuid.uuid4(), uuid.uuid4()
        request = self.factory.delete(f'/api/documents/{job_id}?pending=1')
        with (
            patch.object(documents.transaction, 'atomic', side_effect=nullcontext),
            patch.object(documents, 'one', side_effect=[None, {'exists': 1}]) as one,
            patch.object(documents.worker, 'call') as worker_call,
        ):
            with self.assertRaises(security.ApiError) as error:
                documents.documents(request, {'id': owner_id}, str(job_id))
        self.assertEqual(error.exception.status, 409)
        self.assertIn("status IN ('queued','processing')", one.call_args_list[0].args[0])
        worker_call.assert_not_called()

    def test_batch_retry_preserves_the_document_id_when_worker_is_down(self):
        job_id, owner_id = uuid.uuid4(), uuid.uuid4()
        request = self.factory.post(f'/api/documents/{job_id}/retry')
        checkpoint = {'a'*64: {'state': 'read', 'text': 'synthetic'}}
        database_rows = [{'name': 'claim.pdf', 'status': 'error',
                          'result': {'pipelineMode': 'parallel-three-reader', 'readerCheckpoint': checkpoint}},
                         {'count': 0, 'owner_count': 0}, {'id': job_id}]
        with (
            patch.object(documents.transaction, 'atomic', side_effect=nullcontext),
            patch.object(documents, 'one', side_effect=database_rows) as one,
            patch.object(documents, 'query'),
            patch.object(documents, 'audit'),
            patch.object(documents.worker, 'call', side_effect=security.ApiError(503, 'Offline')),
        ):
            response = documents.documents(request, {'id': owner_id}, f'{job_id}/retry')
        self.assertEqual(response.status_code, 202)
        self.assertEqual(json.loads(response.content), {'id': str(job_id)})
        self.assertIn("status='error'", one.call_args.args[0])
        self.assertEqual(one.call_args.args[1][1:], [job_id, owner_id])
        reset = documents.decoded(one.call_args.args[1][0])
        self.assertEqual(reset['pipelineMode'], 'parallel-three-reader')
        self.assertEqual(reset['readerCheckpoint'], checkpoint)

    def test_internal_reader_checkpoints_are_not_public(self):
        row = {'id': uuid.uuid4(), 'name': 'claim.pdf', 'sha256': 'a'*64,
               'status': 'processing', 'version': 0,
               'result': {'pipelineMode': 'parallel-three-reader', 'readerCheckpoint': {'private': 'evidence'}}}
        public = documents.document(row)
        self.assertNotIn('readerCheckpoint', public)
        self.assertEqual(public['pipelineMode'], 'parallel-three-reader')

    def test_owner_limit_preserves_capacity_for_other_members(self):
        owner_id = uuid.uuid4()
        with patch.dict(documents.os.environ, {'MAX_QUEUED_DOCUMENTS': '10', 'MAX_PENDING_DOCUMENTS_PER_USER': '2'}), patch.object(
            documents, 'one', return_value={'count': 2, 'owner_count': 2},
        ) as count:
            with self.assertRaises(security.ApiError) as error:
                documents.ensure_queue_space(owner_id)
        self.assertEqual(error.exception.status, 429)
        self.assertIn('Your pending uploads', error.exception.message)
        self.assertEqual(count.call_args.args[1], [owner_id])

    def test_database_result_overrides_stale_json_status_and_version(self):
        row={'id':uuid.uuid4(),'name':'claim.pdf','sha256':'a'*64,'status':'complete','version':4,'result':json.dumps({'status':'queued','version':0,'pages':[]})}
        result=documents.document(row)
        self.assertEqual(result['status'],'complete');self.assertEqual(result['version'],4)

    def test_document_timestamp_can_be_forwarded_to_worker_as_json(self):
        row = {
            'id': uuid.uuid4(), 'name': 'claim.pdf', 'sha256': 'a' * 64,
            'status': 'complete', 'version': 4, 'result': {'pages': []},
            'created_at': datetime(2026, 1, 2, 3, 4, 5, 678901, tzinfo=timezone.utc),
        }
        document = json.loads(json.dumps(documents.document(row)))
        self.assertEqual(document['created_at'], '2026-01-02T03:04:05.678Z')
    def test_invalid_upload_never_reaches_database(self):
        request=self.factory.post('/api/documents',b'not a pdf',content_type='application/pdf')
        with patch.object(documents,'query') as query:
            with self.assertRaises(security.ApiError) as error: documents.documents(request,{'id':uuid.uuid4()})
            self.assertEqual(error.exception.status,400);query.assert_not_called()

    @override_settings(PRODUCTION=True)
    @patch.object(documents,'check_page_count')
    def test_production_upload_queues_without_querying_api_preferences(self,check_pages):
        owner_id=uuid.uuid4()
        request=self.factory.post('/api/documents',b'%PDF-1.7',content_type='application/pdf')
        with patch.object(documents.worker,'call',return_value={'canProcess':False}) as calls, \
             patch.object(documents.transaction,'atomic',side_effect=nullcontext), \
             patch.object(documents,'one',return_value=None), \
             patch.object(documents,'query'), patch.object(documents,'ensure_queue_space'), \
             patch.object(documents,'audit'):
            response=documents.documents(request,{'id':owner_id})
        self.assertEqual(response.status_code,202)
        check_pages.assert_called_once()
        self.assertEqual(calls.call_count,1)
        self.assertEqual(calls.call_args.args[0],'/jobs')

    def test_poll_requests_compact_live_status_and_gets_full_result_on_completion(self):
        owner = {'id': uuid.uuid4()}
        job_id = uuid.uuid4()
        request = self.factory.get(f'/api/documents/{job_id}?progress=1')
        row = {'id': job_id, 'name': 'claim.pdf', 'sha256': 'a'*64, 'version': 1,
               'status': 'processing', 'created_at': None, 'batch_id': None, 'result': {}}
        with patch.object(documents, 'one', return_value=row), patch.object(
            documents.worker, 'call', return_value={'active': True, 'document': {'status': 'processing', 'completed': 1}}
        ) as worker:
            progress = json.loads(documents.documents(request, owner, str(job_id)).content)
        worker.assert_called_once_with(f'/jobs/{job_id}?progress=1')
        self.assertEqual(progress['completed'], 1)
        self.assertNotIn('pages', progress)
        complete = {**row, 'status': 'complete', 'result': {'pages': [{'number': 1}]}}
        with patch.object(documents, 'one', side_effect=[row, complete]), patch.object(
            documents.worker, 'call', return_value={'active': False}
        ):
            result = json.loads(documents.documents(request, owner, str(job_id)).content)
        self.assertEqual(result['pages'], [{'number': 1}])

    def test_bulk_corrections_validate_and_persist_once(self):
        owner = {'id': uuid.uuid4()}
        job_id = uuid.uuid4()
        initial = {'pages': [{'fields': [
            {'group': 'Patient', 'label': 'Name', 'value': 'First'},
            {'group': 'Patient', 'label': 'City', 'value': 'Old Town'},
        ]}], 'verification': {}}
        row = {'id': job_id, 'name': 'claim.pdf', 'sha256': 'a'*64, 'version': 2,
               'status': 'complete', 'result': json.dumps(initial)}
        changes = [{'page': 0, 'field': 0, 'value': 'Second'}, {'page': 0, 'field': 1, 'value': 'New Town'}]
        path = f'/api/documents/{job_id}'
        request = self.factory.patch(path, {'version': 2, 'changes': changes}, content_type='application/json')
        with patch.object(documents.transaction, 'atomic', side_effect=nullcontext), patch.object(
            documents, 'one', return_value=row
        ) as load, patch.object(documents.worker, 'call', side_effect=lambda _, __, doc: doc) as verify, patch.object(
            documents, 'query'
        ) as write, patch.object(documents, 'audit') as audit:
            result = json.loads(documents.documents(request, owner, str(job_id)).content)
        self.assertEqual([field['value'] for field in result['pages'][0]['fields']], ['Second', 'New Town'])
        self.assertEqual(result['version'], 3)
        self.assertEqual(load.call_count, 1)
        self.assertEqual(verify.call_count, 1)
        self.assertEqual(write.call_count, 1)
        self.assertEqual(audit.call_args.args[-1]['count'], 2)

        invalid = [{'version': 1, 'changes': changes}, {'version': 2, 'changes': [changes[0], changes[0]]},
                   {'version': 2, 'changes': [changes[0], {**changes[1], 'field': 200}]}]
        for payload, status in zip(invalid, [409, 400, 400]):
            with self.subTest(payload=payload), patch.object(documents.transaction, 'atomic', side_effect=nullcontext), patch.object(
                documents, 'one', return_value=row
            ), patch.object(documents.worker, 'call') as verify, patch.object(documents, 'query') as write:
                request = self.factory.patch(path, payload, content_type='application/json')
                with self.assertRaises(security.ApiError) as error:
                    documents.documents(request, owner, str(job_id))
            self.assertEqual(error.exception.status, status)
            verify.assert_not_called()
            write.assert_not_called()


class AcceptOcrReadingContracts(SimpleTestCase):
    def test_edited_value_can_be_saved_and_confirmed_atomically(self):
        field={'group':'Patient','label':'Patient name','value':'OCR name','ocrComparison':{'agreed':False,'readings':[]}}
        doc={'pages':[{'fields':[field]}]}
        result=documents.apply_correction(doc,{'page':0,'field':0,'value':'Correct name','confirmEdited':True,'version':1})
        self.assertEqual(result['value'],'Correct name')
        self.assertTrue(result['manuallyConfirmed'])
        self.assertTrue(result['userEdited'])
        self.assertFalse(result['ocrComparison']['agreed'])
        for extra in [{'version':None},{'value':'  '},{'confirm':True},{'confirmEdited':'true'}]:
            with self.assertRaises(security.ApiError):
                documents.apply_correction(doc,{'page':0,'field':0,'value':'New','confirmEdited':True,'version':1,**extra})

    def test_accepts_saved_reader_atomically_and_preserves_evidence(self):
        reading={'state':'read','text':' 00123 ','normalizedValue':'00123','reader':'Tesseract'}
        field={'group':'Service 1','label':'CPT / HCPCS','value':'','ocrComparison':{'readings':[reading]}}
        doc={'pages':[{'fields':[field],'serviceLines':[{'line':1,'values':['']*12}]}]}
        result=documents.apply_correction(doc,{'page':0,'field':0,'acceptReading':0,'version':1})
        self.assertEqual(result['value'],'00123')
        self.assertTrue(result['manuallyConfirmed'])
        self.assertEqual(result['acceptedReading'],0)
        self.assertEqual(result['ocrComparison']['readings'],[reading])
        self.assertEqual(doc['pages'][0]['serviceLines'][0]['values'][4],'00123')
        documents.apply_correction(doc,{'page':0,'field':0,'value':'00999'})
        self.assertNotIn('acceptedReading',field)
        self.assertNotIn('manuallyConfirmed',field)

    def test_rejects_missing_unavailable_and_client_supplied_values(self):
        doc={'pages':[{'fields':[{'group':'Patient','label':'Patient name','value':'',
            'ocrComparison':{'readings':[{'state':'unavailable','text':''}]}}]}]}
        base={'page':0,'field':0,'acceptReading':0,'version':1}
        for change in [base,{**base,'acceptReading':-1},{**base,'acceptReading':True},
                       {**base,'acceptReading':7},{**base,'value':'invented'},
                       {**base,'confirm':True},{k:v for k,v in base.items() if k!='version'}]:
            with self.subTest(change=change), self.assertRaises(security.ApiError):
                documents.apply_correction(doc,change)
        self.assertEqual(doc['pages'][0]['fields'][0]['value'],'')


class ProcessingCorrectionContracts(SimpleTestCase):
    def test_completed_field_can_be_saved_during_processing_without_losing_checkpoints(self):
        owner={'id':uuid.uuid4()}; job_id=uuid.uuid4()
        field={'group':'Patient','label':'Patient name','value':'OCR NAME','fieldReady':True}
        row={'id':job_id,'name':'test.pdf','sha256':'a'*64,'version':2,'status':'processing',
             'result':{'readerCheckpoint':{'key':{'state':'read','text':'evidence'}}}}
        live={'status':'processing','fieldSequence':True,'pages':[{'number':1,'fields':[field]}]}
        request=RequestFactory().patch('/api/documents/'+str(job_id),{'page':0,'field':0,'value':'USER NAME','version':2},content_type='application/json')
        def call(path,*args):
            if path.startswith('/jobs/'): return {'active':True,'document':live}
            return {**args[1],'verification':{}}
        with patch.object(documents.transaction,'atomic',side_effect=nullcontext), patch.object(documents,'one',return_value=row), patch.object(documents.worker,'call',side_effect=call), patch.object(documents,'query') as write, patch.object(documents,'audit'):
            result=json.loads(documents.correct(request,owner,str(job_id)).content)
        saved=documents.decoded(write.call_args.args[1][0])
        self.assertEqual(result['version'],3)
        self.assertEqual(saved['fieldCorrections']['0:0']['field']['value'],'USER NAME')
        self.assertEqual(saved['readerCheckpoint'],row['result']['readerCheckpoint'])
        self.assertNotIn('fieldCorrections',result)
        later={'pages':[{'fields':[{'group':'Patient','label':'Patient name','value':'LATE OCR'}]}]}
        documents.merge_field_corrections(later,saved['fieldCorrections'])
        self.assertEqual(later['pages'][0]['fields'][0]['value'],'USER NAME')

    def test_pending_field_and_stale_version_cannot_be_edited(self):
        owner={'id':uuid.uuid4()}; job_id=uuid.uuid4()
        row={'id':job_id,'name':'test.pdf','sha256':'a'*64,'version':2,'status':'processing','result':{}}
        live={'status':'processing','fieldSequence':True,'pages':[{'fields':[{'group':'Patient','label':'Name','fieldReady':False}]}]}
        for version in [1,2]:
            request=RequestFactory().patch('/api/documents/'+str(job_id),{'page':0,'field':0,'value':'USER','version':version},content_type='application/json')
            with patch.object(documents.transaction,'atomic',side_effect=nullcontext), patch.object(documents,'one',return_value=row), patch.object(documents.worker,'call',return_value={'active':True,'document':live}), patch.object(documents,'query') as write:
                with self.assertRaises(security.ApiError) as error: documents.correct(request,owner,str(job_id))
                self.assertEqual(error.exception.status,409);write.assert_not_called()

class PortalControls(SimpleTestCase):
    def test_page_limit_before_admission(self):
        from io import BytesIO
        import pypdfium2 as pdf
        with pdf.PdfDocument.new() as doc:
            for i in range(31):
                doc.new_page(50,50).close()
                if i>=29:
                    buf=BytesIO()
                    doc.save(buf)
                    if i==29:
                        documents.check_page_count(buf.getvalue())
                    else:
                        with self.assertRaisesMessage(security.ApiError,'30 pages'):
                            documents.check_page_count(buf.getvalue())

    @override_settings(PRODUCTION=True)
    def test_external_api_denied_before_dispatch(self):
        with patch.dict('os.environ',{'ALLOW_PERSONAL_AI_KEYS':'0'}),patch('backend.manual_ai.worker.call') as call:
            for endpoint,data in [('connections',{'provider':'gemini','apiKey':'fake'}),('checks',{'method':'api'})]:
                req=RequestFactory().post('/',data,content_type='application/json')
                with self.assertRaises(security.ApiError) as exc:
                    urls.manual_ai(req,{'id':uuid.uuid4()},endpoint)
                self.assertEqual(exc.exception.status,403)
            call.assert_not_called()

    @override_settings(PRODUCTION=True)
    def test_cross_site_requires_explicit_opt_in(self):
        with patch.dict('os.environ',{'CROSS_SITE_SESSION':'1'}):
            cookie=security.session_response({},'fake').cookies[security.cookie_name]
            self.assertEqual(cookie['samesite'],'None')
            self.assertTrue(cookie['secure'])

    def test_preview_revalidates_owner_even_on_cache_hit(self):
        actor={'id':uuid.uuid4()}
        path=str(uuid.uuid4())+'/page-1.png'
        with patch.object(documents,'one',return_value={'data':b'preview'}) as fetch:
            first=documents.documents(RequestFactory().get('/'),actor,path)
            cached=RequestFactory().get('/',HTTP_IF_NONE_MATCH=first['ETag'])
            self.assertEqual(documents.documents(cached,actor,path).status_code,304)
            fetch.return_value=None
            with self.assertRaises(security.ApiError):
                documents.documents(cached,actor,path)

class LoginThrottleContracts(SimpleTestCase):
    def test_distributed_attempts_have_a_shared_cooldown(self):
        with patch.object(security.transaction, 'atomic', side_effect=nullcontext), \
             patch.object(security, 'rate_limit', side_effect=[1,1,21,1,1,22,1,1,23]), \
             patch.object(security, 'one', side_effect=[{'key':'ok'},None,{'key':'ok'}]) as check:
            waits = [security.login_delay('qa_user', f'192.0.2.{n}') for n in range(1,4)]
            self.assertEqual(waits, [0,15,0])
            self.assertEqual(check.call_args_list[0].args[1],check.call_args_list[1].args[1])

    def test_one_blocked_source_cannot_consume_account_slots(self):
        with patch.object(security.transaction, 'atomic', side_effect=nullcontext), \
             patch.object(security, 'rate_limit', side_effect=[11,11]):
            self.assertEqual(security.login_delay('qa_user','192.0.2.1'),900)

    def test_throttled_requests_skip_expensive_password_work(self):
        request = RequestFactory().post('/api/auth/login',{'username':'qa_user','password':'test'},
                                        content_type='application/json', HTTP_ORIGIN=security.settings.APP_ORIGIN)
        with patch.object(security,'login_delay',return_value=15), patch.object(security,'audit'), \
             patch.object(security,'password_verify') as verify:
            response=security.auth(request,'login')
            self.assertEqual(response.status_code,429)
            self.assertEqual(response['Retry-After'],'15')
            verify.assert_not_called()
