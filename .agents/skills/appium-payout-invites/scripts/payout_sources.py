"""Read payout sources and build a review without accessing Open Collective."""

import csv
import io
import json
import re
import subprocess
from collections import Counter, defaultdict
from decimal import Decimal
from pathlib import Path
from typing import NamedTuple

PR_URL = re.compile(r'https://github\.com/appium/[\w.-]+/pull/[1-9]\d*')
CONTRIBUTOR_HEADERS, DETAIL_HEADERS, COMMITTER_HEADERS = (
    [
        'Month',
        'Contributor (GH)',
        'OpenCollective',
        'Total Amount',
        'Amount Paid',
        'opencollective invoice note',
    ],
    [
        'Month',
        'Contributor',
        'Contribution Size',
        'Contribution Value',
        'Payout Amount',
        'Contribution Link(s)',
    ],
    [
        'Month',
        'Committer',
        'Hours Worked',
        'Payout Amount',
        'Amount Paid',
        'opencollective invoice note',
    ],
)
GOVERNANCE_URL = (
    'https://github.com/appium/appium/blob/master/GOVERNANCE.md#the-technical-committee'
)

MONTH = re.compile(r'(\d{4})-(0?[1-9]|1[0-2])')
ACCOUNT = re.compile(r'[a-z0-9][a-z0-9_-]*')
GITHUB_LOGIN = re.compile(r'[\w-]+')


# Keep the original column order. JSON encodes these tuples as arrays in
# existing journals and in the input used to calculate the review ID.
class ContributorRow(NamedTuple):
    number: int
    month: str
    login: str
    slug: str
    total: str
    paid: str
    note: str


class DetailRow(NamedTuple):
    number: int
    month: str
    login: str
    size: str
    value: str
    payout: str
    links: str


class CommitterRow(NamedTuple):
    number: int
    month: str
    login: str
    hours: str
    payout: str
    paid: str
    note: str


HEADERS = {
    ContributorRow: CONTRIBUTOR_HEADERS,
    DetailRow: DETAIL_HEADERS,
    CommitterRow: COMMITTER_HEADERS,
}


def normalize_month(value: str) -> str:
    match = MONTH.fullmatch(value)
    if not match:
        raise ValueError('Expected YYYY-MM')
    year, month = match.groups()
    return f'{year}-{int(month):02d}'


def cents(value: str) -> int:
    if not re.fullmatch(r'\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?', value):
        raise ValueError('Invalid USD')
    dollars = Decimal(value.strip('$').replace(',', ''))
    return int(dollars * 100)


def usd(amount: int) -> str:
    dollars, remainder = divmod(amount, 100)
    return '$' + f'{dollars:,}.{remainder:02d}'


def sheet_ref(source):
    key = re.match(r'https://docs\.google\.com/spreadsheets/d/([\w-]+)/', source)
    tabs = set(re.findall(r'[?#&]gid=(\d+)(?=[&#]|$)', source))
    if not key or len(tabs) != 1:
        raise ValueError('Supply a Google Sheets tab URL with gid')
    return key[1], int(tabs.pop())


def read_csv(source: str) -> str:
    if not source.startswith('https://'):
        return Path(source).read_text(encoding='utf-8-sig')
    key, gid = sheet_ref(source)
    url = f'https://docs.google.com/spreadsheets/d/{key}/gviz/tq?tqx=out:csv&gid={gid}&headers=1'
    raw = subprocess.check_output(
        [
            'curl',
            '-qfsSL',
            '--proto',
            '=https',
            '--max-time',
            '40',
            '-H',
            'Cache-Control: no-cache',
            url,
        ]
    )
    return raw.decode('utf-8-sig')


def read_rows(source, row_type, target_month):
    """Group the selected month by GitHub login, retaining spreadsheet row numbers."""
    reader = csv.reader(io.StringIO(read_csv(source)))
    headers = HEADERS[row_type]
    width = len(headers)
    if [cell.strip() for cell in next(reader, [])[:width]] != headers:
        raise ValueError('Check tab, column headers or read access')

    groups = defaultdict(list)
    for number, values in enumerate(reader, start=2):
        cells = (values + [''] * width)[:width]
        row = row_type(number, *(cell.strip() for cell in cells))
        if not row.login or not MONTH.fullmatch(row.month):
            continue
        if normalize_month(row.month) == target_month:
            groups[row.login.lower()].append(row)
    return groups


def row_numbers(rows):
    return [row.number for row in rows]


def expense_text(month, user, edit, prs=None):
    """Allow wording changes but preserve the month and the evidence URLs."""
    title = edit.get('title', month + ' contribution payout')
    if prs is None:
        default = (
            f'{month} contribution as a TC {GOVERNANCE_URL} and maintaining '
            'Appium project itself (development, review etc)'
        )
        description = edit.get('description', default)
        valid_evidence = month in description and re.findall(r'https?://\S+', description) == [
            GOVERNANCE_URL
        ]
        error = 'Check TC wording for '
    else:
        description = edit.get('description', 'PR contributions: ' + ', '.join(prs))
        valid_evidence = re.findall(r'https?://[^\s,]+', description) == prs
        error = 'Check month, URLs and single-line text for '
    invalid_text = any(char in title + description for char in '\n\r|')
    if (
        month not in title
        or not valid_evidence
        or invalid_text
        or set(edit) - {'title', 'description'}
    ):
        raise ValueError(error + user)
    return title, description


def committer_exclusion(rows, slug, selected, account_counts):
    row = rows[0]
    if any(item.note for item in rows):
        return 'existing link or note'
    if selected and row.login.lower() not in selected:
        return 'outside selection'
    if not ACCOUNT.fullmatch(slug) or not GITHUB_LOGIN.fullmatch(row.login):
        return 'missing account or #N/A'
    if len(rows) != 1 or account_counts[slug] != 1:
        return 'multiple rows or shared account'
    if not re.fullmatch(r'\d+(?:\.\d+)?', row.hours) or Decimal(row.hours) <= 0:
        return 'zero or invalid hours'
    try:
        amount = cents(row.payout)
        if amount <= 0 or (row.paid and cents(row.paid) != amount):
            return 'zero or inconsistent amount'
    except ValueError:
        return 'invalid amount'
    return None


def prepare_committers(args):
    if args.details or args.merge:
        raise ValueError('Committers use a single tab and one row per login')
    groups = read_rows(args.payouts, CommitterRow, args.month)
    if not groups:
        raise ValueError('No matching committers')

    config = json.loads(args.accounts.read_text())
    accounts = {login.lower(): slug for login, slug in config['accounts'].items()}
    operator = config['self']
    if not ACCOUNT.fullmatch(operator) or len(accounts) != len(config['accounts']):
        raise ValueError('Check self slug and duplicate logins in config')

    edits = json.loads(args.copy.read_text()) if args.copy else {}
    selected = set(args.only or [])
    if (selected | set(edits)) - groups.keys():
        raise ValueError('Unknown login in --only or --copy')
    account_counts = Counter(accounts.get(login) for login in groups)
    plan, skipped = [], []
    for login, rows in groups.items():
        row = rows[0]
        slug = accounts.get(login, '')
        reason = committer_exclusion(rows, slug, selected, account_counts)
        if reason:
            skipped.append([row.login, row_numbers(rows), reason])
            continue
        title, description = expense_text(args.month, row.login, edits.get(login, {}))
        plan.append(
            {
                'user': row.login,
                'slug': slug,
                'amount': cents(row.payout),
                'title': title,
                'description': description,
                'rows': [row.number],
                'missing': 0,
                'prs': [],
                'source': [rows, []],
                'hours': row.hours,
                'own': slug == operator,
            }
        )
    return plan, sorted(skipped)


def contributor_exclusion(rows, details, selected, merge, account_counts):
    first = rows[0]
    if any(row.slug == '#N/A' for row in rows):
        return '#N/A'
    if any(row.note for row in rows):
        return 'existing link or note'
    if not ACCOUNT.fullmatch(first.slug) or not GITHUB_LOGIN.fullmatch(first.login):
        return 'check account'
    if selected and first.login.lower() not in selected:
        return 'outside selection'

    ambiguous = account_counts[first.slug] != 1 or any(row.slug != first.slug for row in rows)
    if ambiguous or (len(rows) > 1 and not merge):
        totals = [(row.number, row.total) for row in rows]
        evidence = [(row.number, row.payout, row.links or 'missing PR') for row in details]
        return f'multiple rows or shared account: reconcile separately {totals} details {evidence}'
    if not details:
        return 'missing detail'
    return None


def reconcile_amounts(rows, details):
    """A merged payout must match the component amounts as well as their sum."""
    try:
        totals = [cents(row.total) for row in rows]
        parts = [cents(row.payout) for row in details]
        if min(parts + totals) <= 0 or sum(totals) != sum(parts):
            return 'check amounts'
        if any(row.paid and cents(row.paid) != cents(row.total) for row in rows):
            return 'check amounts'
        if len(rows) > 1 and sorted(parts) != sorted(totals):
            return 'check amounts'
    except ValueError:
        return 'invalid amount'
    return None


def build_account_plan(args):
    """List one candidate PR per missing contributor mapping without inviting anyone."""
    if args.mode != 'contributors' or args.submit_self or not args.details:
        raise ValueError('Account requests require Contributor Payouts and Contributors')
    summary = read_rows(args.payouts, ContributorRow, args.month)
    details = read_rows(args.details, DetailRow, args.month)
    selected = set(args.only or [])
    if not summary or selected - summary.keys():
        raise ValueError('Check payout month and selected logins')

    result = []
    for login, rows in summary.items():
        if (selected and login not in selected) or not any(r.slug == '#N/A' for r in rows):
            continue
        evidence = details.get(login, [])
        links = (url.strip() for row in evidence for url in row.links.split(','))
        pr = None
        annotated = False
        for link in links:
            match = PR_URL.search(link)
            if match:
                pr = pr or match.group()
                annotated = annotated or match.group() != link
        hold = (
            not pr
            or annotated
            or not GITHUB_LOGIN.fullmatch(login)
            or any(r.note or r.slug != '#N/A' for r in rows)
            or reconcile_amounts(rows, evidence) is not None
        )
        result.append({
            'login': rows[0].login,
            'rows': row_numbers(rows),
            'pr': pr or 'N/A',
            'action': 'Hold' if hold else 'Check GitHub',
        })
    return result


def prepare_contributors(args):
    if not args.details or args.submit_self:
        raise ValueError('Contributors require two tabs and invite only')
    summary = read_rows(args.payouts, ContributorRow, args.month)
    details = read_rows(args.details, DetailRow, args.month)
    if not summary or not details:
        raise ValueError('No matching rows in one or both inputs')
    edits = json.loads(args.copy.read_text()) if args.copy else {}
    if set(edits) - summary.keys():
        raise ValueError('Unknown GitHub login in copy file (use lowercase)')
    selected = set(args.only or [])
    merge = set(args.merge or [])
    if (selected | merge) - summary.keys():
        raise ValueError('Unknown login in --only or --merge')

    # Count across the whole month before applying --only.
    account_counts = Counter()
    for rows in summary.values():
        account_counts.update({row.slug.lower() for row in rows})
    occurrences = Counter()
    for group in details.values():
        for detail in group:
            occurrences.update(PR_URL.findall(detail.links))

    plan, skipped = [], []
    for login, rows in summary.items():
        first = rows[0]
        evidence = details.get(login, [])
        reason = contributor_exclusion(rows, evidence, selected, login in merge, account_counts)
        if reason:
            skipped.append([first.login, row_numbers(rows), reason])
            continue

        reason = reconcile_amounts(rows, evidence)
        prs = [link.strip() for row in evidence for link in row.links.split(',')]
        missing = prs.count('')
        if len(rows) > 1 and login in merge:
            prs = [link for link in prs if link]
        if not prs or any(not PR_URL.fullmatch(link) or occurrences[link] > 1 for link in prs):
            reason = 'check PRs'
        if reason:
            skipped.append([first.login, row_numbers(rows), reason])
            continue

        title, description = expense_text(args.month, first.login, edits.get(login, {}), prs)
        plan.append(
            {
                'user': first.login,
                'slug': first.slug,
                'amount': sum(cents(row.total) for row in rows),
                'title': title,
                'description': description,
                'rows': row_numbers(rows),
                'missing': missing,
                'prs': prs,
                'source': [rows, evidence],
            }
        )
    for login in details.keys() - summary.keys():
        skipped.append([details[login][0].login, [], 'no payout row'])
    return plan, sorted(skipped)


def prepare(args):
    if args.mode == 'committers':
        return prepare_committers(args)
    return prepare_contributors(args)
