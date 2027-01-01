"""Offline tests. Run python3 -B -m unittest from scripts/."""

import csv
import io
import tempfile
import unittest
from argparse import Namespace
from pathlib import Path
from unittest.mock import patch

import open_collective as oc
import payout
import payout_sources as sources


class PayoutTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        home = Path(tmp.name)
        self.api = self.mock(patch.object(oc, 'graphql'))
        self.mock(patch.object(Path, 'home', return_value=home))
        self.out = self.mock(patch('sys.stdout', new=io.StringIO()))
        self.args = Namespace(
            action='review',
            mode='contributors',
            submit_self=False,
            month='2030-03',
            payouts=str(home / 'summary.csv'),
            details=str(home / 'detail.csv'),
            only=None,
            merge=None,
            copy=None,
            approved=None,
        )
        self.row = ['2030-3', 'Example', 'example-account', '$13.96', '$13.96', '']
        self.pr = 'https://github.com/appium/example/pull/42'
        self.detail = ['2030-03', 'example', 'S', '$25.00', '$13.96', self.pr]
        self.inputs([self.row], [self.detail])

    def mock(self, obj):
        self.addCleanup(obj.stop)
        return obj.start()

    def inputs(self, summary, detail):
        for file, headers, rows in [
            (self.args.payouts, sources.CONTRIBUTOR_HEADERS, summary),
            (self.args.details, sources.DETAIL_HEADERS, detail),
        ]:
            with open(file, 'w', newline='') as stream:
                csv.writer(stream).writerows([headers, *rows])

    def approve(self):
        self.args.approved = payout.review(self.args, *payout.prepare(self.args))
        self.args.action = 'invite'

    def test_review_and_changes(self):
        payout.run(self.args)
        self.assertIn('Total 1 $13.96', self.out.getvalue())
        self.approve()
        self.args.copy = Path.home() / 'copy.json'
        self.args.copy.write_text('{"example":{"title":"2030-03 revised"}}')
        with self.assertRaises(ValueError):
            payout.run(self.args)
        self.api.assert_not_called()

    def test_account_plan(self):
        self.row[2] = '#N/A'
        other = ['2030-3', 'Other', '#N/A', '$1', '', '']
        self.inputs(
            [self.row, self.row, other, ['2030-3', '', '#N/A']],
            [['2030-2', 'Example', '', '', '', self.pr + '0'],
             self.detail[:-1] + [f'translation, {self.pr}, {self.pr}1'],
             self.detail[:-1] + [''],
             ['2030-3', 'Other', '', '', '', 'translation']],
        )
        self.args.action = 'account-plan'
        payout.run(self.args)
        self.api.assert_not_called()
        self.assertEqual(sources.build_account_plan(self.args), [
            {'login': 'Example', 'rows': [2, 3], 'pr': self.pr, 'action': 'Check GitHub'},
            {'login': 'Other', 'rows': [4], 'pr': 'N/A', 'action': 'Hold'},
        ])
        self.args.only = ['other']
        self.assertEqual(len(sources.build_account_plan(self.args)), 1)

    def test_account_plan_holds(self):
        missing = self.row[:2] + ['#N/A'] + self.row[3:]
        for rows in ([missing, self.row], [missing[:-1] + ['note']]):
            self.inputs(rows, [self.detail])
            self.assertEqual(sources.build_account_plan(self.args)[0]['action'], 'Hold')
        self.inputs([missing], [self.detail[:-1] + ['Account suspended? ' + self.pr]])
        candidate = sources.build_account_plan(self.args)[0]
        self.assertEqual((candidate['pr'], candidate['action']), (self.pr, 'Hold'))
        self.inputs([self.row], [self.detail])
        self.assertEqual(sources.build_account_plan(self.args), [])

    def test_account_plan_requires_confirmed_payout(self):
        self.row[2] = '#N/A'
        for total, payout in [
            ('$0', '$0'), ('', ''), ('#N/A', '$13.96'), ('$13.96', ''),
            ('$13.96', '$0'), ('$13.96', '$13.95'), ('-$1', '-$1'),
        ]:
            with self.subTest(total=total, payout=payout):
                row = self.row[:3] + [total, '', '']
                detail = self.detail[:4] + [payout, self.pr]
                self.inputs([row], [detail])
                self.assertEqual(sources.build_account_plan(self.args)[0]['action'], 'Hold')

    def test_account_plan_checks_all_pr_annotations(self):
        self.row[2] = '#N/A'
        warning = 'Account suspended? ' + self.pr + '1'
        for first, second in [(self.pr, warning), (warning, self.pr)]:
            for separate in (True, False):
                with self.subTest(first=first, separate=separate):
                    if separate:
                        details = [self.detail[:4] + ['$6.98', link] for link in (first, second)]
                    else:
                        details = [self.detail[:-1] + [f'{first}, {second}']]
                    self.inputs([self.row], details)
                    candidate = sources.build_account_plan(self.args)[0]
                    self.assertEqual(candidate['action'], 'Hold')
                    self.assertEqual(candidate['pr'], first.split()[-1])

    def test_exclusions(self):
        for idx, value in [
            (2, '#N/A'),
            (5, 'hold'),
            (5, oc.EXPENSE_URL + '123'),
            (3, '$13.95'),
            (4, '$0'),
        ]:
            row = self.row.copy()
            row[idx] = value
            self.inputs([row], [self.detail])
            self.assertFalse(payout.prepare(self.args)[0])

    def test_duplicate_outside_selection(self):
        other = self.detail.copy()
        other[1] = 'other'
        self.inputs([self.row], [self.detail, other])
        self.args.only = ['example']
        self.assertFalse(payout.prepare(self.args)[0])

    def test_merge(self):
        self.inputs([self.row, self.row], [self.detail, self.detail[:-1] + ['']])
        self.assertFalse(payout.prepare(self.args)[0])
        self.args.merge = ['example']
        record = payout.prepare(self.args)[0][0]
        self.assertEqual((record['amount'], record['rows'], record['missing']), (2792, [2, 3], 1))

    def test_draft_duplicate(self):
        self.approve()
        draft = {
            'status': 'DRAFT',
            'legacyId': 12,
            'description': '2030-3 contribution payout',
            'draft': {'payee': {'slug': self.row[2]}},
            'payee': {'slug': 'inviter'},
            'items': [],
        }
        self.api.side_effect = [
            {'account': {'slug': self.row[2]}},
            {'expenses': {'totalCount': 1, 'nodes': [draft]}},
        ]
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            payout.run(self.args)
        self.assertEqual(self.api.call_count, 2)

    def test_interruption(self):
        self.approve()
        with patch.object(oc, 'preflight'):
            self.api.side_effect = TimeoutError
            with self.assertRaises(TimeoutError):
                payout.run(self.args)
            with self.assertRaisesRegex(ValueError, 'local attempt'):
                payout.run(self.args)
            self.api.assert_called_once()

    def test_verified_link(self):
        self.approve()
        expense = {
            'status': 'DRAFT',
            'description': '2030-03 contribution payout',
            'type': 'INVOICE',
            'draft': {
                'payee': {'slug': self.row[2]},
                'items': [{'description': 'PR contributions: ' + self.pr}],
            },
            'amountV2': {'value': 13.96, 'currency': 'USD'},
        }
        self.api.side_effect = [
            {'account': {'slug': self.row[2]}},
            *[{'expenses': {'totalCount': 0, 'nodes': []}}] * 3,
            {'draftExpenseAndInviteUser': {'legacyId': 123, 'status': 'DRAFT'}},
            {'expense': expense},
        ]
        payout.run(self.args)
        call = self.api.call_args_list[-2]
        self.assertEqual(call.kwargs['expense']['items'][0]['amountV2']['valueInCents'], 1396)
        self.args.action = 'links'
        self.args.payouts = None
        payout.run(self.args)
        self.assertIn(oc.EXPENSE_URL + '123 DRAFT original cells F2', self.out.getvalue())

    def use_committer_inputs(self):
        self.args.mode = 'committers'
        self.args.details = None
        self.args.accounts = Path.home() / 'accounts.json'
        self.args.accounts.write_text('{"self":"owner","accounts":{"alice":"guest","bob":"owner"}}')
        with open(self.args.payouts, 'w', newline='') as stream:
            csv.writer(stream).writerows(
                [
                    sources.COMMITTER_HEADERS,
                    ['2030-3', 'Alice', '1.5', '$50.10', '', ''],
                    ['2030-03', 'Bob', '12', '$1,000.50', '$1,000.50', ''],
                    ['2030-3', 'Unknown', '5', '$10', '', ''],
                ]
            )

    def test_tc_review(self):
        self.use_committer_inputs()
        payout.run(self.args)
        out = self.out.getvalue()
        for text in (
            'Inviting 1 $50.10',
            'Total 2 $1,050.60',
            'Hold self',
            '1.5',
            'Excluded Unknown',
            sources.GOVERNANCE_URL,
        ):
            self.assertIn(text, out)
        self.api.assert_not_called()

    def test_tc_changed_mapping(self):
        self.use_committer_inputs()
        self.approve()
        self.args.accounts.write_text('{"self":"owner","accounts":{"alice":"other","bob":"owner"}}')
        with self.assertRaisesRegex(ValueError, 'changed review'):
            payout.run(self.args)
        self.api.assert_not_called()

    def test_tc_invite(self):
        self.use_committer_inputs()
        self.approve()
        self.api.side_effect = [
            {'loggedInAccount': {'slug': 'owner'}},
            {'draftExpenseAndInviteUser': {'legacyId': 77, 'status': 'DRAFT'}},
        ]
        with patch.object(oc, 'preflight'), patch.object(oc, 'verify', return_value='DRAFT'):
            payout.run(self.args)
        self.assertEqual(self.api.call_count, 2)
        self.assertEqual(self.api.call_args.args[0], oc.INVITE)
        self.assertEqual(self.api.call_args.kwargs['expense']['payee']['slug'], 'guest')

    def test_tc_self(self):
        self.use_committer_inputs()
        self.args.only = ['bob']
        self.args.submit_self = True
        with patch.object(oc, 'setting', return_value='fake-public-id'):
            self.approve()
            with self.assertRaises(ValueError):
                payout.run(self.args)
            self.api.assert_not_called()
            self.args.action = 'submit-self'
            self.api.return_value = {'loggedInAccount': {'slug': 'guest'}}
            with self.assertRaisesRegex(ValueError, 'Signed-in'):
                payout.run(self.args)
            self.api.side_effect = [
                {'loggedInAccount': {'slug': 'owner'}},
                {'createExpense': {'legacyId': 78, 'status': 'PENDING'}},
            ]
            with patch.object(oc, 'preflight'), patch.object(oc, 'verify', return_value='PENDING'):
                payout.run(self.args)
            self.assertEqual(self.api.call_args.args[0], oc.CREATE_INVOICE)
            expense = self.api.call_args.kwargs['expense']
            self.assertEqual(expense['payoutMethod']['publicId'], 'fake-public-id')
            self.assertEqual(expense['items'][0]['amountV2']['valueInCents'], 100050)

    def check_links(self, kind):
        record = payout.prepare(self.args)[0][0]
        root = Path.home()
        self.args.approved = 'approved'
        self.args.payouts = 'https://docs.google.com/spreadsheets/d/test/edit#gid=0'
        entry = {
            'record': record,
            'review': 'approved',
            'mode': self.args.mode,
            'sheet': ['test', 0],
        }
        payout.save(root / 'guest.json', dict(entry, id=77, verified=True))
        payout.save(root / 'pending.json', entry)
        row = record['source'][0][0]
        with patch.object(payout, 'read_rows', side_effect=lambda *_: {'user': [row]}) as read:
            self.args.action = 'sheet-plan'
            payout.sheet_links(self.args, root)
            read.assert_called_with(self.args.payouts, kind, self.args.month)
            self.assertIn('Check in Firefox', self.out.getvalue())
            self.args.action = 'sheet-verify'
            with self.assertRaisesRegex(ValueError, 'not yet visible'):
                payout.sheet_links(self.args, root)
            row = row._replace(note='hold')
            with self.assertRaisesRegex(ValueError, 'Occupied'):
                payout.sheet_links(self.args, root)
            row = row._replace(note=oc.EXPENSE_URL + '77')
            payout.sheet_links(self.args, root)
            self.assertIn('77 | Verified', self.out.getvalue())
            row = row._replace(month='2031-01')
            with self.assertRaisesRegex(ValueError, 'Changed'):
                payout.sheet_links(self.args, root)
            self.args.payouts += '1'
            with self.assertRaisesRegex(ValueError, 'Wrong spreadsheet'):
                payout.sheet_links(self.args, root)
        self.api.assert_not_called()

    def test_contributor_links(self):
        self.check_links(sources.ContributorRow)

    def test_committer_links(self):
        self.use_committer_inputs()
        self.check_links(sources.CommitterRow)

    def test_changed_amount_during_preflight_stops_before_submission(self):
        self.approve()

        def change_payout(*_):
            self.row[3:5] = ['$15.00', '$15.00']
            self.detail[4] = '$15.00'
            self.inputs([self.row], [self.detail])

        with (
            patch.object(oc, 'preflight', side_effect=change_payout),
            self.assertRaisesRegex(ValueError, 'Inputs changed'),
        ):
            payout.run(self.args)
        self.api.assert_not_called()

    def test_duplicate_pr_on_second_page(self):
        self.approve()
        first = {
            'status': 'DRAFT',
            'legacyId': 11,
            'description': 'Earlier payout',
            'draft': {'payee': {'slug': 'another-user'}},
            'items': [],
        }
        second = {**first, 'legacyId': 12, 'items': [{'description': self.pr}]}
        self.api.side_effect = [
            {'account': {'slug': self.row[2]}},
            {'expenses': {'totalCount': 2, 'nodes': [first]}},
            {'expenses': {'totalCount': 2, 'nodes': [second]}},
        ]
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            payout.run(self.args)
        self.assertEqual(self.api.call_args.kwargs['offset'], 1)
