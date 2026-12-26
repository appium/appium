"""Open Collective requests for reviewed payouts. No automatic mutation retries."""

import http.client
import json
import os
import re
from datetime import date
from pathlib import Path

from payout_sources import PR_URL, cents

EXPENSE_URL = 'https://opencollective.com/appium/expenses/'

# Keep mutation text stable: it is part of the review ID.
CREATE_INVOICE = """mutation Submit($expense: ExpenseCreateInput!) {
  createExpense(account:{slug:"appium"}, expense:$expense) { legacyId status }
}"""
INVITE = """mutation Invite($expense: ExpenseInviteDraftInput!) {
  draftExpenseAndInviteUser(account:{slug:"appium"}, expense:$expense,
    skipInvite:false, lockedFields:[AMOUNT, TYPE, DESCRIPTION, PAYEE]) { legacyId status }
}"""


def setting(name):
    value = os.getenv(name)
    path = Path.home() / '.env'
    if not value and path.is_file():
        for line in path.read_text().splitlines():
            match = re.fullmatch(
                r'\s*(?:export\s+)?'
                + re.escape(name)
                + r'\s*=\s*["\x27]?([^\s"\x27#]+)["\x27]?\s*(?:#.*)?',
                line,
            )
            if match:
                value = match[1]
    return value


def token():
    value = setting('OPENCOLLECTIVE_TOKEN')
    if not value:
        raise ValueError('Set OPENCOLLECTIVE_TOKEN in environment or ~/.env')
    return value


def graphql(query, **variables):
    connection = http.client.HTTPSConnection('api.opencollective.com', timeout=40)
    try:
        connection.request(
            'POST',
            '/graphql/v2',
            json.dumps({'query': query, 'variables': variables}),
            {'Content-Type': 'application/json', 'Personal-Token': token()},
        )
        response = connection.getresponse()
        if response.status != 200:
            raise RuntimeError(f'HTTP {response.status}')
        result = json.load(response)
        if result.get('errors') or not result.get('data'):
            raise RuntimeError(
                'Open Collective request failed: '
                + ', '.join(
                    (e.get('extensions') or {}).get('code', 'GraphQL error')
                    for e in result.get('errors', [])
                )
            )
        return result['data']
    finally:
        connection.close()


def existing_expenses(filter_clause):
    """Page through Appium expenses for one internally generated search filter."""
    query = """
    query($offset: Int!) {
      expenses(account: {slug: "appium"}, limit: 100, offset: $offset, FILTER) {
        totalCount
        nodes { legacyId description status payee { slug } items { description } draft }
      }
    }
    """.replace('FILTER', filter_clause)
    offset = 0
    while True:
        page = graphql(query, offset=offset)['expenses']
        yield from page['nodes']
        offset += len(page['nodes'])
        if offset >= page['totalCount']:
            return
        if not page['nodes']:
            raise RuntimeError('Incomplete expense list')


def payee_and_items(expense):
    # For invitations the top-level payee can be the inviter.
    draft = expense['draft'] or {}
    payee = draft.get('payee') or expense['payee'] or {}
    items = draft.get('items') or expense['items'] or []
    return payee.get('slug'), items


def preflight(recipients, month):
    """Confirm account slugs and check accessible drafts and monthly expenses."""
    slugs = {recipient['slug'] for recipient in recipients}
    approved_prs = {url for recipient in recipients for url in recipient['prs']}
    for recipient in recipients:
        slug = recipient['slug']
        account = graphql('query($s: String!) { account(slug: $s) { slug } }', s=slug)['account']
        if not account or account['slug'] != slug:
            raise ValueError('Account mismatch: ' + slug)

    year, number = month.split('-')
    variants = {month, f'{year}-{int(number)}'}
    month_pattern = re.compile(r'(?<!\d)(?:' + '|'.join(sorted(variants)) + r')(?!\d)')
    filters = ['status:[DRAFT]'] + [f'searchTerm:"{value}"' for value in sorted(variants)]
    for clause in filters:
        for expense in existing_expenses(clause):
            if expense['status'] == 'DRAFT' and not expense['draft']:
                raise ValueError('Cannot inspect draft ' + str(expense['legacyId']))
            payee, items = payee_and_items(expense)
            same_month = month_pattern.search(expense['description'] or '')
            same_recipient = not payee or payee in slugs
            text = ' '.join(item.get('description') or '' for item in items)
            shared_pr = approved_prs.intersection(PR_URL.findall(text))
            if (same_month and same_recipient) or shared_pr:
                raise ValueError(
                    'Check possible duplicate ' + EXPENSE_URL + str(expense['legacyId'])
                )


def check_operator(recipients, submit_self):
    operator = graphql('{loggedInAccount{slug}}')['loggedInAccount']
    if not operator or any(
        (person['slug'] == operator['slug']) != submit_self for person in recipients
    ):
        raise ValueError('Signed-in account does not match the reviewed action')


def submit(payout, submit_self):
    item = {
        'description': payout['description'],
        'amountV2': {'valueInCents': payout['amount'], 'currency': 'USD'},
    }
    expense = {
        'description': payout['title'],
        'currency': 'USD',
        'type': 'INVOICE',
        'payee': {'slug': payout['slug']},
        'items': [item],
    }
    if submit_self:
        expense['payoutMethod'] = {'publicId': setting('OPENCOLLECTIVE_PAYOUT_METHOD')}
        item['incurredAt'] = date.today().isoformat() + 'T00:00:00.000Z'
        return graphql(CREATE_INVOICE, expense=expense)['createExpense']
    return graphql(INVITE, expense=expense)['draftExpenseAndInviteUser']


def verify(payout, expense_id):
    query = """
    query($id: Int!) {
      expense(expense: {legacyId: $id}) {
        status description type amountV2 { value currency }
        draft payee { slug } items { description }
      }
    }
    """
    expense = graphql(query, id=expense_id)['expense']
    payee, items = payee_and_items(expense)
    amount = expense['amountV2']
    if (
        payee != payout['slug']
        or cents(str(amount['value'])) != payout['amount']
        or amount['currency'] != 'USD'
        or expense['type'] != 'INVOICE'
        or expense['description'] != payout['title']
        or [item['description'] for item in items] != [payout['description']]
    ):
        raise RuntimeError('Check returned expense ' + EXPENSE_URL + str(expense_id))
    return expense['status']
