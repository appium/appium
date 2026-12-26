"""Offline tests. Run python3 -B -m unittest from scripts/."""
import csv
import io
import tempfile
import unittest
from argparse import Namespace
from pathlib import Path
from unittest.mock import patch

import payout as p


class PayoutTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        home = Path(tmp.name)
        self.api = self.mock(patch.object(p, 'api'))
        self.mock(patch.object(Path, 'home', return_value=home))
        self.out = self.mock(patch('sys.stdout', new=io.StringIO()))
        self.a = Namespace(action='review', mode='contributors', submit_self=False, month='2030-03', payouts=str(home / 'summary.csv'),
                           details=str(home / 'detail.csv'), only=None, merge=None, copy=None, approved=None)
        self.row = ['2030-3', 'Example', 'example-account', '$13.96', '$13.96', '']
        self.pr = 'https://github.com/appium/example/pull/42'
        self.detail = ['2030-03', 'example', 'S', '$25.00', '$13.96', self.pr]
        self.inputs([self.row], [self.detail])

    def mock(self, obj):
        self.addCleanup(obj.stop)
        return obj.start()

    def inputs(self, summary, detail):
        for i, (file, rows) in enumerate([(self.a.payouts, summary), (self.a.details, detail)]):
            with open(file, 'w', newline='') as stream:
                csv.writer(stream).writerows([p.HEADERS[i], *rows])

    def approve(self):
        self.a.approved = p.review(self.a, *p.prepare(self.a))
        self.a.action = 'invite'

    def test_review_and_changes(self):
        p.run(self.a)
        self.assertIn('Total 1 $13.96', self.out.getvalue())
        self.approve()
        self.a.copy = Path.home() / 'copy.json'
        self.a.copy.write_text('{"example":{"title":"2030-03 revised"}}')
        with self.assertRaises(ValueError):
            p.run(self.a)
        self.api.assert_not_called()

    def test_exclusions(self):
        for idx, value in [(2, '#N/A'), (5, 'hold'), (5, p.BASE + '123'), (3, '$13.95'), (4, '$0')]:
            row = self.row.copy()
            row[idx] = value
            self.inputs([row], [self.detail])
            self.assertFalse(p.prepare(self.a)[0])

    def test_duplicate_outside_selection(self):
        other = self.detail.copy()
        other[1] = 'other'
        self.inputs([self.row], [self.detail, other])
        self.a.only = ['example']
        self.assertFalse(p.prepare(self.a)[0])

    def test_merge(self):
        self.inputs([self.row, self.row], [self.detail, self.detail[:-1] + ['']])
        self.assertFalse(p.prepare(self.a)[0])
        self.a.merge = ['example']
        x = p.prepare(self.a)[0][0]
        self.assertEqual((x['amount'], x['rows'], x['missing']), (2792, [2, 3], 1))

    def test_draft_duplicate(self):
        self.approve()
        draft = dict(status='DRAFT', legacyId=12, description='2030-3 contribution payout',
                     draft={'payee': {'slug': self.row[2]}}, payee={'slug': 'inviter'}, items=[])
        self.api.side_effect = [{'account': {'slug': self.row[2]}},
                                {'expenses': {'totalCount': 1, 'nodes': [draft]}}]
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            p.run(self.a)
        self.assertEqual(self.api.call_count, 2)

    def test_interruption(self):
        self.approve()
        with patch.object(p, 'preflight'):
            self.api.side_effect = TimeoutError
            with self.assertRaises(TimeoutError):
                p.run(self.a)
            with self.assertRaisesRegex(ValueError, 'local attempt'):
                p.run(self.a)
            self.api.assert_called_once()

    def test_verified_link(self):
        self.approve()
        expense = dict(status='DRAFT', description='2030-03 contribution payout', type='INVOICE',
                       draft={'payee': {'slug': self.row[2]}, 'items': [{'description': 'PR contributions: ' + self.pr}]},
                       amountV2={'value': 13.96, 'currency': 'USD'})
        self.api.side_effect = [{'account': {'slug': self.row[2]}},
                                *[{'expenses': {'totalCount': 0, 'nodes': []}}] * 3,
                                {'draftExpenseAndInviteUser': {'legacyId': 123, 'status': 'DRAFT'}},
                                {'expense': expense}]
        p.run(self.a)
        call = self.api.call_args_list[-2]
        self.assertEqual(call.kwargs['expense']['items'][0]['amountV2']['valueInCents'], 1396)
        self.a.action = 'links'
        self.a.payouts = None
        p.run(self.a)
        self.assertIn(p.BASE + '123 DRAFT original cells F2', self.out.getvalue())


    def tc(self):
        self.a.mode = 'committers'
        self.a.details = None
        self.a.accounts = Path.home() / 'accounts.json'
        self.a.accounts.write_text('{"self":"owner","accounts":{"alice":"guest","bob":"owner"}}')
        with open(self.a.payouts, 'w', newline='') as stream:
            csv.writer(stream).writerows([p.HEADERS[2],
                ['2030-3', 'Alice', '1.5', '$50.10', '', ''],
                ['2030-03', 'Bob', '12', '$1,000.50', '$1,000.50', ''],
                ['2030-3', 'Unknown', '5', '$10', '', '']])

    def test_tc_review(self):
        self.tc()
        p.run(self.a)
        out = self.out.getvalue()
        for text in ('Inviting 1 $50.10', 'Total 2 $1,050.60', 'Hold self', '1.5', 'Excluded Unknown', p.GOV):
            self.assertIn(text, out)
        self.api.assert_not_called()

    def test_tc_changed_mapping(self):
        self.tc()
        self.approve()
        self.a.accounts.write_text('{"self":"owner","accounts":{"alice":"other","bob":"owner"}}')
        with self.assertRaisesRegex(ValueError, 'changed review'):
            p.run(self.a)
        self.api.assert_not_called()

    def test_tc_invite(self):
        self.tc()
        self.approve()
        self.api.side_effect = [{'loggedInAccount': {'slug': 'owner'}},
                                {'draftExpenseAndInviteUser': {'legacyId': 77, 'status': 'DRAFT'}}]
        with patch.object(p, 'preflight'), patch.object(p, 'verify', return_value='DRAFT'):
            p.run(self.a)
        self.assertEqual(self.api.call_count, 2)
        self.assertEqual(self.api.call_args.args[0], p.MUTATION)
        self.assertEqual(self.api.call_args.kwargs['expense']['payee']['slug'], 'guest')

    def test_tc_self(self):
        self.tc()
        self.a.only = ['bob']
        self.a.submit_self = True
        with patch.object(p, 'setting', return_value='fake-public-id'):
            self.approve()
            with self.assertRaises(ValueError):
                p.run(self.a)
            self.api.assert_not_called()
            self.a.action = 'submit-self'
            self.api.return_value = {'loggedInAccount': {'slug': 'guest'}}
            with self.assertRaisesRegex(ValueError, 'Signed-in'):
                p.run(self.a)
            self.api.side_effect = [{'loggedInAccount': {'slug': 'owner'}},
                                    {'createExpense': {'legacyId': 78, 'status': 'PENDING'}}]
            with patch.object(p, 'preflight'), patch.object(p, 'verify', return_value='PENDING'):
                p.run(self.a)
            self.assertEqual(self.api.call_args.args[0], p.SELF)
            expense = self.api.call_args.kwargs['expense']
            self.assertEqual(expense['payoutMethod']['publicId'], 'fake-public-id')
            self.assertEqual(expense['items'][0]['amountV2']['valueInCents'], 100050)

    def check_links(self, kind):
        x = p.prepare(self.a)[0][0]
        root = Path.home()
        self.a.approved = 'approved'
        self.a.payouts = 'https://docs.google.com/spreadsheets/d/test/edit#gid=0'
        entry = dict(record=x, review='approved', mode=self.a.mode, sheet=['test', 0])
        p.save(root / 'guest.json', dict(entry, id=77, verified=True))
        p.save(root / 'pending.json', entry)
        row = x['source'][0][0].copy()
        with patch.object(p, 'read_rows', return_value={'user': [row]}) as read:
            self.a.action = 'sheet-plan'
            p.sheet_links(self.a, root)
            read.assert_called_with(self.a.payouts, kind, self.a.month)
            self.assertIn('Check in Firefox', self.out.getvalue())
            self.a.action = 'sheet-verify'
            with self.assertRaisesRegex(ValueError, 'not yet visible'):
                p.sheet_links(self.a, root)
            row[6] = 'hold'
            with self.assertRaisesRegex(ValueError, 'Occupied'):
                p.sheet_links(self.a, root)
            row[6] = p.BASE + '77'
            p.sheet_links(self.a, root)
            self.assertIn('77 | Verified', self.out.getvalue())
            row[4] = '$100'
            with self.assertRaisesRegex(ValueError, 'Changed'):
                p.sheet_links(self.a, root)
            self.a.payouts += '1'
            with self.assertRaisesRegex(ValueError, 'Wrong spreadsheet'):
                p.sheet_links(self.a, root)
        self.api.assert_not_called()

    def test_contributor_links(self):
        self.check_links(0)

    def test_committer_links(self):
        self.tc()
        self.check_links(2)
