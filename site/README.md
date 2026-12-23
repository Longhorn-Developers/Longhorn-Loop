# site/

The public pages for `loop.longhorndevelopers.org`: `index`, `privacy`, `terms`
and `support`. Plain HTML, no build step, no dependencies — deliberately. This exists to satisfy two hard requirements and
one soft one, and adding a framework would make it worse at all three.

## Why this exists

**The App Store and Play Store both require a public privacy policy URL.** Not
having one blocks submission entirely. `privacy.html` is that URL. App Store
Connect also asks for a support URL: `support.html`.

**The app links to `privacy`, `terms` and `support`** (`app/config/links.ts`).
When you change what `privacy.html` says about data we collect or who sees it,
bump `POLICY_VERSION` in `app/lib/policyNotice.ts` so people are told in the app,
which the policy promises.

**The domain had nothing behind it.** The apex A record pointed at `192.0.2.1`,
a reserved documentation address, so `longhorndevelopers.org` resolved to
nothing. That matters more than it looks: we send every verification code from
this domain, and a sending domain with no website is a spam signal. UT's
Proofpoint gateway already rejected our previous domain — see
`server/src/email/send.ts` — so we are not spending reputation carelessly.

**And it is the first thing a curious tester types in.** Worth not being blank.

## Deploying

A Cloudflare Worker with static assets only (no script) — see `wrangler.jsonc`.
The pages live in `public/`; everything else in this directory is never
uploaded. From this directory:

    npx wrangler deploy

It deploys to the **Longhorn Developers** Cloudflare account (pinned by
`account_id` in `wrangler.jsonc`, so a login with several accounts doesn't stop
and ask) and serves on `loop.longhorndevelopers.org` plus
`longhorn-loop-site.longhorn-developers.workers.dev`. Both are declared in
`wrangler.jsonc`; don't add or remove domains in the dashboard, or the next
deploy will undo it.

The dashboard's "Add Domain" dialog reports "No zones match" for this subdomain
even though the zone is in the account — don't click "Onboard domain", it tries
to add the zone again. Declaring it in `wrangler.jsonc` (or
`wrangler deploy --domain ...`) attaches it fine.

Each page is served with and without `.html`, so `/privacy.html` and `/privacy` both work
(`html_handling: auto-trailing-slash`), so either URL is safe to submit to the
stores.

## Before you submit to the stores

The policy describes what the app does **today**. If any of these change, the
policy is wrong and must be updated first:

- adding analytics or crash reporting that transmits user data
- collecting location, contacts, or anything not in the table
- sharing data with any party other than Cloudflare and Resend
- adding advertising of any kind

Apple's App Privacy questionnaire has to match this page. A mismatch is a
rejection, and a rejection costs a review cycle.

`privacy@longhorndevelopers.org` needs to be a real mailbox someone reads
before you submit. Both stores will use it, and so will anyone exercising a
data request.
