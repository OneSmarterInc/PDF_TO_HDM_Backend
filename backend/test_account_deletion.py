from contextlib import nullcontext
from unittest.mock import patch
from uuid import uuid4

from django.test import RequestFactory, SimpleTestCase

from . import accounts, security


class DeleteAccountTests(SimpleTestCase):
    def setUp(self):
        self.actor = {'id': uuid4(), 'role': 'admin'}
        self.target = uuid4()
        self.request = RequestFactory().delete('/api/admin/users/' + str(self.target))

    def delete(self):
        return accounts.accounts(self.request, self.actor, 'users/' + str(self.target))

    def test_self_delete(self):
        self.target = self.actor['id']
        with self.assertRaises(security.ApiError) as error:
            self.delete()
        self.assertEqual(error.exception.status, 409)

    def test_block_unsafe_deletion(self):
        member = {'role': 'user', 'active': True}
        for responses, status in [
            ([None], 404),
            ([{'role': 'admin', 'active': True}, None], 409),
            ([member, None], 403),
            ([member, self.actor, {'id': uuid4()}], 409),
        ]:
            with self.subTest(status=status), patch.object(accounts.transaction, 'atomic', return_value=nullcontext()), \
                    patch.object(accounts, 'one', side_effect=responses), patch.object(accounts, 'query') as sql, \
                    patch.object(accounts, 'audit') as log, self.assertRaises(security.ApiError) as error:
                self.delete()
            self.assertEqual(error.exception.status, status)
            self.assertFalse(any('DELETE FROM' in call.args[0] for call in sql.call_args_list))
            log.assert_not_called()

    def test_delete_another_admin_and_audit(self):
        target = {'role': 'admin', 'active': True}
        with patch.object(accounts.transaction, 'atomic', return_value=nullcontext()), \
                patch.object(accounts, 'one', side_effect=[target, self.actor, self.actor, None]), \
                patch.object(accounts, 'query') as sql, patch.object(accounts, 'audit') as log:
            self.assertEqual(self.delete().status_code, 200)
            sql.assert_called_with('DELETE FROM users WHERE id=%s', [self.target])
            log.assert_called_once_with(self.request, self.actor, 'user_deleted', 'users', self.target, target)
