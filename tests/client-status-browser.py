"""Local status workflow checks. All Supabase traffic uses synthetic responses."""
from pathlib import Path
exec(Path('tests/dashboard-privacy-browser.py').read_text().split('\nwith sync_playwright()')[0])
base_intercept = intercept
status_calls = []
fail_status_save = True
client['notes'] = 'General operational notes'
recipients = [
    {'email': 'pm@eagleinfoservice.com', 'roles': ['Stuart / Operations']},
    {'email': 'adnan@gethyperke.com', 'roles': ['Adnan', 'SDR']},
    {'email': 'arjavjain777@gmail.com', 'roles': ['Arjav (Gmail)']},
    {'email': 'arjav@eagleinfoservice.com', 'roles': ['Arjav (work)']},
    {'email': 'atishay@eagleinfoservices.com', 'roles': ['Atishay']},
    {'email': 'channel@example.slack.com', 'roles': ['Slack channel']},
]
changes = []

def intercept(route):
    request = route.request
    path = urlparse(request.url).path
    if path.endswith('/rpc/can_manage_client_status'):
        route.fulfill(json=admin_access)
    elif path.endswith('/rpc/get_client_status_context'):
        assert admin_access
        route.fulfill(json={'client_code': 'TEST', 'client_id': 1, 'client_name': 'Sample Client', 'current_status': client['relationship_status'], 'updated_at': client['updated_at'], 'statuses': ['ACTIVE','PAUSED','CANCELLED'], 'recipients': recipients, 'missing_roles': ['Account manager','Inbox manager'], 'billing_verification': 'unverified', 'recent_changes': changes})
    elif path.endswith('/rpc/change_client_status'):
        payload = json.loads(request.post_data)
        status_calls.append(payload)
        if fail_status_save:
            route.fulfill(status=409, json={'message': 'Test save rejected; no change committed'})
        else:
            before = client['relationship_status']
            client['relationship_status'] = payload['p_new_status']
            client['updated_at'] = '2027-01-02T12:00:00Z'
            changes[:] = [{'id': payload['p_request_id'], 'previous_status': before, 'new_status': payload['p_new_status'], 'note': payload['p_note'], 'last_working_day': payload['p_last_working_day'], 'actor_email': user['email'], 'occurred_at': client['updated_at'], 'missing_roles': ['Account manager','Inbox manager'], 'notifications': [{**recipient, 'status': 'queued', 'attempts': 0, 'last_error': None} for recipient in recipients]}]
            route.fulfill(json={'id': payload['p_request_id'], 'new_status': payload['p_new_status'], 'replayed': False})
    else:
        base_intercept(route)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/chromium')
    context = browser.new_context(viewport={'width':1280,'height':900})
    context.route('**/*.supabase.co/**', intercept)
    context.add_init_script('localStorage.setItem("sb-onnbdclahsxoqdfgdsbm-auth-token", ' + json.dumps(json.dumps(session)) + ');')
    page = context.new_page()
    page.goto(f'{TEST_BASE_URL}/clients')
    page.get_by_role('row').filter(has_text='Sample Client').click()
    page.get_by_role('button', name='Change status', exact=True).click()
    dialog = page.get_by_role('dialog', name='Change client status', exact=True)
    dialog.get_by_text('Billing information not yet verified', exact=True).wait_for()
    page.set_viewport_size({'width':390,'height':844})
    page.wait_for_timeout(400)
    assert dialog.evaluate('element => element.getBoundingClientRect().width <= window.innerWidth')
    dialog.get_by_label('New status', exact=True).select_option('PAUSED')
    submit = dialog.get_by_role('button', name='Pause client and notify team', exact=True)
    assert submit.is_disabled()
    dialog.get_by_label('Operational comment', exact=True).fill('Client requested a pause. Operations should verify sending has stopped.')
    dialog.get_by_label('Last working day', exact=True).fill('2027-01-02')
    dialog.get_by_role('checkbox').check()
    dialog.get_by_text('Notification recipients (6)', exact=True).click()
    assert dialog.get_by_text('pm@eagleinfoservice.com', exact=True).is_visible()
    assert dialog.get_by_text('Missing recipient details for', exact=False).is_visible()
    submit.click()
    dialog.get_by_text('Test save rejected; no change committed', exact=True).wait_for()
    assert client['relationship_status'] == 'ACTIVE'
    assert changes == []
    fail_status_save = False
    submit.click()
    dialog.get_by_text('Latest status change', exact=True).wait_for()
    assert status_calls[0]['p_request_id'] == status_calls[1]['p_request_id']
    assert len(changes) == 1 and client['notes'] == 'General operational notes'
    assert dialog.get_by_text('queued', exact=True).count() == 6
    assert not any(path.endswith('/functions/v1/send-mail') for _, path, _, _ in requests)
    dialog.get_by_role('button', name='Done', exact=True).click()
    assert page.get_by_role('dialog').get_by_text('PAUSED', exact=True).count() > 0
    page.keyboard.press('Escape')
    admin_access = False
    page.goto(f'{TEST_BASE_URL}/clients')
    page.get_by_role('row').filter(has_text='Sample Client').click()
    page.get_by_text('Status changes are managed by Arjav and Atishay.', exact=True).wait_for()
    assert page.get_by_role('button', name='Change status', exact=True).count() == 0
    browser.close()
print('Status UI passed permission visibility, required fields, unverified billing, recipient preview, failed-save handling, retry identity and preserved general notes.')
