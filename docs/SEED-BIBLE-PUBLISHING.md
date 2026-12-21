# Seed Bible publishing

Apply migration `0234_published_bible_review.sql` before deploying the sync
worker. Deploy the worker before the web client. Existing links keep their
original file until a publisher confirms the upgrade. Keep
`PUBLISHED_BIBLES_ENABLED` and the project switch on for public access.

## What the counters measure

A successful chapter request increments one counter for the exact set of
verse numbers in that response. The settings panel sums these counters by
verse. A new translation starts counting on its first delivery. Catalogs,
book lists, note imports and failed requests do not count.

Counts include automated requests, prefetches and retries. Cached readings
can produce no request. The counters retain no reader identity, request
headers, IP addresses or timestamps. They measure lifetime deliveries across
all clients using the link. Infrastructure access logs are separate.

## Shared reviews

Configure the sync worker secret `SEED_BIBLE_SESSION_KEY` with a valid
CasualOS session for a dedicated account on `api.ao.bot`. Rotate it when
the session expires. Without it, Aquilla hides the review controls.
Never put this credential in a public URL or a client build.

The publisher creates a review link under **Public Bible links**. This creates
a separate shared record for that publication. Only give the review URL to
trusted reviewers. Anyone with its record key can access shared annotations.
Seed Bible uses the shared record for the session. Opening the ordinary
reading link omits the key. Revoking a publication stops Aquilla access
but does not revoke the external record key.

The publisher can opt into polling while the panel stays open. Aquilla
checks immediately and then every 30 seconds after each completed check.
It imports verse notes for this translation and same-cell replies as plain
text under the importing account. A range attaches to its first verse.
Chapter-only notes, notes without a matching translation ID and notes
without a visible translated cell are skipped. Edits and deletions do not
change previously imported comments.

Before enabling reviews for a team, check a disposable publication with a
live account. Confirm the reader shows the shared storage notice, add a
verse note, verify one matching comment after two polls, and test access
after revocation. The integration tests simulate the external service.
