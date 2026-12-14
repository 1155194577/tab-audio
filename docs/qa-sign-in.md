# Production QA sign-in

Use only synthetic QA data. All testers share the fixed Free-plan `qa:devin` account,
including its normal allowance, storage, and history. Billing is disabled for QA.
This is an alternative authenticated QA flow; it does not test Google or Authgear login.

After migrations `0007_qa_sign_in.sql` and `0008_qa_mcp_session.sql` have been applied to the target D1 database and
the Worker is deployed, run from the repo with Node and an authorized
`CLOUDFLARE_API_TOKEN` in the environment:

```sh
node scripts/qa-grant.mjs issue
```

Standard output contains the one-time grant. Handle it as a password: do not
capture it in shared logs, screenshots, recordings, or shell history. It expires
after 10 minutes and is consumed on redemption. The script targets production;
for previews, provision a grant in the preview database instead.

- **Chrome:** In a fresh profile, open
  [the QA sign-in page](https://tab-audio.1155194577.workers.dev/qa-login),
  paste the grant, and sign in. It opens the video editor. To test `/app`, navigate
  there **in the same tab**. Use the account menu to sign out and revoke the session.
- **API:** POST JSON `{"grant":"<one-time grant>"}` to `/api/qa/redeem` with
  `Content-Type: application/json` and `Origin: https://tab-audio.1155194577.workers.dev`.
  Use the returned `token` as `Authorization: Bearer <token>` for account APIs.
  POST to `/api/qa/logout` with that bearer and the same Origin to revoke it.

Sessions last two hours and cannot be refreshed. D1 stores SHA-256 digests, not
tokens; `qa_audit` records issuance and revocation without credentials. The CLI
can revoke every outstanding grant and QA session and remove the QA MCP key:

```sh
node scripts/qa-grant.mjs revoke
```

Delete synthetic projects and close QA rooms after testing. A QA MCP key stops
working when the session that issued it expires or is revoked. QA logout does
not revoke collaboration credentials.
