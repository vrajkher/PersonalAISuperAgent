"""Read a public HTTPS page at an owner-specified URL with no ambient cookies."""
import base64
import http.client
import io
import ipaddress
import json
import os
import shutil
import socket
import ssl
import sys
from urllib.parse import urljoin, urlsplit

def fetch(url, redirects=3, allowed=None):
    u=urlsplit(url)
    if allowed and u.hostname!=allowed: raise ValueError('Off-site PDF')
    if u.scheme!='https' or not u.hostname or u.username is not None or u.port not in (None,443):
        raise ValueError('Public HTTPS required')
    addrs=socket.getaddrinfo(u.hostname,443,type=socket.SOCK_STREAM)
    for addr in addrs:
        ip=ipaddress.ip_address(addr[4][0])
        if not ip.is_global or ip.is_multicast or ip.is_reserved or getattr(ip,'ipv4_mapped',None):
            raise ValueError('Non-public address')
    # Pin the validated address while preserving TLS SNI and certificate validation.
    conn=http.client.HTTPSConnection(u.hostname,timeout=10,context=ssl.create_default_context())
    conn._create_connection=lambda addr,*args,**kwargs: socket.create_connection((addrs[0][4][0],443),timeout=10)
    proxy=os.environ.get('RAJ_PUBLIC_PROXY')
    if proxy:
        # Only use an operator-supplied proxy which enforces public-only egress.
        address=urlsplit(proxy)
        if address.scheme!='http' or address.username is not None: raise ValueError('Unsupported proxy')
        conn=http.client.HTTPSConnection(address.hostname,address.port,timeout=12,context=ssl.create_default_context())
        conn.set_tunnel(u.hostname,443)
    try:
        conn.request('GET',(u.path or '/')+('?' + u.query if u.query else ''),headers={'User-Agent':'RAJ personal reader/2'})
        r=conn.getresponse()
        if r.status in (301,302,303,307,308) and redirects:
            return fetch(urljoin(url,r.getheader('Location')),redirects-1,allowed)
        if r.status!=200: raise ValueError('Page unavailable')
        buf=r.read(4000001)
        if len(buf)>4000000: raise ValueError('Page too large')
        return r.headers.get_content_type(),buf
    finally:
        conn.close()

def render(data):
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        b=p.chromium.launch(executable_path=os.getenv('RAJ_CHROMIUM') or shutil.which('chromium'))
        page=b.new_page(java_script_enabled=False,service_workers='block',offline=True,accept_downloads=False)
        page.route('**/*',lambda route:route.abort())
        page.set_content(data.decode('utf-8','replace'),wait_until='domcontentloaded',timeout=8000)
        text=page.locator('body').inner_text()[:16000]
        links=page.locator('a[href]').evaluate_all('els=>els.slice(0,30).map(a=>[a.innerText,a.getAttribute("href")])')
        # Extract visible tabular data without running publisher scripts.
        tables=page.locator('table').evaluate_all('tables=>tables.slice(0,6).map(t=>Array.from(t.rows).slice(0,80).map(r=>Array.from(r.cells).slice(0,16).map(c=>c.innerText.slice(0,180))))')
        image=page.screenshot(timeout=6000)
        b.close()
        return dict(tables=json.dumps(tables,ensure_ascii=False)[:14000],links=[pair[1] for pair in links],body=text+'\n'+json.dumps(links,ensure_ascii=False)[:3000],image=base64.b64encode(image).decode())

if __name__=='__main__':
    request=json.load(sys.stdin)
    url=request['url']
    kind,data=fetch(url,allowed=urlsplit(url).hostname if request.get('linked') or request.get('sameHost') else None)
    if request.get('linkedChild') and kind!='application/pdf':raise ValueError('PDF required')
    if kind=='application/pdf':
        from pypdf import PdfReader
        body='\n'.join('Page '+str(i+1)+' '+p.extract_text() for i,p in enumerate(PdfReader(io.BytesIO(data)).pages))
        print(json.dumps(dict(body=body[:16000],pdf=base64.b64encode(data).decode())))
    elif kind=='text/html':
        page=render(data)
        links=[]
        candidates=[]
        for item in page['links']:
            href=urljoin(url,item)
            u=urlsplit(href)
            if u.scheme=='https' and u.netloc==urlsplit(url).netloc and len(href)<=500 and href not in candidates:
                candidates.append(href)
        page['candidates']=candidates[:10]
        if request.get('linked'):
            for item in page['links']:
                href=urljoin(url,item)
                u=urlsplit(href)
                if (u.scheme=='https' and u.hostname==urlsplit(url).hostname and
                    u.path.lower().endswith('.pdf') and href not in links):
                    links.append(href)
        page['links']=links[:3]
        print(json.dumps(page))
    elif kind=='text/plain':print(json.dumps(dict(body=data.decode('utf8','replace')[:16000])))
    else:raise ValueError('Unsupported type')
