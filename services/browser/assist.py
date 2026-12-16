"""Owner-operated Playwright form handoff. No model or stored browser credentials."""
from getpass import getpass
from http.cookiejar import CookieJar
import json
import os
import shutil
import sys
import time
from urllib.parse import urlsplit, urlencode
from urllib.request import build_opener, HTTPCookieProcessor, ProxyHandler, Request
from uuid import uuid4
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:3090/api/personal/"
client = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))

def post(route, data):
    req = Request(BASE+route, json.dumps(data).encode(), {'Content-Type':'application/json','X-RAJ':'1'})
    with client.open(req, timeout=8) as resp:
        return json.load(resp)

def main(url, account, values):
    target = urlsplit(url)
    if target.scheme != 'https' or not target.hostname or target.username is not None or target.port not in (None,443):
        raise ValueError('Enter a trusted HTTPS form page')
    if not isinstance(values,dict) or not values or not all(isinstance(v,str) for v in values.values()):
        raise ValueError('Expected an object with field names and text values')
    post("login",dict(password=getpass("RAJ password (hidden) ")))
    try:
        with sync_playwright() as p:
            browser=p.chromium.launch(headless=False,executable_path=os.getenv('RAJ_CHROMIUM') or shutil.which('chromium'))
            context=browser.new_context(service_workers="block",accept_downloads=False)
            page=context.new_page()
            page.goto(url,wait_until="domcontentloaded")
            input("Sign in yourself if needed. Return to the form, then press Enter here. ")
            if urlsplit(page.url).netloc != target.netloc or urlsplit(page.url).scheme != 'https':
                raise ValueError("Unexpected origin")
            # Capture a static snapshot. Filling the preview never runs page scripts or sends keystrokes.
            form=page.locator("form").evaluate("""f => ({url:f.action,method:f.method,inputs:Array.from(f.elements)
            .filter(el=>!el.disabled && el.name).map(el=>[el.name,el.type])})""")
            dest=urlsplit(form['url'])
            if (dest.scheme!='https' or dest.netloc!=target.netloc or dest.query or dest.fragment
                or form['method']!='post' or len(form['inputs'])!=len(values)
                or set(k for k,_ in form['inputs'])!=set(values)
                or any(t not in ('text','textarea','email','number') for _,t in form['inputs'])):
                raise ValueError("Requires one simple same-origin POST form with exactly the supplied fields")
            cookies=context.cookies(form['url'])
            page.close()
            preview=browser.new_page(java_script_enabled=False,offline=True)
            from html import escape
            preview.set_content('<h2>RAJ · Check your submission</h2><pre>'+escape(json.dumps(values,ensure_ascii=False,indent=2))+'</pre>')
            action=dict(url=form['url'],account=account,fields=values,nonce=str(uuid4()))
            ref=post('browser/request',action)['id']
            print("Open RAJ → Approvals. Verify the account, destination and every field.")
            for _ in range(450):
                if cookies!=context.cookies(form['url']):
                    raise ValueError('Session changed. Start a fresh review.')
                state=post('browser/consume',dict(id=ref,action=action))['status']
                if state!='pending': break
                time.sleep(2)
            if state!='authorized':
                print('No submission.', state)
                return
            status='unknown'
            try:
                response=context.request.post(form['url'],data=urlencode(values),
                  headers={'Content-Type':'application/x-www-form-urlencoded'},max_redirects=0,max_retries=0,timeout=20000)
                if response.ok: status='sent'
                print('HTTP',response.status,'Check the destination before repeating any action.')
            finally:
                post('browser/result',dict(id=ref,status=status))
            browser.close()
    finally:
        post('logout',{})

if __name__=='__main__':
    if len(sys.argv)!=4: raise SystemExit('Usage: assist.py HTTPS_PAGE ACCOUNT_LABEL FIELDS.json')
    with open(sys.argv[3],encoding='utf8') as f:
        main(sys.argv[1],sys.argv[2],json.load(f))
