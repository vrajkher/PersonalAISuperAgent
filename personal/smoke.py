"""Optional browser regression. Run after building, with playwright and Chromium."""
import os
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
            page.locator("nav button").nth(3).click()
            page.locator("[name=title]").fill("Language")
            page.locator("[name=body]").fill("ગુજરાતી")
            page.get_by_text("Save preference").click()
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
            for n in range(10):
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
