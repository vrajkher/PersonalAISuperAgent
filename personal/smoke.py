"""Optional browser regression. Run after building, with playwright and Chromium."""
import os
from urllib.parse import parse_qs, urlsplit
from base64 import b64encode
import secrets
import shutil
import socket
import subprocess
import tempfile
import time
from playwright.sync_api import sync_playwright

with tempfile.TemporaryDirectory() as home, socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    password = secrets.token_hex(24)
    env = dict(PATH=os.environ["PATH"], RAJ_HOME=home, RAJ_PASSWORD=password, PORT=str(port))
    env.update(GOOGLE_CLIENT_ID="offline", GOOGLE_CLIENT_SECRET="fixture",
               RAJ_GOOGLE_KEY=b64encode(secrets.token_bytes(32)).decode(),
               WORKSPACE_REDIRECT_URI=f"http://127.0.0.1:{port}/api/personal/workspace/callback")
    child = subprocess.Popen(["node", "dist/server.mjs"], env=env)
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=shutil.which("chromium"))
            page = browser.new_page(viewport={"width": 1280, "height": 800})
            page.set_default_timeout(6000)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            url = f"http://127.0.0.1:{port}"
            for _ in range(20):
                try:
                    page.goto(url)
                    break
                except Exception:
                    time.sleep(.2)
            assert page.request.get(url+"/api/personal/state").status == 401
            page.locator('[name=password]').fill(password)
            page.get_by_text("Sign in").click()
            page.get_by_text("What are we working on?").wait_for()
            def action(path, data, expected=200):
                response = page.request.post(url+"/api/personal/"+path, data=data, headers={"X-RAJ":"1"})
                assert response.status == expected, (path,response.status)
                return response.json()

            # Intercept consent locally. No Google traffic or real credentials.
            page.locator("nav button").nth(12).click()
            page.locator('select[name="gmail"]').select_option("read")
            page.route("https://accounts.google.com/**", lambda route: route.fulfill(
                content_type="text/html", body="<p>Offline consent</p>"))
            page.get_by_text("Connect Google Account", exact=True).click()
            page.get_by_text("Offline consent").wait_for()
            auth = parse_qs(urlsplit(page.url).query)
            assert auth["code_challenge_method"] == ["S256"]
            assert "gmail.readonly" in auth["scope"][0] and "gmail.compose" not in auth["scope"][0]
            page.goto(auth["redirect_uri"][0]+"?error=access_denied&state="+auth["state"][0])
            page.get_by_text("Google Workspace MCP", exact=True).wait_for()
            assert page.request.get(url+"/api/personal/state").json()["workspace"]["accounts"] == []

            # Exercise approval consumption without making an outbound form request.
            form = dict(url="https://example.org/draft",account="sample",fields={"city":"Surat"},
                        nonce="4912b7ae-4d96-4bbc-b198-46ba6a27c519")
            ref = action("browser/request",form)["id"]
            assert action("browser/consume",dict(id=ref,action=form))["status"]=="pending"
            action("approvals/"+ref+"/decision",dict(accept=True))
            action("browser/consume",dict(id=ref,action={**form,"account":"other"}),400)
            assert action("browser/consume",dict(id=ref,action=form))["status"]=="authorized"
            assert action("browser/consume",dict(id=ref,action=form))["status"]=="sending"
            action("browser/result",dict(id=ref,status="unknown"))
            page.locator("nav button").nth(3).click()
            page.locator("[name=title]").fill("Language")
            page.locator("[name=body]").fill("ગુજરાતી")
            page.get_by_text("Review preference").click()
            page.get_by_text("Approve", exact=True).click()
            page.get_by_text("Nothing here yet.").wait_for()
            page.locator("nav button").nth(3).click()
            page.locator("article").get_by_text("ગુજરાતી").wait_for()
            page.locator("nav button").nth(5).click()
            page.locator("[name=prompt]").fill("Prepare summary")
            page.locator("[name=due]").fill("2099-01-01T09:00")
            page.get_by_text("Review schedule").click()
            page.get_by_text("Approve", exact=True).click()
            page.get_by_text("Nothing here yet.").wait_for()
            page.locator("nav button").nth(5).click()
            page.get_by_text("Prepare summary", exact=True).wait_for()
            page.locator("nav button").nth(2).click()
            page.locator("input[type=file]").set_input_files(dict(name="example.csv", mimeType="text/csv", buffer=b"amount\n0.1\n0.2"))
            page.locator("select[name=file] option").nth(1).wait_for(state="attached")
            if page.locator('option[value=super]').first.is_enabled():
                page.locator("select[name=mode]").select_option("super")
                page.locator("input[name=adaptive]").check()
                page.get_by_text("Adaptive permissions", exact=True).wait_for()
                page.locator("select[name=office]").select_option("pptx")
                assert page.locator("select[name=office]").input_value() == "pptx"
            page.locator("nav button").nth(2).click()
            page.get_by_text("Preview", exact=True).click()
            page.locator(".preview img").wait_for()
            page.wait_for_function('document.querySelector(".preview img")?.naturalWidth > 0')
            page.locator("nav button").nth(1).click()
            page.locator("summary").filter(has_text="Search full history").click()
            page.locator("input[name=q]").fill("example")
            page.get_by_text("Search history", exact=True).click()
            page.get_by_text("No matches", exact=True).wait_for()
            page.locator("nav button").nth(12).click()
            page.get_by_text("MCP and custom tools", exact=True).wait_for()
            for n in range(17):
                page.locator("nav button").nth(n).click()
                page.set_viewport_size({"width": 390,"height": 844})
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), n
                page.set_viewport_size({"width":1280,"height":800})
            assert not errors, errors
            page.get_by_text("Sign out", exact=True).click()
            page.locator("[name=password]").wait_for()
            print("Browser smoke passed")
            browser.close()
    finally:
        child.terminate()
        child.wait(timeout=10)
