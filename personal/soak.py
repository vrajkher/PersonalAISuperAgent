"""Probe the local server every minute for a day. Uses no account or model."""
import argparse
import json
import os
import time
import urllib.request

parser = argparse.ArgumentParser()
parser.add_argument('--minutes', type=int, default=1440)
args = parser.parse_args()
if args.minutes < 1:
    parser.error('Minutes must be positive')
url = 'http://127.0.0.1:' + str(int(os.getenv('PORT','3090'))) + '/healthz'
client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
start = time.monotonic()
failures = 0
for tick in range(args.minutes+1):
    time.sleep(max(0, start + tick*60 - time.monotonic()))
    try:
        with client.open(url, timeout=10) as r:
            if json.load(r).get('up') is not True:
                raise ValueError('Unhealthy')
        if time.monotonic() - (start + tick*60) > 15:
            raise TimeoutError('Missed sample')
    except (ValueError, OSError) as exc:
        failures += 1
        print(tick, type(exc).__name__, flush=True)
    if tick % 60 == 0:
        print(tick, 'minutes elapsed, failed samples', failures, flush=True)
raise SystemExit(int(failures != 0))
