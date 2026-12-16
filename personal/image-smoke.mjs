// Build-time smoke under the unprivileged runtime identity. No provider or credentials required.
import {spawn,execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {once} from 'node:events'
const home=mkdtempSync('/tmp/raj-')
const env={PORT:'19364',HOME:home,PATH:process.env.PATH,RAJ_HOME:home+'/data',RAJ_PASSWORD:randomBytes(30).toString('hex')}
const server=spawn(process.execPath,['dist/server.mjs'],{env,stdio:'inherit'})
try{
 for(let i=0;i<40;i++){
   if((await fetch('http://127.0.0.1:19364/healthz').catch(()=>null))?.ok)break
   if(i===39)throw Error('Image server failed')
   await delay(250)
 }
 execFileSync('.harness/node_modules/.bin/dsh',['--profile','sdk-minimal','--patch','personal/agent/locked.yml','--dump-config'],{env})
 execFileSync('.venv/bin/python',['-c','from services.browser.read import render; assert render(b"<body>Hello</body>")["image"]'],{env})
 console.log('Verified personal server, Harness profile and Chromium as non-root')
}finally{
 if(server.exitCode===null){const closed=once(server,'exit');server.kill();await closed}
 rmSync(home,{recursive:true,force:true})
}
