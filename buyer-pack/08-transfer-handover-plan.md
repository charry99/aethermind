# Transfer and Handover Plan

Escrow only. Nothing transfers before cleared payment. No secrets ever transfer.

## Included assets
- Source code repository (full history as agreed), docs, tests, migrations
- Buyer pack: deck, one-pager, catalogs, demo script, gallery, listing drafts
- Sale page source, design assets and fonts as bundled (buyer verifies font licenses)
- Staging deployment runbook and backup/restore drill scripts

## Excluded
- All secrets and API keys, D1 backups (contain password hashes), personal data
- Seller accounts: Cloudflare, GitHub, email, Telegram, other projects
- Any revenue, users or contracts: none exist to transfer

## Steps
1. Offer accepted in writing: price, currency, escrow provider, fees, inspection days.
2. Buyer funds escrow. Seller freezes feature work, tags release commit, final test run recorded.
3. Seller transfers repo ownership or a clean archive plus checksum to escrow inspection.
4. Buyer deploys to buyer Cloudflare account: new Worker, new D1, migrations applied,
   buyer-generated secrets (account key, Resend, webhook), cron enabled.
5. Buyer verification: health, demo, fresh org mission to settled, tests, backup drill.
6. Inspection period ends, escrow releases, seller deletes staging data on buyer confirmation
   or transfers staging project if both agree in writing.
7. Optional paid handover support only if separately agreed. Default: documents only.

## Rollback and safety
- If inspection fails on a material misstatement, escrow refund per provider rules.
- Seller keeps no buyer credentials. Buyer rotates everything, including account key,
  which invalidates encrypted MFA secrets from any copied data. Fresh data is recommended.
- Legal: asset purchase agreement, IP assignment, no-warranty staging disclosure,
  both sides take independent legal and tax advice.
