import json
from unittest.mock import patch
from django.test import SimpleTestCase, RequestFactory
from .manual_ai import manual_ai
from .security import ApiError

class ManualAiBoundaryTests(SimpleTestCase):
    def setUp(self):
        self.factory=RequestFactory()
        self.actor={'id':'11111111-1111-4111-8111-111111111111'}

    def test_owner_is_taken_from_authenticated_actor(self):
        data={'documentId':'22222222-2222-4222-8222-222222222222','page':0,'field':1,'method':'local'}
        request=self.factory.post('/api/ai/checks',json.dumps(data),content_type='application/json')
        with patch('backend.manual_ai.worker.call',return_value={'id':'job','status':'queued'}) as call:
            response=manual_ai(request,self.actor,'checks')
            self.assertEqual(response.status_code,202)
            self.assertEqual(call.call_args.args[0],'/manual-ai/'+self.actor['id']+'/checks')

    def test_cannot_supply_owner_or_source_image(self):
        for extra in ['ownerId','image','bbox']:
            request=self.factory.post('/api/ai/checks',json.dumps({extra:'untrusted'}),content_type='application/json')
            with self.assertRaises(ApiError) as error:
                manual_ai(request,self.actor,'checks')
            self.assertEqual(error.exception.status,400)

    def test_key_validation_errors_are_allowed_through(self):
        request=self.factory.post('/api/ai/connections',json.dumps({'provider':'gemini','apiKey':'fake'}),content_type='application/json')
        with patch('backend.manual_ai.worker.call',side_effect=ApiError(409,'Invalid key')):
            with self.assertRaises(ApiError) as error:
                manual_ai(request,self.actor,'connections')
            self.assertEqual(error.exception.status,409)
