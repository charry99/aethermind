# Due Diligence Checklist

Buyer: verify each item yourself. Seller: provide evidence, never credentials.

## Product
- [ ] Open live staging, demo login, confirm DEMO labelling and read-only demo writes 403
- [ ] Fresh org: register, create agent, mission draft to settled, ledger balanced
- [ ] Emergency stop blocks then releases. Cross-tenant access 403/404
- [ ] 3D modes render, node inspect matches records, WebGL fallback works

## Code and tests
- [ ] Clone repo, npm install, npm test: expect 116/116 local, 0 skipped
- [ ] Read docs/PHASE_16_* audit, remediation and open risks
- [ ] Read docs/3D-STATE-MAPPING.md, spot-check a node against its record
- [ ] Migrations 0001-0008 present with rollbacks, checksum/idempotency tests pass
- [ ] Dependency list reviewed (three only), license files checked by buyer counsel

## Security
- [ ] MFA setup gate, lockout 429, cookie flags, CSP header, CSRF 403 verified
- [ ] Secret scan of repo history: no keys, backups or .env values committed
- [ ] Open risks accepted in writing: DNS TOCTOU, A2A JWS, MCP OAuth, WAF, anchoring
- [ ] Buyer plan for external audit before any production or real-finance use

## Commercial
- [ ] Confirm $0 revenue, no users/customers/contracts transfer
- [ ] Confirm no domain, trademark registration or social accounts included unless listed
- [ ] Escrow provider, fees, inspection period and release conditions agreed in writing
- [ ] Tax and legal review by both sides in their jurisdictions

## Transfer readiness
- [ ] Asset inventory signed: code, docs, buyer pack, gallery, sale page
- [ ] Excluded list signed: secrets, backups, personal data, other projects
- [ ] Buyer Cloudflare/Resend accounts ready, credential rotation plan ready
