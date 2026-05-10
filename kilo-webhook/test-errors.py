"""Capture all JS errors from page load."""
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    pg = b.new_page()
    
    errors = []
    pg.on('console', lambda msg: errors.append(f'[{msg.type}] {msg.text}'))
    pg.on('pageerror', lambda err: errors.append(f'[UNCAUGHT] {err.message}'))
    
    try:
        pg.goto('http://localhost:3069', timeout=20000)
        pg.wait_for_timeout(3000)
    except Exception as e:
        print(f'Navigation error: {e}')

    print('All console output:')
    for e in errors:
        print(f'  {e}')

    # Check status dot
    try:
        status = pg.locator('#statusDot').get_attribute('class')
        text = pg.locator('#statusText').inner_text()
        print(f'\nStatus dot: {status}')
        print(f'Status text: {text}')
        btn = pg.locator('#sendBtn').is_disabled()
        print(f'Send button disabled: {btn}')
    except Exception as e:
        print(f'\nUI check error: {e}')

    b.close()
