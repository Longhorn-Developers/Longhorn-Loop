# site/

The public pages for `loop.longhorndevelopers.org`. Two files, no build step, no
dependencies — deliberately. This exists to satisfy two hard requirements and
one soft one, and adding a framework would make it worse at all three.

## Why this exists

**The App Store and Play Store both require a public privacy policy URL.** Not
having one blocks submission entirely. `privacy.html` is that URL.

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
and ask) and publishes to `longhorn-loop-site.<subdomain>.workers.dev`. To serve
it on `loop.longhorndevelopers.org`: in the Cloudflare dashboard, remove that
custom domain from the old `longhorn-loop-site` **Pages** project, then Workers &
Pages → the `longhorn-loop-site` **Worker** → Settings → Domains & Routes → add
`loop.longhorndevelopers.org` as a custom domain. Once the domain answers from the
Worker, the Pages project can be deleted — its `pages.dev` URL goes with it, so
check nothing submitted to the stores points there first.

`/privacy.html` is served at both `/privacy.html` and `/privacy`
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
