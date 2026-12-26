"""Review and invite Appium contributors and committers. Python 3.10+, macOS/Linux."""
import argparse
import csv
import fcntl
import hashlib
import http.client
import io
import json
import os
import re
import subprocess
import time
from datetime import date
from collections import Counter, defaultdict
from decimal import Decimal
from pathlib import Path

BASE = 'https://opencollective.com/appium/expenses/'
PR = re.compile(r'https://github\.com/appium/[\w.-]+/pull/[1-9]\d*')
HEADERS = [
    ['Month', 'Contributor (GH)', 'OpenCollective', 'Total Amount', 'Amount Paid', 'opencollective invoice note'],
    ['Month', 'Contributor', 'Contribution Size', 'Contribution Value', 'Payout Amount', 'Contribution Link(s)'],
    ['Month', 'Committer', 'Hours Worked', 'Payout Amount', 'Amount Paid', 'opencollective invoice note'],
]
GOV = 'https://github.com/appium/appium/blob/master/GOVERNANCE.md#the-technical-committee'
SELF = """mutation Submit($expense: ExpenseCreateInput!) {
  createExpense(account:{slug:"appium"}, expense:$expense) { legacyId status }
}"""
MUTATION = """mutation Invite($expense: ExpenseInviteDraftInput!) {
  draftExpenseAndInviteUser(account:{slug:"appium"}, expense:$expense,
    skipInvite:false, lockedFields:[AMOUNT, TYPE, DESCRIPTION, PAYEE]) { legacyId status }
}"""


def month(s):
    m = re.fullmatch(r'(\d{4})-(0?[1-9]|1[0-2])', s)
    if not m:
        raise ValueError('Expected YYYY-MM')
    return f'{m[1]}-{int(m[2]):02d}'


def cents(s):
    if not re.fullmatch(r'\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?', s):
        raise ValueError('Invalid USD')
    return int(Decimal(s.strip('$').replace(',', '')) * 100)


def usd(n):
    return '$' + f'{n // 100:,}.{n % 100:02d}'


def sheet_ref(source):
    key = re.match(r'https://docs\.google\.com/spreadsheets/d/([\w-]+)/', source)
    tabs = set(re.findall(r'[?#&]gid=(\d+)(?=[&#]|$)', source))
    if not key or len(tabs) != 1:
        raise ValueError('Supply a Google Sheets tab URL with gid')
    return key[1], int(tabs.pop())


def sheet_links(a, root):
    """Plan Firefox edits or verify their persisted values without writing to Sheets."""
    if not a.approved:
        raise ValueError('Supply the original approved Review ID for this batch')
    key, gid = sheet_ref(a.payouts)
    tc = a.mode == 'committers'
    tab = 'Committers' if tc else 'Contributor Payouts'
    groups = read_rows(a.payouts, 2 if tc else 0, a.month)
    rows = {r[0]: r for group in groups.values() for r in group}
    targets = {}
    for path in sorted(root.glob('*.json')):
        entry = json.loads(path.read_text())
        if entry.get('mode') != a.mode or entry['review'] != a.approved:
            continue
        if entry.get('sheet') != [key, gid]:
            raise ValueError('Wrong spreadsheet or tab: ' + path.name)
        if not entry.get('verified'):
            print('Pending reconciliation', entry['record']['user'])
            continue
        ident = entry['id']
        if type(ident) is not int or ident <= 0:
            raise ValueError('Invalid expense ID')
        url = BASE + str(ident)
        for original in entry['record']['source'][0]:
            i = original[0]
            if i in targets or i not in rows or rows[i][:6] != original[:6]:
                raise ValueError(f'Changed or ambiguous payout row {i}')
            current = rows[i][6]
            if current and current != url:
                raise ValueError(f'Occupied cell F{i}')
            targets[i] = (original[2], url, current == url)
    if not targets:
        raise ValueError('No verified entries for this batch')
    print(tab, a.month)
    print('| Cell | GitHub | Expense URL | Status |')
    print('|---|---|---|---|')
    missing = []
    for i, (user, url, saved) in sorted(targets.items()):
        status = 'Verified' if saved else ('Missing' if a.action == 'sheet-verify' else 'Check in Firefox')
        print(f'| F{i} | {user} | {url} | {status} |')
        if not saved:
            missing.append(i)
    if a.action == 'sheet-verify' and missing:
        raise ValueError(f'Links not yet visible in CSV at rows {missing}')


def read_rows(source, kind, target):
    if source.startswith('https://'):
        key, gid = sheet_ref(source)
        url = f'https://docs.google.com/spreadsheets/d/{key}/gviz/tq?tqx=out:csv&gid={gid}&headers=1'
        raw = subprocess.check_output(['curl', '-qfsSL', '--proto', '=https', '--max-time', '40',
                                       '-H', 'Cache-Control: no-cache', url])
        reader = csv.reader(io.StringIO(raw.decode('utf-8-sig')))
    else:
        reader = csv.reader(io.StringIO(Path(source).read_text(encoding='utf-8-sig')))
    if [c.strip() for c in next(reader, [])[:6]] != HEADERS[kind]:
        raise ValueError('Check tab, column headers or read access')
    groups = defaultdict(list)
    for i, row in enumerate(reader, 2):
        cells = [v.strip() for v in (row + [''] * 6)[:6]]
        if cells[1] and re.fullmatch(r'\d{4}-(?:0?[1-9]|1[0-2])', cells[0]) and month(cells[0]) == target:
            groups[cells[1].lower()].append([i, *cells])
    return groups


def committers(a):
    if a.details or a.merge:
        raise ValueError('Committers use a single tab and one row per login')
    rows = read_rows(a.payouts, 2, a.month)
    if not rows:
        raise ValueError('No matching committers')
    config = json.loads(a.accounts.read_text())
    accounts = {k.lower(): v for k, v in config['accounts'].items()}
    own = config['self']
    if not re.fullmatch(r'[a-z0-9][a-z0-9_-]*', own) or len(accounts) != len(config['accounts']):
        raise ValueError('Check self slug and duplicate logins in config')
    edits = json.loads(a.copy.read_text()) if a.copy else {}
    selected = set(a.only or [])
    if (selected | set(edits)) - rows.keys():
        raise ValueError('Unknown login in --only or --copy')
    counts = Counter(accounts.get(k) for k in rows)
    plan, skipped = [], []
    for k, group in rows.items():
        i, _, user, hours, total, paid, note = group[0]
        slug = accounts.get(k, '')
        reason = ''
        if any(r[6] for r in group):
            reason = 'existing link or note'
        elif selected and k not in selected:
            reason = 'outside selection'
        elif not re.fullmatch(r'[a-z0-9][a-z0-9_-]*', slug) or not re.fullmatch(r'[\w-]+', user):
            reason = 'missing account or #N/A'
        elif len(group) != 1 or counts[slug] != 1:
            reason = 'multiple rows or shared account'
        elif not re.fullmatch(r'\d+(?:\.\d+)?', hours) or Decimal(hours) <= 0:
            reason = 'zero or invalid hours'
        else:
            try:
                amount = cents(total)
                if amount <= 0 or (paid and cents(paid) != amount):
                    reason = 'zero or inconsistent amount'
            except ValueError:
                reason = 'invalid amount'
        if reason:
            skipped.append([user, [r[0] for r in group], reason])
            continue
        edit = edits.get(k, {})
        title = edit.get('title', a.month + ' contribution payout')
        desc = edit.get('description', f'{a.month} contribution as a TC {GOV} and maintaining '
                        'Appium project itself (development, review etc)')
        if (a.month not in title or a.month not in desc or re.findall(r'https?://\S+', desc) != [GOV]
                or any(c in title + desc for c in '\n\r|') or set(edit) - {'title', 'description'}):
            raise ValueError('Check TC wording for ' + user)
        plan.append(dict(user=user, slug=slug, amount=amount, title=title, description=desc,
                         rows=[i], missing=0, prs=[], source=[group, []], hours=hours,
                         own=slug == own))
    return plan, sorted(skipped)


def prepare(a):
    if a.mode == 'committers':
        return committers(a)
    if not a.details or a.submit_self:
        raise ValueError('Contributors require two tabs and invite only')
    summary = read_rows(a.payouts, 0, a.month)
    details = read_rows(a.details, 1, a.month)
    if not summary or not details:
        raise ValueError('No matching rows in one or both inputs')
    edits = json.loads(a.copy.read_text()) if a.copy else {}
    if set(edits) - set(summary):
        raise ValueError('Unknown GitHub login in copy file (use lowercase)')
    counts = Counter(s for rows in summary.values() for s in {r[3].lower() for r in rows})
    selected = set(a.only or [])
    if selected - set(summary) or set(a.merge or []) - set(summary):
        raise ValueError('Unknown login in --only or --merge')
    occurrences = Counter(p for group in details.values() for r in group for p in PR.findall(r[6]))
    plan, skipped = [], []
    for key, rows in summary.items():
        i, _, user, slug, total, paid, note = rows[0]
        evidence = details.get(key, [])
        reason = ''
        if any(r[3] == '#N/A' for r in rows):
            reason = '#N/A'
        elif any(r[6] for r in rows):
            reason = 'existing link or note'
        elif not re.fullmatch(r'[a-z0-9][a-z0-9_-]*', slug) or not re.fullmatch(r'[\w-]+', user):
            reason = 'check account'
        elif selected and key not in selected:
            reason = 'outside selection'
        elif (len(rows) != 1 and key not in (a.merge or [])) or counts[slug] != 1 or any(r[3] != slug for r in rows):
            reason = 'multiple rows or shared account: reconcile separately'
        elif not evidence:
            reason = 'missing detail'
        else:
            try:
                totals = [cents(r[4]) for r in rows]
                amount = sum(totals)
                parts = [cents(r[5]) for r in evidence]
                if (min(parts + totals) <= 0 or amount != sum(parts)
                        or any(r[5] and cents(r[5]) != cents(r[4]) for r in rows)
                        or (len(rows) > 1 and sorted(parts) != sorted(totals))):
                    reason = 'check amounts'
            except ValueError:
                reason = 'invalid amount'
            prs = [p.strip() for r in evidence for p in r[6].split(',')]
            missing = prs.count('')
            if len(rows) > 1 and key in (a.merge or []):
                prs = [p for p in prs if p]
            if not prs or not all(PR.fullmatch(p) for p in prs) or any(occurrences[p] > 1 for p in prs):
                reason = 'check PRs'
        if reason.startswith('multiple rows'):
            reason += ' ' + str([(r[0], r[4]) for r in rows]) + ' details ' + str(
                [(r[0], r[5], r[6] or 'missing PR') for r in evidence])
        if reason:
            skipped.append([user, [r[0] for r in rows], reason])
            continue
        copy = edits.get(key, {})
        title = copy.get('title', a.month + ' contribution payout')
        desc = copy.get('description', 'PR contributions: ' + ', '.join(prs))
        if (a.month not in title or re.findall(r'https?://[^\s,]+', desc) != prs
                or any(c in title + desc for c in '\n\r|') or set(copy) - {'title', 'description'}):
            raise ValueError(f'Check month, URLs and single-line text for {user}')
        plan.append(dict(user=user, slug=slug, amount=amount, title=title, description=desc,
                         rows=[r[0] for r in rows], missing=missing, prs=prs, source=[rows, evidence]))
    for key in details.keys() - summary.keys():
        skipped.append([details[key][0][2], [], 'no payout row'])
    return plan, sorted(skipped)


def review(a, plan, skipped):
    if a.submit_self and (len(plan) != 1 or not plan[0].get('own')):
        raise ValueError('--submit-self requires only the configured self row, use --only')
    method = setting('OPENCOLLECTIVE_PAYOUT_METHOD') if a.submit_self else None
    if a.submit_self and not method:
        raise ValueError('Set OPENCOLLECTIVE_PAYOUT_METHOD to a saved publicId')
    packet = [a.mode, a.month, a.payouts, a.details, plan, skipped, SELF if a.submit_self else MUTATION,
              method, date.today().isoformat() if a.submit_self else None]
    code = hashlib.sha256(json.dumps(packet, sort_keys=True).encode()).hexdigest()[:20]
    print(a.mode, a.month)
    print('| GitHub | Open Collective | Title | Description | USD | Row | Hours | Action |')
    print('|---|---|---|---|---:|---:|---:|---|')
    for x in plan:
        print('|', ' | '.join([x['user'], x['slug'], x['title'], x['description'],
                               usd(x['amount']), ', '.join(map(str, x['rows'])), x.get('hours', '-'),
                               'Submit self' if a.submit_self else 'Hold self' if x.get('own') else 'Invite']), '|')
    if method:
        print('Submit personal invoice', date.today(), 'saved method ending', method[-4:])
    send = [x for x in plan if a.submit_self or not x.get('own')]
    print('Submitting' if a.submit_self else 'Inviting', len(send), usd(sum(x['amount'] for x in send)))
    for x in plan:
        if len(x['rows']) > 1:
            print('Combined', x['user'], [(r[0], r[4]) for r in x['source'][0]])
            print('Detail rows', [(r[0], r[5], r[6] or 'missing PR') for r in x['source'][1]])
        if x['missing']:
            print('WARNING: merged rows with missing evidence', x['user'], x['missing'])
    print('Total', len(plan), usd(sum(x['amount'] for x in plan)))
    for user, rows, reason in skipped:
        print('Excluded', user, rows, reason)
    print('Review ID', code)
    return code


def setting(name):
    value = os.getenv(name)
    path = Path.home() / '.env'
    if not value and path.is_file():
        for line in path.read_text().splitlines():
            m = re.fullmatch(r'\s*(?:export\s+)?' + re.escape(name) + r'\s*=\s*["\x27]?([^\s"\x27#]+)["\x27]?\s*(?:#.*)?', line)
            if m:
                value = m[1]
    return value


def token():
    value = setting('OPENCOLLECTIVE_TOKEN')
    if not value:
        raise ValueError('Set OPENCOLLECTIVE_TOKEN in environment or ~/.env')
    return value


def api(query, **variables):
    conn = http.client.HTTPSConnection('api.opencollective.com', timeout=40)
    try:
        conn.request('POST', '/graphql/v2', json.dumps(dict(query=query, variables=variables)),
                     {'Content-Type': 'application/json', 'Personal-Token': token()})
        response = conn.getresponse()
        if response.status != 200:
            raise RuntimeError(f'HTTP {response.status}')
        result = json.load(response)
        if result.get('errors') or not result.get('data'):
            raise RuntimeError('Open Collective request failed: ' + ', '.join(
                (e.get('extensions') or {}).get('code', 'GraphQL error') for e in result.get('errors', [])))
        return result['data']
    finally:
        conn.close()


def preflight(plan, target):
    year, number = target.split('-')
    variants = {target, f'{year}-{int(number)}'}
    for x in plan:
        account = api('query($s:String!){account(slug:$s){slug}}', s=x['slug'])['account']
        if not account or account['slug'] != x['slug']:
            raise ValueError('Account mismatch: ' + x['slug'])
    # For invited drafts the top-level payee can be the inviter.
    for clause in ['status:[DRAFT]'] + [f'searchTerm:"{v}"' for v in sorted(variants)]:
        offset = 0
        while True:
            page = api("""query($offset:Int!){expenses(account:{slug:"appium"},limit:100,
              offset:$offset, """ + clause + """){totalCount nodes{
              legacyId description status payee{slug} items{description} draft
            }}}""", offset=offset)['expenses']
            for expense in page['nodes']:
                draft = expense['draft'] or {}
                if expense['status'] == 'DRAFT' and not draft:
                    raise ValueError('Cannot inspect draft ' + str(expense['legacyId']))
                slug = (draft.get('payee') or expense['payee'] or {}).get('slug')
                text = ' '.join(i.get('description') or '' for i in
                                (draft.get('items') or expense['items'] or []))
                same_month = any(re.search(r'(?<!\d)' + v + r'(?!\d)', expense['description'] or '')
                                 for v in variants)
                for x in plan:
                    if (same_month and (not slug or slug == x['slug'])) or set(PR.findall(text)) & set(x['prs']):
                        raise ValueError('Check possible duplicate ' + BASE + str(expense['legacyId']))
            offset += len(page['nodes'])
            if offset >= page['totalCount']:
                break
            if not page['nodes']:
                raise RuntimeError('Incomplete expense list')


def verify(x, ident):
    e = api("""query($id:Int!){expense(expense:{legacyId:$id}){
      status description type amountV2{value currency} draft payee{slug} items{description}
    }}""", id=ident)['expense']
    d = e['draft'] or {}
    items = d.get('items') or e['items'] or []
    if ((d.get('payee') or e['payee'] or {}).get('slug') != x['slug']
            or cents(str(e['amountV2']['value'])) != x['amount'] or e['amountV2']['currency'] != 'USD'
            or e['type'] != 'INVOICE' or e['description'] != x['title']
            or [i['description'] for i in items] != [x['description']]):
        raise RuntimeError('Check returned expense ' + BASE + str(ident))
    return e['status']


def save(path, data):
    tmp = path.with_suffix('.tmp')
    with tmp.open('w') as stream:
        json.dump(data, stream, indent=2)
        stream.flush()
        os.fsync(stream.fileno())
    tmp.replace(path)


def run(a):
    if a.action not in ('sheet-plan', 'sheet-verify', 'links'):
        plan, skipped = prepare(a)
        code = review(a, plan, skipped)
        if a.action == 'review':
            return
    root = Path.home() / '.local/state/appium-payout-invites' / a.month
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (root / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if a.action in ('sheet-plan', 'sheet-verify'):
            return sheet_links(a, root)
        if a.action == 'links':
            for path in sorted(root.glob('*.json')):
                entry = json.loads(path.read_text())
                if entry.get('mode', 'contributors') != a.mode:
                    continue
                x = entry['record']
                print('Review ID', entry['review'])
                if not entry.get('id'):
                    print('Uncertain', x['user'], path)
                    continue
                url = BASE + str(entry['id'])
                print(x['user'], url, entry.get('status', 'unverified'),
                      'original cells ' + ', '.join('F' + str(i) for i in x['rows']) if entry.get('verified')
                      else 'unverified, check before writing')
            return
        if not plan or code != a.approved:
            raise ValueError('Empty or changed review. Show the table again before inviting.')
        if a.submit_self != (a.action == 'submit-self'):
            raise ValueError('Self submission requires a separate --submit-self review and submit-self action')
        send = [x for x in plan if a.submit_self or not x.get('own')]
        if not send:
            raise ValueError('No invitations. Review self separately.')
        for x in send:
            if (root / (x['slug'] + '.json')).exists():
                raise ValueError('Existing local attempt. Reconcile with links before sending.')
        if a.mode == 'committers':
            me = api('{loggedInAccount{slug}}')['loggedInAccount']
            if not me or any((x['slug'] == me['slug']) != a.submit_self for x in send):
                raise ValueError('Signed-in account does not match the reviewed action')
        preflight(send, a.month)
        if prepare(a) != (plan, skipped):
            raise ValueError('Inputs changed during preflight. Review again.')
        if a.submit_self and review(a, plan, skipped) != code:
            raise ValueError('Self submission details changed')
        for i, x in enumerate(send):
            if i:
                time.sleep(11)
            path = root / (x['slug'] + '.json')
            sheet = sheet_ref(a.payouts) if a.payouts.startswith('https://') else None
            entry = dict(record=x, mode=a.mode, sheet=sheet, review=code, status='uncertain')
            save(path, entry)
            expense = dict(description=x['title'], currency='USD', type='INVOICE',
                           payee=dict(slug=x['slug']), items=[dict(description=x['description'],
                           amountV2=dict(valueInCents=x['amount'], currency='USD'))])
            if a.submit_self:
                expense['payoutMethod'] = {'publicId': setting('OPENCOLLECTIVE_PAYOUT_METHOD')}
                expense['items'][0]['incurredAt'] = date.today().isoformat() + 'T00:00:00.000Z'
                result = api(SELF, expense=expense)['createExpense']
            else:
                result = api(MUTATION, expense=expense)['draftExpenseAndInviteUser']
            ident = result['legacyId']
            if not isinstance(ident, int) or ident <= 0:
                raise RuntimeError('Missing expense ID')
            entry.update(id=ident, url=BASE + str(ident), status=result['status'])
            save(path, entry)
            entry.update(status=verify(x, ident), verified=True)
            save(path, entry)
            print(x['user'], entry['status'], entry['url'], x['rows'], flush=True)


if __name__ == '__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['review', 'invite', 'submit-self', 'links', 'sheet-plan', 'sheet-verify'])
    parser.add_argument('month', type=month)
    parser.add_argument('payouts', nargs='?', help='Payout tab URL or full CSV')
    parser.add_argument('--mode', choices=['contributors', 'committers'], default='contributors')
    parser.add_argument('--accounts', type=Path,
                        default=Path.home() / '.config/appium-payout-invites/committers.json')
    parser.add_argument('--submit-self', action='store_true', help='Separate personal invoice review')
    parser.add_argument('details', nargs='?', help='Contribution tab URL or full CSV')
    parser.add_argument('--only', action='append', type=str.lower, help='Restrict to a GitHub login (repeatable)')
    parser.add_argument('--merge', action='append', type=str.lower, help='Review combined payout rows for a login')
    parser.add_argument('--copy', type=Path, help='JSON with reviewed wording by lowercase GitHub login')
    parser.add_argument('--approved', help='Review ID after explicit approval')
    try:
        args = parser.parse_args()
        if args.action != 'links' and not args.payouts:
            parser.error('Supply a payout tab URL or CSV')
        run(args)
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError, http.client.HTTPException) as error:
        raise SystemExit(f'Stopped: {error}. Check links before retrying.')

