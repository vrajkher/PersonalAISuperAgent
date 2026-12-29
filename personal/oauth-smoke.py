"""Offline SIWC acceptance test. The browser and server use synthetic credentials exclusively."""
import os
import secrets
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import urlparse, parse_qs, urlencode
from playwright.sync_api import sync_playwright

# Inject only in this child process. Unrecognized network requests fail closed.
fixture = """
import {generateKeyPairSync,sign} from 'node:crypto'
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048})
const auth='https://auth.openai.com'
const encode=o=>Buffer.from(JSON.stringify(o)).toString('base64url')
globalThis.fetch=async(url,opts={})=>{
 url=String(url)
 if(url===auth+'/.well-known/openid-configuration')
   return Response.json({issuer:auth,jwks_uri:auth+'/keys',revocation_endpoint:auth+'/revoke'})
 if(url===auth+'/keys')return Response.json({keys:[{...publicKey.export({format:'jwk'}),kid:'fixture'}]})
 if(url===auth+'/revoke')return new Response('')
 if(url===auth+'/api/accounts/oauth/token'){
   const now=Math.floor(Date.now()/1000)
   const body=encode({alg:'RS256',kid:'fixture'})+'.'+encode({iss:auth,aud:'demo',sub:'owner',email:'demo@example.test',nonce:opts.body.get('code'),iat:now,exp:now+900})
   const jwt=body+'.'+sign('sha256',Buffer.from(body),privateKey).toString('base64url')
   return Response.json({access_token:'fake',refresh_token:'fake-refresh',expires_in:3600,id_token:jwt,scope:'offline_access resource.invoke chatgpt.tokens.use.direct'})
 }
 if(url==='https://api.openai.com/v1/models')
   return Response.json({models:[{slug:'fixture',display_name:'Demo model',visibility:'list'}]})
 if(url==='https://api.openai.com/v1/responses'){
   const {instructions}=JSON.parse(opts.body)
   const delta=instructions.includes('Role: manager')?JSON.stringify({criteria:'sum',jobs:[{role:'finance',job:'Sum'}]}):
     instructions.includes('Role: review')?JSON.stringify({pass:true,answer:'Checked result'}):'Fixture reply'
   return new Response('data: '+JSON.stringify({type:'response.output_text.delta',delta})+'\\n\\ndata: {"type":"response.completed"}\\n\\n')
 }
 throw Error('Unexpected request')
}
"""
with tempfile.TemporaryDirectory() as home, socket.socket() as sock:
    sock.bind(('127.0.0.1', 0))
    port = sock.getsockname()[1]
    sock.close()
    path = Path(home, 'fixture.mjs')
    path.write_text(fixture)
    password = secrets.token_hex(24)
    env = dict(PATH=os.environ['PATH'], RAJ_HOME=home, RAJ_PASSWORD=password, PORT=str(port))
    child = subprocess.Popen(['node', '--import', str(path), 'dist/server.mjs'], env=env)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=shutil.which('chromium'))
            page = browser.new_page(viewport={'width': 390, 'height': 844}, service_workers='block')
            page.set_default_timeout(9000)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            base = 'http://127.0.0.1:' + str(port)

            def intercept(route):
                url = route.request.url
                if url.startswith(base + '/'):
                    return route.continue_()
                if not url.startswith('https://auth.openai.com/api/accounts/authorize?'):
                    return route.abort()
                params = parse_qs(urlparse(url).query)
                assert params['redirect_uri'][0] == base + '/auth/callback'
                assert params['code_challenge_method'] == ['S256']
                query = urlencode(dict(client_id='demo', code=params['nonce'][0], state=params['state'][0]))
                route.fulfill(status=302, headers={'Location': base + '/auth/callback?' + query})

            page.route('**/*', intercept)
            for i in range(30):
                try:
                    page.goto(base)
                    break
                except Exception:
                    time.sleep(.15)
            page.locator('[name=password]').fill(password)
            page.get_by_text('Sign in', exact=False).click()
            nav = page.locator('nav button')

            def open_page(n):
                page.set_viewport_size({'width': 1240, 'height': 840})
                nav.nth(n).click()
                page.set_viewport_size({'width': 390, 'height': 844})

            open_page(9)
            page.get_by_text('Continue with ChatGPT').click()
            page.get_by_text('1 model', exact=True).wait_for()
            option = page.locator('select[name=model] option[value^=chatgpt]').first
            page.locator('select[name=model]').select_option(option.get_attribute('value'))
            page.get_by_text('Save settings', exact=True).click()
            page.wait_for_function("""async () => (await (await fetch('/api/personal/state')).json()).config.model.startsWith('chatgpt:')""")
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            open_page(0)
            page.get_by_text('Using ChatGPT plan', exact=False).first.wait_for()
            message = page.locator('[aria-label=Message]')
            message.fill('Quick demo')
            page.locator('.composer button.primary').click()
            page.get_by_text('Fixture reply', exact=True).first.wait_for()
            page.locator('select[name=mode]').select_option('agent')
            page.locator('[name=reviewTeam]').check()
            message.fill('Plan demo')
            page.locator('.composer button.primary').click()
            page.get_by_text('Review paused tasks', exact=False).first.click()
            page.get_by_text('Approve models and run').click()
            page.wait_for_function("""async () => (await (await fetch('/api/personal/state')).json())
                .tasks.some(t=>t.result==='Checked result' && t.status==='done')""")
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            open_page(9)
            page.once('dialog', lambda dialog: dialog.accept())
            page.get_by_text('Disconnect', exact=True).click()
            page.get_by_text('Reconnect', exact=True).wait_for()
            assert 'fake-refresh' not in page.request.get(base+'/api/personal/state').text()
            assert not errors, errors
            browser.close()
            print('Offline OAuth, Quick Chat, team approval, mobile and disconnect passed')
    finally:
        child.terminate()
        child.wait(timeout=10)
