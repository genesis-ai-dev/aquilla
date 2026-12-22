# Desktop shell releases

How a change to the desktop shell (`src-tauri/`) reaches an installed Aquilla
app, what stops a bad build on the way, and which parts are still a person's
job. The hot-bundle channel, which delivers the web app to the shell every
hour, is a different line: `docs/superpowers/specs/2026-11-05-desktop-hot-bundle.md`.

**A fix in Rust reaches nobody until a new shell is released.** Hot bundles
carry the web app only. The Paratext 10 registration lookup merged on
2026-11-13 and no user had it until v0.2.4, four days later, because cutting a
release was something a person had to remember. This line exists so that it is
not.

## The line

```text
shell change merges to dev
        │  nightly, or "Run workflow"
        ▼
desktop-release-cut.yml ── opens the version bump PR, merges it when green
        │  tags v<version> on dev
        ▼
tauri-release.yml
   build ×4   signing gate, then build, sign, notarize; uploads to a DRAFT release
   stage      copies the draft's files into a run artifact
   verify ×3  macOS, Windows, Linux: desktop-release-verify.yml
   promote    publishes the draft as the latest release
   report     one line in #aquilla-alerts, either way
        ▼
installed apps see it at their next check (on start, then every 6 hours)
```

| Step | Where the rule lives |
| --- | --- |
| Should a release be cut, and which version | `scripts/lib/desktop-release.ts::planCut` |
| Which versions a bump may not take | `scripts/lib/desktop-release.ts::nextFreeVersion` |
| Nothing is tagged over, checked at the tag | `scripts/lib/desktop-release.ts::tagProblems` |
| The four version copies move together | `scripts/lib/desktop-release.ts::bumpVersionFile`, `scripts/app-version.test.ts` |
| A release is complete | `scripts/lib/desktop-release.ts::manifestProblems` |
| An update file is one the app will accept | `scripts/lib/desktop-release.ts::verifyUpdaterSignature` |
| The checks themselves | `scripts/desktop-release-verify.ts` |

### Cutting

`desktop-release-cut.yml` runs nightly, on a push to `dev` that changes
`src-tauri/tauri.conf.json`, and on "Run workflow". It asks
`scripts/desktop-release-cut.ts plan` and does one of three things:

- **tag** — `dev` carries a version with no `v*` tag. It tags `dev`'s head.
  This is also what releases a bump someone merged by hand.
- **bump** — a file under `src-tauri/` changed since the last tag and no bump
  is open. It opens a pull request that moves the version in the four files,
  waits for that pull request's checks, merges it, and tags.
- **none** — no shell change, or a bump is already open.

Nightly, so a day's shell merges are one release. A web-only change never cuts
a release.

**A version that is taken is skipped, and nothing is ever tagged twice.** A
version is taken by a `v*` tag, by a draft release an earlier run left behind,
or by the `desktop-release/v*` branch of a bump in flight
(`scripts/desktop-release-reserved.sh` collects the last two). The bump moves to
the next free patch, not the next patch: a backport leaves a higher version
tagged on a history that is not `dev`'s, and after the 0.2.5 backport the plain
next patch for a `dev` still at 0.2.4 was 0.2.5 — a version users already had.
The run after that bump merged then asked for another bump instead of tagging,
because `dev`'s version had a tag on the backport's history (AQU-2975).

Choosing a free version is not enough, because a bump's checks take most of an
hour and another run, a backport or a person can take that version while they
run. So `tag-guard` re-reads the tags and the reservations in the seconds
before the tag is pushed, and refuses — naming what to do instead — if the
version has been taken or if the four version copies at that commit disagree.
A refused cut leaves `dev` carrying an untagged version, which the next run
tags; it never overwrites a tag.

The scheduled and push runs do nothing until the repository variable
`DESKTOP_AUTO_RELEASE` is `true`. "Run workflow" always works, and has a
plan-only box.

The bump pull request is the one pull request Actions merges by itself.
AGENTS.md says Actions does not click merge because auto-merge cannot read
`on hold` or a stacked parent; neither can apply to a pull request the
workflow opened a minute earlier, and the workflow refuses to merge unless the
diff is the four version files and nothing else, and unless the pull request's
head is still the one commit the workflow pushed. The second rule matters
because those four files also hold the scripts, the Rust dependencies and the
updater's endpoint and key: a commit someone else adds to the bump branch while
its checks run would pass the first rule. If that happens the run fails and
says so; look at the branch before merging or deleting it.

**The version is also the hot bundle's `minShellVersion`.** From the moment
the bump merges, new web bundles are not offered to older shells. That window
closes when users install the new shell, so the tag follows the merge in the
same run.

### Building

`tauri-release.yml` is unchanged up to the upload: the
`desktop-release-signing` Environment, typecheck and unit tests, the Rust
tests, the native smoke suite, then `tauri-action` signs and notarizes.

Two things changed:

- **The release is a draft.** The first build to finish used to publish it,
  and the update feed (`latest.json`) then carried only the platforms that had
  finished. v0.2.4 offered Windows and Linux an update for hours while macOS
  had none, and would have left Intel Macs without one for good had nobody
  re-run the failed job.
- **The upload is tried twice, ten minutes apart.** Apple's notary service
  fails healthy uploads with an HTTP 500 for stretches at a time: it failed
  the Intel build of v0.2.4 twice, an hour apart, then accepted it. The second
  attempt runs only if the first failed; if both fail the release stays a
  draft and the failed job is re-run by hand.

### What verification proves

`scripts/desktop-release-verify.ts <tag> --launch`, on macOS, Windows and
Linux runners. It fails the release, naming each problem, when:

| Check | The failure it stops |
| --- | --- |
| `latest.json` is at the tag's version and has `darwin-aarch64`, `darwin-x86_64`, `windows-x86_64` and `linux-x86_64` | a platform that is never offered the release, silently |
| every update file's signature verifies against `plugins.updater.pubkey` | an update every app downloads and then refuses |
| macOS: `codesign --verify --deep --strict` on both architectures | a bundle damaged after signing |
| macOS: Gatekeeper assesses both as "Notarized Developer ID" | an app macOS refuses to open |
| the build for this OS is installed (Windows) or unpacked (macOS, Linux), started, and still running after 30 seconds | a shell that crashes on start; such a shell cannot update itself out of the problem |

Staged candidates must pass Authenticode checks on the installer and the
installed executable. Set the release secrets `WINDOWS_CERTIFICATE` (base64
PFX) and `WINDOWS_CERTIFICATE_PASSWORD` and pin the expected SHA-1 certificate
thumbprint in `WINDOWS_SIGNING_THUMBPRINT`. The build uses SHA-256 signatures
and requires a timestamp. Use this path only with a signing identity approved
for an ephemeral Windows runner. Only the historical v0.2.0 through v0.2.5 Windows installers can pass
baseline verification without Authenticode. PR builds sign disposable copies
with an untrusted temporary identity. That check cannot qualify the release
publisher or timestamp.

The staged check starts the previous published build and then the candidate
on the same disposable runner, including separate Intel and Apple Silicon
Macs. Keep promotion blocked until the in-app updater has also been exercised
with a signed candidate on each supported platform.

Run it yourself against any published release:

```bash
pnpm desktop:release:verify v0.2.4 --launch
```

It starts the app with a temporary `HOME`, so it does not touch your installed
Aquilla's data folder.

A pull request that changes the verifier starts v0.2.4 and v0.2.5 in order
on each disposable runner, followed by the latest release if it differs.
Windows installs over the previous version and checks the installed product
version. Linux and macOS unpack each build separately and reuse the profile.

### Promoting

`promote` publishes the draft and marks it latest. That, not the build, is
what installed apps can see. If any build, or any verify job, fails, the
release stays a draft, nothing changes for any user, and `report` posts the run
link to #aquilla-alerts.

To finish a release whose build failed for an outside reason (Apple, a
runner): re-run the failed jobs of the `tauri-release` run. The later jobs
then run by themselves.

## What verification does not prove

- **That the previous version can update itself to this one.** The update
  files are proven to be the ones the app would accept, and the new shell is
  proven to start. Nothing yet drives an installed older app through its own
  updater. That needs the app to read a candidate feed, which is a shell
  change (see the spec).
- **That local data survives the upgrade.**
- **That any feature works.** The native smoke suite runs before the build, on
  a debug binary, not on the signed one.
- **That a change which works is a change you wanted.** That is review.

## The signing gate

`tauri-release.yml`'s build job enters the `desktop-release-signing`
Environment, which today requires @ryderwishart to approve each run. That
approval answers two different questions, and only one of them is about
quality.

1. **Is this build good?** Verification now answers that, after the build and
   before any user sees it.
2. **May this commit be signed as Aquilla?** Nothing in this pull request
   answers that. Any pushed `v*` tag, on any commit, reaches the Apple and
   updater signing keys once the gate lets it through.

So the approval can be removed, and releases become hands-free, **once
question 2 has another answer**. Three repository settings give it one. They
are settings, not files, and changing them is the owner's call:

| Setting | Why |
| --- | --- |
| A tag ruleset on `v*`: only the release bot may create, update or delete | Otherwise anyone with write access pushes a tag and gets a signed build of any commit. The existing "release tags" ruleset covers `20*` only. |
| The Environment's deployment rule: tags matching `v*` only | So no branch run can enter it. |
| Code-owner review required on `dev` for `src-tauri/` (and already for `.github/workflows/`) | `dev` requires no approving review today, and agents merge their own pull requests. Without this, removing the gate means an agent's merge to `src-tauri/` is signed and shipped with no person having read it. |

Until those are in place, keep the reviewer. The line is still automatic up to
that one click, and the run waits for it instead of being forgotten.

## Turning it on

1. Merge this. Nothing runs by itself yet.
2. "Run workflow" on `desktop-release-cut` with plan-only ticked. Read the plan
   in the run summary.
3. Set the repository variable `DESKTOP_AUTO_RELEASE` to `true`.
4. Optional, later: the three settings above, then remove the required
   reviewer from `desktop-release-signing`.

`RELEASE_BOT_TOKEN` must be able to push tags and branches and to open and
merge pull requests. The cut fails with a clear error when it is missing; it
cannot fall back to `GITHUB_TOKEN`, because GitHub starts no workflow for a
tag that token pushes.

## Machines at home

This repository is public. A self-hosted runner attached to a public
repository runs whatever a pull request's workflow tells it to, including a
pull request from a fork that edits the workflow. Do not register a home
machine as a runner here.

A home Mac or Windows machine can still check every release, by pulling
instead of being pushed to: a scheduled task that runs
`pnpm desktop:release:verify <tag> --launch` against the newest release and
posts the result. Those machines add what cloud runners lack, real Paratext 9,
10 and Lite installs. That task is not built yet (see the spec).

## Identifying the running application

For the same web build, the browser and desktop footer show the version and
commit of the document actually loaded. Copy the footer for the branch, commit
time when available, and backend environment. Desktop diagnostics also name
the installed shell, the active downloaded bundle when distinct, and a waiting
web release when known. Use About to check the native version independently.

A check for a newer release must never relabel an open document. During
release verification compare the footer and copied details before download,
while a release waits and after a verified boot. Cover both an embedded build
and a downloaded build. A native patch can advance independently.

## Desktop storage qualification

The read-only CI workflow runs `pnpm exec tsx scripts/rehearse-desktop-storage.mjs`
against ephemeral local R2 buckets. It checks competing writes, publication,
idempotent retry and retention. The same workflow exercises historical queues,
SQLite data and audio in Chromium and WebKit before a tagged native build.

1. Use an isolated empty R2 bucket whose name ends in `-test`. Configure
   `CLOUDFLARE_ACCOUNT_ID`, `DESKTOP_R2_TEST_BUCKET`,
   `DESKTOP_R2_TEST_ACCESS_KEY_ID` and `DESKTOP_R2_TEST_SECRET_ACCESS_KEY`
   with credentials restricted to that bucket. Run
   `pnpm exec tsx scripts/desktop-storage-probe.ts`. Require a successful
   create, rejection of duplicate creation and stale replacement, one winner
   between competing publishers, exact read
   back and removal of the unique probe. Keep the production feed held if
   verification fails. A mock result cannot qualify live storage.
2. Leave `DESKTOP_RETENTION_MODE` unset until the production workflow is the
   sole writer. Run it in `report` mode first. Review the candidate paths and
   byte total before approving `apply`. The daily .01 release runs maintenance
   under the publisher's concurrency group using AWS CLI v2 for paginated
   listing. Any independent publisher or manual bucket edit invalidates that
   protection. Disable maintenance before such work.
3. Apply starts a 30-day grace period on observing supersession. It retains
   the three newest complete releases, original reservation records,
   retirement markers, legacy archives and objects referenced by retained
   signed inventories. The job checks the listing and feed again before
   writing, marks up to 100 retirements and removes up to 1,000 files per pass.
   A superseded reservation with a missing incremental inventory starts
   its grace period but suspends deletions while references are uncertain.
   Once it ages out behind three complete releases, cleanup can resume.
   Missing current files or invalid retained signatures stop cleanup.
   Investigate any warning before resuming. Never apply a bucket-wide age rule.
4. Test a long-absent installation using its full archive or compatible native
   update first. Confirm that the installed client can then reuse matching
   assets, sync pending edits and reopen offline. The 24-hour browser asset
   window runs from supersession and is independent of desktop cleanup.
   A forgotten tab can still need a fresh page after a lazy import fails.
   Test once with a draft open and once after sync. Preserve unresolved local
   journals and contact support if retries fail. Never clear application data
   or downgrade the database to unblock an update.

## Desktop update switches

The tagged build reads six GitHub Actions variables. Each defaults to `0`.
Set a variable to `1` only for a qualified signing run. All four platforms
must use the same settings. Changing a variable later requires another shell
build. Keep the previous compatible full archive available.

| Variable | Qualification |
| --- | --- |
| `AQUILLA_ENABLE_INCREMENTAL` | Verify live storage and signed object publication before enabling downloads. |
| `AQUILLA_ENABLE_INSTALLER_REUSE` | Requires incremental downloads and a verified installer inventory for each platform. |
| `AQUILLA_ENABLE_METERED_DOWNLOAD` | Confirm metered pause and explicit approval on each supported OS. |
| `AQUILLA_ENABLE_WEB_REFRESH` | Verify manual refresh, including interrupted startup, pending writes and offline reopen. |
| `AQUILLA_ENABLE_NAVIGATION_REFRESH` | Requires web refresh. Check that editing, dialogs and queued work prevent activation. |
| `AQUILLA_ENABLE_BACKGROUND_REFRESH` | Requires web refresh. Check focus restoration, multiple windows and pending work. |

The project heartbeat carries a short worker deployment identifier. The
worker can change before the website or desktop release is ready. Visible browser tabs
check every minute. Active desktop apps check for web bundles every five
minutes and native installers every six hours. Hints can bring forward a
browser or supported desktop bundle check. The next regular poll covers
late publication. Older shells use the timed checks alone. A hint cannot
authorize a download or activation.
