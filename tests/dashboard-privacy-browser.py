"""Local browser smoke test with synthetic auth and intercepted Supabase responses.
Run against npm run dev on 127.0.0.1:8080. No hosted data is read or changed.
"""
import os
import base64
import json
import time
from pathlib import Path
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright

TEST_BASE_URL = os.environ.get('DASHBOARD_TEST_URL', 'http://127.0.0.1:8080')

claims = {'sub': '11111111-1111-4111-8111-111111111111', 'role': 'authenticated', 'exp': int(time.time()) + 3600}
encode = lambda value: base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip('=')
token = encode({'alg': 'HS256', 'typ': 'JWT'}) + '.' + encode(claims) + '.test'
user = {'id': claims['sub'], 'email': 'arjav@eagleinfoservice.com', 'aud': 'authenticated', 'role': 'authenticated', 'app_metadata': {}, 'user_metadata': {}}
session = {'access_token': token, 'refresh_token': 'synthetic-test', 'expires_at': claims['exp'], 'expires_in': 3600, 'token_type': 'bearer', 'user': user}
client = {'client_code': 'TEST', 'client_id': 1, 'client_name': 'Sample Client', 'relationship_status': 'ACTIVE', 'relationship_type': 'DFY', 'bonus_pool_monthly': 75, 'created_at': '2026-01-01T00:00:00Z', 'updated_at': '2026-01-01T00:00:00Z', 'correspondence_emails': [], 'correspondence_categories': [], 'recurring_cost_usd': 987654, 'avg_dollar_gen_pm': 876543}
requests = []
fail_export_log = False
admin_access = True
missing_backend = False

def intercept(route):
    request = route.request
    parsed = urlparse(request.url)
    requests.append((request.method, parsed.path, parse_qs(parsed.query), request.post_data))
    result = []
    status = 200
    if '/auth/v1/user' in parsed.path:
        result = user
    elif '/rpc/can_view_dashboard_activity' in parsed.path:
        status, result = (404, {'code': 'PGRST202', 'message': 'Missing migration'}) if missing_backend else (200, admin_access)
    elif '/rpc/record_dashboard_activity' in parsed.path:
        payload = json.loads(request.post_data or '{}')
        if missing_backend or (fail_export_log and payload.get('p_event') == 'clients.export_prepared'):
            status, result = 500, {'message': 'Test logging outage'}
        else:
            result = 1
    elif parsed.path.endswith('/clients'):
        result = client if request.method in ['PATCH', 'POST'] else [client]
    elif parsed.path.endswith('/relationship_statuses'):
        result = [{'name': 'ACTIVE'}]
    elif parsed.path.endswith('/relationship_types'):
        result = [{'name': 'DFY'}]
    elif parsed.path.endswith('/dashboard_activity_log'):
        result = [{'id': 1, 'actor_email': user['email'], 'actor_id': user['id'], 'actor_role': 'authenticated', 'occurred_at': '2026-01-02T12:00:00Z', 'entity_id': 'TEST/1', 'event': 'clients.update', 'entity_type': 'clients', 'changed_fields': ['assigned_sdr_id'], 'details': {'before': {'assigned_sdr_id': None}, 'after': {'assigned_sdr_id': 'sample-sdr'}}}]
    route.fulfill(status=status, json=result, headers={'Content-Range': '0-0/1', 'Access-Control-Expose-Headers': 'Content-Range'})

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/chromium')
    context = browser.new_context(accept_downloads=True)
    context.route('**/*.supabase.co/**', intercept)
    context.add_init_script('localStorage.setItem("sb-onnbdclahsxoqdfgdsbm-auth-token", ' + json.dumps(json.dumps(session)) + ');')
    page = context.new_page()
    page.goto(f'{TEST_BASE_URL}/clients')
    page.get_by_text('Sample Client', exact=True).first.wait_for()
    assert page.get_by_text('$75', exact=True).count() > 0
    with page.expect_download() as download:
        page.get_by_role('button', name='Export', exact=True).click()
    contents = Path(download.value.path()).read_text()
    assert 'bonus_pool_monthly' in contents and '75' in contents
    assert 'recurring_cost_usd' not in contents and '987654' not in contents
    assert 'avg_dollar_gen_pm' not in contents and '876543' not in contents
    assert any(path.endswith('/record_dashboard_activity') and json.loads(body or '{}').get('p_event') == 'clients.export_prepared' for _, path, _, body in requests)
    page.get_by_role('button', name='New Client', exact=True).click()
    assert page.get_by_text('Recurring Cost (USD)', exact=True).count() == 0
    page.get_by_role('tab', name='Targets').click()
    assert page.get_by_text('Bonus Pool (Monthly)', exact=True).count() == 1
    page.keyboard.press('Escape')
    page.get_by_role('row').filter(has_text='Sample Client').click()
    page.get_by_role('tab', name='Targets', exact=True).click()
    page.get_by_label('Bonus Pool (Monthly)').fill('90')
    page.get_by_role('button', name='Save Changes', exact=True).click()
    page.get_by_role('dialog').wait_for(state='hidden')
    edits = [json.loads(body) for method, path, _, body in requests if method == 'PATCH' and path.endswith('/clients')]
    assert any(patch.get('bonus_pool_monthly') == 90 for patch in edits)
    assert all('recurring_cost_usd' not in patch and 'avg_dollar_gen_pm' not in patch for patch in edits)
    fail_export_log = True
    page.get_by_role('button', name='Export', exact=True).click()
    page.get_by_text('Export failed', exact=True).wait_for()
    page.goto(f'{TEST_BASE_URL}/activity')
    page.get_by_role('article', name='Updated a client', exact=True).wait_for()
    assert page.get_by_role('article').filter(has_text=user['email']).count() == 1
    for _, path, query, _ in requests:
        if path.endswith('/clients') and 'select' in query:
            columns = query['select'][0]
            assert '*' not in columns and 'recurring_cost_usd' not in columns and 'avg_dollar_gen_pm' not in columns
    # Ordinary users have no history navigation and cannot load it by URL.
    admin_access = False
    requests.clear()
    page.goto(f'{TEST_BASE_URL}/clients')
    page.get_by_text('Sample Client', exact=True).first.wait_for()
    assert page.get_by_role('link', name='Activity log', exact=True).count() == 0
    page.goto(f'{TEST_BASE_URL}/activity')
    page.wait_for_url('**/clients')
    assert not any(path.endswith('/dashboard_activity_log') for _, path, _, _ in requests)
    # A missing logging backend produces no recurring visit/sign-in pop-up.
    missing_backend = True
    page.goto(f'{TEST_BASE_URL}/clients')
    page.get_by_text('Sample Client', exact=True).first.wait_for()
    page.wait_for_timeout(500)
    page.get_by_role('link', name='Team Members', exact=True).first.click()
    page.wait_for_timeout(500)
    assert page.get_by_text('Activity logging unavailable', exact=True).count() == 0
    assert page.get_by_text('Your visit could not be logged. Contact the dashboard administrator.', exact=True).count() == 0
    browser.close()
print('Browser checks passed for bonuses, safe exports, private history, blocked direct navigation, and quiet missing-backend handling.')
