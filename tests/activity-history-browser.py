"""Exercise activity history using local, synthetic Supabase responses."""
from pathlib import Path
exec(Path('tests/dashboard-privacy-browser.py').read_text().split('\nwith sync_playwright()')[0])
from datetime import datetime, timedelta, timezone
import re

base_intercept = intercept
actor = user['id']

def event(event_id, kind, minutes, **extra):
    return {'id': event_id, 'occurred_at': (datetime(2026, 12, 29, 12, tzinfo=timezone.utc) + timedelta(minutes=minutes)).isoformat(), 'actor_email': user['email'], 'actor_id': actor, 'actor_role': 'authenticated', 'event': kind, 'entity_type': 'dashboard', 'entity_id': None, 'changed_fields': [], 'details': {'path': '/clients'}, **extra}

fixtures = [event(110, 'page.view', 10), event(109, 'page.view', 9, details={'path': '/team-members'}), event(108, 'page.view', 8),
    event(107, 'clients.update', 7, entity_type='clients', entity_id='TEST/1', changed_fields=['assigned_sdr_id', 'bonus_pool_monthly'], details={'before': {'assigned_sdr_id': None, 'bonus_pool_monthly': 50}, 'after': {'assigned_sdr_id': '22222222-2222-4222-8222-222222222222', 'bonus_pool_monthly': 75}}),
    event(106, 'clients.export_prepared', 6, actor_email='staff@example.test', details={'row_count': 12}),
    event(105, 'auth.sign_in', 5, actor_email='staff@example.test')]
fixtures += [event(104 - i, 'page.view', -60 - i, actor_id='other-user', actor_email='staff@example.test') for i in range(52)]
pages_returned = []
activity_queries = []


def intercept(route):
    request = route.request
    parsed = urlparse(request.url)
    query = parse_qs(parsed.query)
    if parsed.path.endswith('/dashboard_activity_log'):
        activity_queries.append(query)
        rows = list(fixtures)
        value = query.get('event', [''])[0]
        if value.startswith('eq.'):
            rows = [row for row in rows if row['event'] == value[3:]]
        elif value.startswith('neq.'):
            rows = [row for row in rows if row['event'] != value[4:]]
        elif value.startswith('in.'):
            options = value[4:-1].split(',')
            rows = [row for row in rows if row['event'] in options]
        if query.get('actor_email'):
            email = query['actor_email'][0].replace('ilike.', '').strip('%*').replace('\\', '')
            rows = [row for row in rows if email.lower() in row['actor_email'].lower()]
        if query.get('or'):
            cursor_id = int(re.search(r'id\.lt\.(\d+)', query['or'][0]).group(1))
            rows = [row for row in rows if row['id'] < cursor_id]
        rows = rows[:int(query.get('limit', ['51'])[0])]
        pages_returned.append([row['id'] for row in rows])
        route.fulfill(json=rows)
    elif parsed.path.endswith('/team_members'):
        route.fulfill(json=[{'id': '22222222-2222-4222-8222-222222222222', 'full_name': 'Alex Manager'}])
    else:
        base_intercept(route)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/chromium')
    context = browser.new_context(viewport={'width': 1280, 'height': 900})
    context.route('**/*.supabase.co/**', intercept)
    context.add_init_script('localStorage.setItem("sb-onnbdclahsxoqdfgdsbm-auth-token", ' + json.dumps(json.dumps(session)) + ');')
    page = context.new_page()
    page.goto('http://127.0.0.1:8080/activity')
    visits = page.get_by_role('article', name='Browsed 2 pages · 3 visits', exact=True)
    visits.wait_for()
    assert not page.get_by_text(actor, exact=True).first.is_visible()
    visits.get_by_text('View all 3 visits', exact=True).click()
    assert visits.locator('li').count() == 3
    page.get_by_label('Group nearby page visits', exact=True).uncheck()
    assert page.get_by_role('article').count() == 50
    page.get_by_label('Group nearby page visits', exact=True).check()
    changed = page.get_by_role('article', name='Updated a client', exact=True)
    changed.get_by_text('View details', exact=True).click()
    changed.get_by_text('Alex Manager', exact=True).wait_for()
    assert changed.get_by_text('Unassigned', exact=True).is_visible()
    assert changed.get_by_text('$75.00', exact=True).is_visible()
    assert changed.get_by_text('Sample Client', exact=False).count() > 0
    first_page_ids = pages_returned[-1][:50]
    # New activity arriving at the top must not repeat events on the next page.
    fixtures.insert(0, event(111, 'page.view', 11))
    page.get_by_role('button', name='Next', exact=True).click()
    page.get_by_text('Page 2. Visit groups may continue on another page.', exact=True).wait_for()
    page.get_by_text('8 recorded events · 1 displayed entry', exact=True).wait_for()
    assert not set(first_page_ids).intersection(pages_returned[-1])
    page.get_by_role('button', name='Refresh', exact=True).click()
    page.get_by_text('Page 1. Visit groups may continue on another page.', exact=True).wait_for()
    page.get_by_label('Activity type', exact=True).select_option('important')
    page.get_by_role('button', name='Apply filters', exact=True).click()
    page.get_by_text('3 recorded events · 3 displayed entries', exact=True).wait_for()
    assert page.get_by_role('article').count() == 3
    page.get_by_label('Activity type', exact=True).select_option('clients')
    page.get_by_role('button', name='Apply filters', exact=True).click()
    page.get_by_text('1 recorded event · 1 displayed entry', exact=True).wait_for()
    assert page.get_by_role('article', name='Updated a client', exact=True).count() == 1
    page.get_by_label('Activity type', exact=True).select_option('clients.export_prepared')
    page.get_by_role('button', name='Apply filters', exact=True).click()
    page.get_by_role('article', name='Prepared a client export · 12 clients', exact=True).wait_for()
    page.get_by_label('User email', exact=True).fill('nobody@example.test')
    page.get_by_role('button', name='Apply filters', exact=True).click()
    page.get_by_text('No matching activity', exact=True).wait_for()
    page.get_by_label('From date', exact=True).fill('2026-12-29')
    page.get_by_label('To date', exact=True).fill('2026-12-29')
    previous_queries = len(activity_queries)
    with page.expect_response('**/rest/v1/dashboard_activity_log?*'):
        page.get_by_role('button', name='Apply filters', exact=True).click()
    assert len(activity_queries) > previous_queries
    bounds = activity_queries[-1]['occurred_at']
    assert len(bounds) == 2 and any(bound.startswith('gte.') for bound in bounds) and any(bound.startswith('lt.') for bound in bounds)
    page.get_by_label('From date', exact=True).fill('2026-12-30')
    page.get_by_label('To date', exact=True).fill('2026-12-29')
    page.get_by_role('button', name='Apply filters', exact=True).click()
    page.get_by_role('alert').get_by_text('Choose an end date on or after the start date.', exact=True).wait_for()
    page.get_by_role('button', name='Reset', exact=True).click()
    page.get_by_text('50 recorded events', exact=False).wait_for()
    page.set_viewport_size({'width': 390, 'height': 844})
    page.wait_for_timeout(400)  # Allow the existing sidebar/padding transition to finish.
    page.screenshot(path='/tmp/activity-history-mobile.png', full_page=True)
    if not page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'):
        print(page.evaluate('Array.from(document.querySelectorAll("main *")).filter(el => el.getBoundingClientRect().right > innerWidth + 1).map(el => ({tag:el.tagName,cls:el.className,right:el.getBoundingClientRect().right})).slice(0,12)'))
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    browser.close()
print('History UI passed grouping, details, friendly names, filters, empty results, date validation, stable pagination, refresh and mobile layout checks.')
