# Google Workspace on a private RAJ server

RAJ still requires the owner's password. Google consent links data to that owner.
Personal and Office are separate authorizations, not separate RAJ users.
Use separate deployments for separate owners. Do not connect office data without authorization.

## Hostinger VPS or another Linux Docker Compose host

1. Follow [private deployment](personal.md). Expose only RAJ via authenticated HTTPS.
   Keep the Compose network dedicated to these two trusted services. Never publish the
   Workspace port. The private HTTP hop carries short-lived Google tokens.
2. In [Google Cloud](https://console.cloud.google.com/auth/clients), configure a Web
   application client. Enable the APIs you select in Gmail, Drive, Docs, Sheets,
   Slides, Forms, Calendar and People (Contacts). Configure consent and test users.
   Register exactly https://assistant.example.org/api/personal/workspace/callback
   after replacing the hostname. This callback belongs to RAJ. Keep the existing
   native Google redirect registered separately if using that connector.
3. In the private .env (mode 0600) set RAJ_WORKSPACE_ORIGIN=https://assistant.example.org
   with your own hostname, COOKIE_SECURE=1, GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.
   Keep the existing RAJ_GOOGLE_KEY or generate one once with openssl rand -base64 32.
   Never paste secrets in chat, Git, logs or tickets. Reserve workspace-personal and
   workspace-office in RAJ_CONNECTORS. Do not use this configuration outside Docker.
4. From the project root run the following commands.

       docker compose -f docker-compose.yml -f compose.workspace.yml config --quiet
       docker compose -f docker-compose.yml -f compose.workspace.yml up -d --build
       docker compose -f docker-compose.yml -f compose.workspace.yml ps

5. In Integrations select only Gmail and leave changes off. Connect Personal,
   authorize with Google and verify the displayed address. Click Discover, select
   search_gmail_messages, review the project grant in Approvals, then choose it in
   Adaptive Super Agent for that project. Ask for one test message. Inspect the
   arguments and approve that call. Repeat separately for Office as needed.
   Grant only necessary tools. Content returned can reach the chosen model.
6. For changes, disconnect and reconnect with the desired services and changes enabled.
   Reapprove grants. Selected scopes can be broader than RAJ's tool list. Some Google
   operations may still require additional Google permissions or admin approval.
   Do not combine private and office tools in one task unless sharing is authorized.

## Operations

The optional sidecar runs [community Workspace MCP](https://github.com/taylorwilsdon/google_workspace_mcp)
2.12.0 in external OAuth mode. RAJ handles Google PKCE and refresh. Check the
verified account on return. A link indicates consent, not a health check. Discovery
tests connectivity. If the consent flow expires or permission is revoked, reconnect.
Each tool call needs an owner decision. Do not retry ambiguous writes without checking Google.
Existing Schedules, Activity and Approvals remain available. This does not enable unattended
MCP actions, new email triggers, or the separate official Google MCP servers.

Disconnect deletes the local encrypted link and invalidates grants. It cannot cancel
an already dispatched action. For provider revocation use Google Account → Security →
Third-party connections. Revocation can affect other connections using that project.
Keep workspace-*.enc private and outside source control. To roll back, disconnect both,
clear RAJ_WORKSPACE_ORIGIN, stop and remove the workspace service using both Compose files,
then start the original Compose stack without removing volumes.

## ગુજરાતી માર્ગદર્શન

Integrations ખોલો. Personal અથવા Office પસંદ કરો. પહેલાં ફક્ત Gmail પસંદ કરીને
Google ખાતું જોડો. દેખાતું ઈમેલ સરનામું તપાસો. Discover દ્વારા સાધન પસંદ કરો.
Approvalsમાં પરવાનગી આપીને એ જ પ્રોજેક્ટના Adaptive Super Agentમાં સાધન પસંદ કરો.
દરેક કામગીરી પહેલાં તેની વિગતો તપાસીને મંજૂરી આપો.
