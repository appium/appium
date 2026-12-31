"""Review and invite Appium contributors and committers. Python 3.10+, macOS/Linux."""

import argparse
import fcntl
import hashlib
import http.client
import json
import os
import subprocess
import time
from contextlib import contextmanager
from datetime import date
from pathlib import Path

import open_collective as oc
from payout_sources import (
    CommitterRow,
    ContributorRow,
    build_account_plan,
    normalize_month,
    prepare,
    read_rows,
    sheet_ref,
    usd,
)

# Open Collective limits draft invitations to one per ten seconds.
INVITE_INTERVAL_SECONDS = 11
SHEET_ACTIONS = ('sheet-plan', 'sheet-verify')


def recipients(plan, submit_self):
    return [payout for payout in plan if submit_self or not payout.get('own')]


def review_id(args, plan, skipped, method):
    """Bind approval to the reviewed data, exact operation and personal payment settings."""
    packet = [
        args.mode,
        args.month,
        args.payouts,
        args.details,
        plan,
        skipped,
        oc.CREATE_INVOICE if args.submit_self else oc.INVITE,
        method,
        date.today().isoformat() if args.submit_self else None,
    ]
    return hashlib.sha256(json.dumps(packet, sort_keys=True).encode()).hexdigest()[:20]


def print_review_row(payout, submit_self):
    action = 'Invite'
    if submit_self:
        action = 'Submit self'
    elif payout.get('own'):
        action = 'Hold self'
    columns = [
        payout['user'],
        payout['slug'],
        payout['title'],
        payout['description'],
        usd(payout['amount']),
        ', '.join(map(str, payout['rows'])),
        payout.get('hours', '-'),
        action,
    ]
    print('|', ' | '.join(columns), '|')


def review(args, plan, skipped):
    if args.submit_self and (len(plan) != 1 or not plan[0].get('own')):
        raise ValueError('--submit-self requires only the configured self row, use --only')
    method = oc.setting('OPENCOLLECTIVE_PAYOUT_METHOD') if args.submit_self else None
    if args.submit_self and not method:
        raise ValueError('Set OPENCOLLECTIVE_PAYOUT_METHOD to a saved publicId')
    code = review_id(args, plan, skipped, method)
    print(args.mode, args.month)
    print('| GitHub | Open Collective | Title | Description | USD | Row | Hours | Action |')
    print('|---|---|---|---|---:|---:|---:|---|')
    for payout in plan:
        print_review_row(payout, args.submit_self)
    if method:
        print('Submit personal invoice', date.today(), 'saved method ending', method[-4:])
    batch = recipients(plan, args.submit_self)
    print(
        'Submitting' if args.submit_self else 'Inviting',
        len(batch),
        usd(sum(item['amount'] for item in batch)),
    )
    for payout in plan:
        if len(payout['rows']) > 1:
            summary, details = payout['source']
            print('Combined', payout['user'], [(row.number, row.total) for row in summary])
            print(
                'Detail rows',
                [(row.number, row.payout, row.links or 'missing PR') for row in details],
            )
        if payout['missing']:
            print('WARNING: merged rows with missing evidence', payout['user'], payout['missing'])
    print('Total', len(plan), usd(sum(item['amount'] for item in plan)))
    for user, rows, reason in skipped:
        print('Excluded', user, rows, reason)
    print('Review ID', code)
    return code


@contextmanager
def monthly_journal(month):
    """Share one lock across both payout modes for the month."""
    root = Path.home() / '.local/state/appium-payout-invites' / month
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (root / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield root


def save(path, data):
    tmp = path.with_suffix('.tmp')
    with tmp.open('w') as stream:
        json.dump(data, stream, indent=2)
        stream.flush()
        os.fsync(stream.fileno())
    tmp.replace(path)


def show_links(root, mode):
    for path in sorted(root.glob('*.json')):
        entry = json.loads(path.read_text())
        if entry.get('mode', 'contributors') != mode:
            continue
        payout = entry['record']
        print('Review ID', entry['review'])
        if not entry.get('id'):
            print('Uncertain', payout['user'], path)
            continue
        url = oc.EXPENSE_URL + str(entry['id'])
        message = 'unverified, check before writing'
        if entry.get('verified'):
            message = 'original cells ' + ', '.join(f'F{number}' for number in payout['rows'])
        print(payout['user'], url, entry.get('status', 'unverified'), message)


def sheet_links(args, root):
    """Plan Firefox edits or verify their persisted values without writing to Sheets."""
    if not args.approved:
        raise ValueError('Supply the original approved Review ID for this batch')
    key, gid = sheet_ref(args.payouts)
    if args.mode == 'committers':
        tab, row_type = 'Committers', CommitterRow
    else:
        tab, row_type = 'Contributor Payouts', ContributorRow
    groups = read_rows(args.payouts, row_type, args.month)
    rows = {row.number: row for group in groups.values() for row in group}
    targets = {}
    for path in sorted(root.glob('*.json')):
        entry = json.loads(path.read_text())
        if entry.get('mode') != args.mode or entry['review'] != args.approved:
            continue
        if entry.get('sheet') != [key, gid]:
            raise ValueError('Wrong spreadsheet or tab: ' + path.name)
        if not entry.get('verified'):
            print('Pending reconciliation', entry['record']['user'])
            continue
        expense_id = entry['id']
        if type(expense_id) is not int or expense_id <= 0:
            raise ValueError('Invalid expense ID')
        url = oc.EXPENSE_URL + str(expense_id)
        summary, _ = entry['record']['source']
        for original in summary:
            number = original[0]
            current = rows.get(number)
            # Only the last column (the invoice link) may have changed.
            if number in targets or current is None or list(current[:-1]) != original[:-1]:
                raise ValueError(f'Changed or ambiguous payout row {number}')
            if current.note and current.note != url:
                raise ValueError(f'Occupied cell F{number}')
            targets[number] = (current.login, url, current.note == url)
    if not targets:
        raise ValueError('No verified entries for this batch')
    print(tab, args.month)
    print_link_table(targets, args.action == 'sheet-verify')


def print_link_table(targets, verify):
    print('| Cell | GitHub | Expense URL | Status |')
    print('|---|---|---|---|')
    missing = []
    for number, (user, url, saved) in sorted(targets.items()):
        status = 'Verified'
        if not saved:
            status = 'Missing' if verify else 'Check in Firefox'
            missing.append(number)
        print(f'| F{number} | {user} | {url} | {status} |')
    if verify and missing:
        raise ValueError(f'Links not yet visible in CSV at rows {missing}')


def submit_one(args, path, payout):
    """Persist each checkpoint so a timeout cannot silently trigger another invitation."""
    sheet = sheet_ref(args.payouts) if args.payouts.startswith('https://') else None
    entry = {
        'record': payout,
        'mode': args.mode,
        'sheet': sheet,
        'review': args.approved,
        'status': 'uncertain',
    }
    save(path, entry)

    result = oc.submit(payout, args.submit_self)
    expense_id = result['legacyId']
    if not isinstance(expense_id, int) or expense_id <= 0:
        raise RuntimeError('Missing expense ID')
    entry.update(id=expense_id, url=oc.EXPENSE_URL + str(expense_id), status=result['status'])
    save(path, entry)

    entry.update(status=oc.verify(payout, expense_id), verified=True)
    save(path, entry)
    print(payout['user'], entry['status'], entry['url'], payout['rows'], flush=True)


def submit_batch(args, root, plan, skipped, code):
    # All local checks precede even read-only Open Collective calls.
    if not plan or code != args.approved:
        raise ValueError('Empty or changed review. Show the table again before inviting.')
    if args.submit_self != (args.action == 'submit-self'):
        raise ValueError(
            'Self submission requires a separate --submit-self review and submit-self action'
        )
    batch = recipients(plan, args.submit_self)
    if not batch:
        raise ValueError('No invitations. Review self separately.')
    paths = [root / (payout['slug'] + '.json') for payout in batch]
    if any(path.exists() for path in paths):
        raise ValueError('Existing local attempt. Reconcile with links before sending.')

    if args.mode == 'committers':
        oc.check_operator(batch, args.submit_self)
    oc.preflight(batch, args.month)
    if prepare(args) != (plan, skipped):
        raise ValueError('Inputs changed during preflight. Review again.')
    if args.submit_self and review(args, plan, skipped) != code:
        raise ValueError('Self submission details changed')

    for index, (path, payout) in enumerate(zip(paths, batch)):
        if index:
            time.sleep(INVITE_INTERVAL_SECONDS)
        submit_one(args, path, payout)


def run(args):
    if args.action == 'account-plan':
        print(json.dumps(build_account_plan(args), indent=2))
        return
    if args.action == 'links' or args.action in SHEET_ACTIONS:
        with monthly_journal(args.month) as root:
            if args.action == 'links':
                return show_links(root, args.mode)
            return sheet_links(args, root)

    plan, skipped = prepare(args)
    code = review(args, plan, skipped)
    if args.action == 'review':
        return
    with monthly_journal(args.month) as root:
        submit_batch(args, root, plan, skipped, code)


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        'action',
        choices=['review', 'account-plan', 'invite', 'submit-self', 'links', 'sheet-plan', 'sheet-verify'],
    )
    parser.add_argument('month', type=normalize_month)
    parser.add_argument('payouts', nargs='?', help='Payout tab URL or full CSV')
    parser.add_argument('--mode', choices=['contributors', 'committers'], default='contributors')
    parser.add_argument(
        '--accounts',
        type=Path,
        default=Path.home() / '.config/appium-payout-invites/committers.json',
    )
    parser.add_argument(
        '--submit-self', action='store_true', help='Separate personal invoice review'
    )
    parser.add_argument('details', nargs='?', help='Contribution tab URL or full CSV')
    parser.add_argument(
        '--only', action='append', type=str.lower, help='Restrict to a GitHub login (repeatable)'
    )
    parser.add_argument(
        '--merge', action='append', type=str.lower, help='Review combined payout rows for a login'
    )
    parser.add_argument(
        '--copy', type=Path, help='JSON with reviewed wording by lowercase GitHub login'
    )
    parser.add_argument('--approved', help='Review ID after explicit approval')
    args = parser.parse_args()
    if args.action != 'links' and not args.payouts:
        parser.error('Supply a payout tab URL or CSV')
    return args


if __name__ == '__main__':
    os.umask(0o077)
    try:
        run(parse_args())
    except (
        ValueError,
        RuntimeError,
        OSError,
        subprocess.SubprocessError,
        http.client.HTTPException,
    ) as error:
        raise SystemExit(f'Stopped: {error}. Check links before retrying.')
