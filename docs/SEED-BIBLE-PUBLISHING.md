# Seed Bible publishing

Apply migrations `0234_published_bible_review.sql` and
`0242_published_approved_licence.sql` before deploying the sync worker. Deploy the worker before the web client. Existing links keep their
original file until a publisher confirms the upgrade. Keep
`PUBLISHED_BIBLES_ENABLED` and the project switch on for public access.

## Approved verses, AI text and licenses

The create form limits a new link to approved verses unless the publisher
unticks it. API callers that omit `approvedOnly` get every verse, as before,
and links made before migration 0242 are unchanged. A verse counts as approved
when it has the number of approvals the project asks for. An edit takes the
verse out of the link until it is approved again. If one line of a verse is
not approved or not translated yet, the whole verse is left out. Headings,
notes and blank source lines do not hold a verse back.

`licenseNotice` says "Includes AI text that no person has reviewed." on any
link, old or new, whose files hold such text. Text saved through the Agent API
counts as AI text unless it is marked as an imported translation, and an approval cast through the Agent API does not count
as a person's review. The notice covers the whole link, so it can also come
from an AI heading or introduction in one of its files.

The notice needs a scan of the whole link. Each worker isolate keeps the
answer for a link for at most 60 seconds from the start of the scan, and
chapter requests reuse it. A new edit or approval in a served file changes the
file's revision, so the next chapter request scans again at once. Only a
change that moves no revision can be missed for those 60 seconds. In
practice this is the Agent API mark, which is added just after the text or
approval lands: a chapter read in that gap can omit the notice for up to 60
seconds. The catalog and book list always scan, and refresh the kept answer in
their isolate. A failed scan is not kept, and the request fails rather than
leaving the notice out.

The license is one of the choices in `src/lib/published/licences.ts`, or not
stated. A link with none stated leaves `licenseUrl` blank.

Do not roll the sync worker back past this version while approved-only links
exist. The older worker ignores the setting and serves unapproved verses.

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

The publisher signs into CasualOS through its hosted authentication
frame. A new account needs an email code and acceptance of its terms.
Aquilla saves only the subjectless record key for that publication.
No operator session secret is required.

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
