import { defineNamespace, plural } from "./types"

/**
 * `org` namespace — registered up front by the swarm orchestrator so parallel
 * agents fill only this file and never contend on the `messages/en.ts` barrel.
 *
 * Every key here MUST be prefixed `org.` — the namespace's name is derived
 * from its first key, not from the filename.
 */
export const org = defineNamespace({
  keys: {
    // -- OrgBreadcrumb: org-switcher trail above every org/project route --
    "org.breadcrumb.allOrganizations": "All organizations",
    "org.breadcrumb.organizationFallback": "Organization",

    // -- AQU-1352 access primitives: grant-origin badges, inspector, inherited controls --
    // "Direct"/"Creator" origin badges → org.accessModelLegend.{direct,creator}.label (same grant-path names)
    "org.access.addPeopleTo": "Add people to {path}",
    "org.access.origin.inherited": "Inherited",
    "org.access.origin.inheritedFrom": "Inherited · {path}",
    "org.access.origin.platform": "Platform admin",
    "org.access.roleBadge.via": "{role} · via {path}",
    "org.access.roleBadge.lanes": "{role} · {lanes}",
    "org.access.roleBadge.origin": "{role} · {origin}",
    "org.access.effective.direct": "{role} (direct)",
    "org.access.effective.via": "{role} (via {path})",
    "org.access.effective.creator": "{role} (creator)",
    "org.access.effective.platform": "{role} (platform admin)",
    "org.access.inherited.tooltip": "Set at {path} — change it there",
    "org.access.inherited.link": "Change at {path}",
    "org.access.noAccess": "No access",
    "org.access.unknownRole": "Unknown role",
    "org.access.inspector.yourAccess": "Your access",
    "org.access.inspector.guest": "Guest",
    "org.access.inspector.guestOf": "Guest of {org}",
    "org.access.inspector.effectiveHere": "Effective here ({path})",
    "org.access.inspector.everythingElse": "Everything else",
    "org.access.inspector.nothingElse": "No other access you can see",
    "org.access.inspector.grantedBy": "by {name}",
    "org.access.inspector.manageAccess": "Manage access",
    "org.access.inspector.open": "Show access for {name}",
    "org.access.inspector.loading": "Loading access…",
    "org.access.inspector.loadError": "Couldn't load this person's access.",
    "org.access.inspector.forbidden": "You can't see this person's access.",
    "org.access.scope.org": "org",
    "org.access.scope.team": "team",
    "org.access.scope.project": "project",
    "org.access.scope.lane": "language lane",

    // -- AQU-2289 RoleDialog: the one dialog behind every Change role and Add member --
    "org.roleDialog.addPersonTitle": "Add {name} to {where}",
    "org.roleDialog.moreAboutRolesAriaLabel": "More about these roles",
    "org.roleDialog.orgChangeSummary": "Sets their role in the organization.",
    "org.roleDialog.orgRoleDetails":
      "Maintainers and Owners see every project in the organization. Everyone else sees a project only once they're added to it, or to a team that has it.",
    "org.roleDialog.orgAddSummary": "Add people to this organization, or invite them by email.",
    "org.roleDialog.projectChangeSummary": "Sets their role on this project.",
    "org.roleDialog.projectExceptionSummary":
      "Sets a role for this project only. Their organization role still applies everywhere else.",
    "org.roleDialog.teamAddSummary": "Add people from the organization, or invite someone from outside it.",
    "org.roleDialog.ownerWarning": "Owners get full control of this organization, and this can't be undone here.",
    "org.roleDialog.ownerWarningMoreAriaLabel": "More about making someone an Owner",
    "org.roleDialog.ownerWarningDetails":
      "That includes billing, members and deleting the organization. You keep your own ownership, so the organization is never left without an owner. Once someone is an Owner, their role is locked in the member list.",
    "org.roleDialog.orgChangeForbidden": "Only organization owners can change member roles.",
    "org.roleDialog.orgAddForbidden": "Only organization owners can add members.",
    "org.roleDialog.setProjectRole": "Set a role for this project…",
    "org.roleDialog.searchMembersLabel": "Search members",
    // -- AQU-1352 §3.7 roster wiring (ProjectMembersPage) --
    // -- AQU-1352 §3.6 People & access page (AQU-1072) --
    "org.access.page.title": "People & access",
    // -- Accounts the organization creates for its people, and their rescue --
    "org.accounts.create.open": "Create account",
    "org.accounts.create.title": "Create an account for a team member",
    "org.accounts.create.description":
      "They join {org} right away and get an email with a link to choose their own password. You never see or set a password.",
    "org.accounts.create.usernameHint": "They sign in with this. It can't be changed later.",
    "org.accounts.create.emailHint": "The link to choose a password goes here.",
    "org.accounts.create.submit": "Create account",
    "org.accounts.create.submitting": "Creating…",
    "org.accounts.create.errorUsername": "Usernames are 3 to 50 characters.",
    "org.accounts.create.errorExists":
      "That username or email already has an account. If it's theirs, invite them by email instead.",
    "org.accounts.create.errorDevAccess": "That email isn't on the access list for this environment.",
    "org.accounts.create.errorGeneric": "Couldn't create the account. Nothing was created; try again.",
    "org.accounts.create.doneTitle": "Account {username} created",
    "org.accounts.create.doneSent":
      "They're a member of {org} now. We emailed {email} a link to choose a password. It works once and expires in 7 days.",
    "org.accounts.create.doneNotSent":
      "The account exists, but the email to {email} could not be sent. Get a link to give them yourself.",
    "org.accounts.create.getLink": "Get a link",
    "org.accounts.errorRateLimited": "Too many requests. Try again in an hour.",
    "org.accounts.rescue.open": "Reset password",
    "org.accounts.rescue.openAriaLabel": "Reset password for {name}",
    "org.accounts.rescue.title": "Reset the password for {username}?",
    "org.accounts.rescue.description":
      "This creates a link to choose a new password. We email it to them, and you can copy it to give them yourself. Their current password keeps working until the link is used. They'll see in their activity log that you did this.",
    "org.accounts.rescue.submit": "Create link",
    "org.accounts.rescue.submitting": "Creating…",
    "org.accounts.rescue.errorGeneric": "Couldn't create a link for this account.",
    "org.accounts.rescue.doneTitle": "Link created",
    "org.accounts.rescue.doneSent": "We emailed the link to {email}. It works once and expires in 24 hours.",
    "org.accounts.rescue.doneNotSent": "The email to {email} could not be sent. The link works once and expires in 24 hours.",
    "org.accounts.rescue.theirAddress": "their address",
    "org.accounts.rescue.linkHint": "If {username} can't get to that mailbox, give them this link yourself. Anyone who has it can set the password.",
    "org.accounts.rescue.linkWithheld":
      "This account now also has access outside this organization, so the link is only sent by email and can't be copied here.",
    "org.accounts.passwordNotSet": "Password not set",
    "org.access.manage": "Manage access",
    "org.access.page.treeView": "By scope",
    "org.access.page.noDirect": "No direct grants",
    "org.access.page.chip": "{role} @ {path}",
    "org.access.page.loadError": "Couldn't load people and access for this organization.",
    "org.access.page.csvPerson": "Person",
    "org.access.page.csvOrigin": "Origin",
    "org.access.page.csvGrantedBy": "Granted by",
    "org.access.page.csvGrantedAt": "Granted at",

    // -- AQU-2318 Places lens: one selected place, direct grants and what reaches it --
    "org.access.places.tab": "Places",
    "org.access.places.search": "Search people or places",
    "org.access.places.giveAccess": "Give access",
    "org.access.places.grantedHere": "Granted here",
    "org.access.places.reachesHere": "Reaches here from above",
    "org.access.places.noReaches": "No one reaches this place from above",
    "org.access.places.noMatches": "No people or places match",
    "org.access.places.invitePending": "Invite pending",
    // Organization kind in the place summary → onboarding.apiTokens.orgLabel
    // (identical text). org.breadcrumb.organizationFallback already holds the
    // exception against that key, so a third key for the same word reopens it.
    "org.access.places.viaProject": "Via project {name}",
    "org.access.places.fromOrg": "From {name}",
    "org.access.places.fromTeam": "From the {name} team",
    "org.access.places.fromPlace": "From {name}",
    "org.access.places.reachesFrom": "{name} or a team",
    "org.access.places.reachesFromAbove": "above",
    "org.access.places.openPlaceAriaLabel": "Show the grant at {name}",
    "org.access.places.openPeople": plural({
      one: "{count} person can open this {place}.",
      other: "{count} people can open this {place}.",
    }),
    "org.access.places.grantedCount": plural({
      one: "{count} is granted here",
      other: "{count} are granted here",
    }),
    "org.access.places.reachesCount": plural({
      one: "{count} reaches it from {from}",
      other: "{count} reach it from {from}",
    }),

    // -- People & access folder tree: organization → projects → languages --
    "org.access.tree.kindFolder": "folder",
    "org.access.tree.newFolder": "New folder",
    "org.access.tree.fromFolder": "From the {name} folder",
    "org.access.tree.moveTo": "Move {name} to another folder",
    "org.access.tree.noFolder": "{name}, not in a folder",
    "org.access.tree.moved": "Moved {project} to {place}",
    "org.access.tree.moveFailed": "Couldn't finish moving {project}. The tree shows where it is now.",
    "org.access.tree.newIn": "Add something to {name}",
    "org.access.tree.folderName": "Folder name",
    "org.access.tree.createFolder": "Create folder",
    "org.access.tree.folderFailed": "Couldn't create the folder. Nothing was changed.",
    "org.access.tree.peopleAt": plural({
      one: "{count} person added to {place}. Show who has access",
      other: "{count} people added to {place}. Show who has access",
    }),
    "org.access.tree.nobodyHere": "No one added",
    "org.access.tree.onlyAbove": plural({
      one: "{count} from above",
      other: "{count} from above",
    }),
    "org.access.tree.addedHere": plural({
      one: "{count} person added here",
      other: "{count} people added here",
    }),
    "org.access.tree.fromAbove": plural({
      one: "{count} with access from folders above",
      other: "{count} with access from folders above",
    }),
    "org.access.tree.from": "from {name}",
    "org.access.tree.you": "You",
    "org.access.tree.addHint.org": "They get this role in every project and language in the organization.",
    "org.access.tree.addHint.team": "They get this role in every project in this team.",
    "org.access.tree.addHint.project": "They get this role in this project and every language in it.",
    "org.access.tree.addHint.lane": "They get this role in this language only.",
    "org.access.tree.changePerson": "Change",
    "org.access.tree.roleBlurb.700": "Everything, including billing",
    "org.access.tree.roleBlurb.600": "Administer everything inside",
    "org.access.tree.roleBlurb.500": "Run projects: settings, people, languages",
    "org.access.tree.roleBlurb.400": "Translate and edit",
    "org.access.tree.roleBlurb.300": "Review and validate",
    "org.access.tree.roleBlurb.200": "Read and comment",
    "org.access.tree.roleBlurb.100": "Read only",
    "org.access.tree.addAs": "Add as {role}",
    // AQU-2880: the confirm button with no role chosen — reachable whenever an invite clears the picked one.
    "org.access.tree.addPickRole": "Pick a role",
    "org.access.tree.addFailed": "Couldn't add them. Nothing was changed.",
    "org.access.tree.newProject": "New project",
    "org.access.tree.newLanguage": "Add a language to {name}",
    "org.access.tree.expand": "Expand {name}",
    "org.access.tree.collapse": "Collapse {name}",

    // -- AQU-2320 Give access: "Give [person] the role [role] at [place]" + What changes --
    "org.access.give.title": "Give access",
    "org.access.give.description": "Fill in the sentence. Nothing is saved until you confirm.",
    "org.access.give.wordGive": "Give",
    "org.access.give.wordRole": "the role",
    "org.access.give.wordAt": "at",
    "org.access.give.personBlank": "person",
    "org.access.give.roleBlank": "role",
    "org.access.give.placeBlank": "place",
    "org.access.give.personLabel": "Person",
    "org.access.give.roleLabel": "Role",
    "org.access.give.placeLabel": "Place",
    "org.access.give.personSearch": "Type a name, username or email",
    "org.access.give.placeSearch": "Search places",
    "org.access.give.noPeople": "No one matches. Type their exact username, or an email address to invite them.",
    "org.access.give.outsidePeople": "Other people on Aquilla",
    "org.access.give.outsideError": "Couldn't look up that username. Try again in a moment.",
    "org.access.give.noPlaces": "No places match",
    "org.access.give.noRoles": "No role you can give fits this place",
    "org.access.give.inviteEmail": "Invite {email}",
    "org.access.give.theirPlaces": "Where {name} has access",
    "org.access.give.allPlaces": "All places",
    "org.access.give.denied.owner_only": "Only an Owner can grant here",
    "org.access.give.denied.maintainer_only": "Only a Maintainer can grant on a team",
    "org.access.give.denied.lead_only": "Only a Project lead can grant here",
    "org.access.give.denied.team_above_you": "This team holds a role above yours",
    "org.access.give.denied.no_team_invite": "Invitations go to an organization, project or language, not a team",
    "org.access.give.reset.not_offered": "{role} isn't a role on a {place}, so the role was cleared.",
    "org.access.give.reset.above_cap": "{role} is above your own role there ({cap}), so the role was cleared.",
    "org.access.give.reset.above_invite_cap": "An invitation carries at most {cap}, so the role was cleared.",
    // -- AQU-2880: the invitation cap, said out loud instead of silently lowering the picked role --
    "org.access.give.inviteCap": "An invitation carries at most {cap}.",
    "org.access.give.inviteCapAfterAccept": "To give {role}, change their role once they've accepted.",
    "org.access.give.roleNeedsAccount": "An invitation can't carry this role",
    "org.access.give.maintainerElsewhere": "Maintainer is given on the organization or a team, not here.",
    "org.access.give.whatChanges": "What changes",
    "org.access.give.previewIdle": "Choose a person, a role and a place to see what changes.",
    "org.access.give.previewLoading": "Checking what changes…",
    "org.access.give.previewError": "Couldn't check this grant. Close the dialog and try again.",
    "org.access.give.redundant": "Already {role} here via {via}; this adds nothing.",
    "org.access.give.gainsHere": "Gets {role} at {path}",
    "org.access.give.replaces": "Replaces their {role} grant here",
    "org.access.give.raises": plural({
      one: "Raises {from} to {to} on {count} project",
      other: "Raises {from} to {to} on {count} projects",
    }),
    "org.access.give.lowers": plural({
      one: "Lowers {from} to {to} on {count} project",
      other: "Lowers {from} to {to} on {count} projects",
    }),
    "org.access.give.opens": plural({
      one: "Opens {count} project as {role}",
      other: "Opens {count} projects as {role}",
    }),
    "org.access.give.staysGuest": "Stays a Guest: no organization membership",
    "org.access.give.becomesMember": "Becomes a member of the organization",
    "org.access.give.futureProjects": "Projects attached to {team} later are included",
    "org.access.give.inviteNote": "Sends an invitation to {email}. It expires in 30 days.",
    "org.access.give.narrowToLane": "Narrow to one Language lane below",
    "org.access.give.laneOnly": "Opens {lane} only. The project's other languages stay closed to them.",
    "org.access.give.laneNotRestricted": "Narrowed to {lane}, but access to the project's other languages is not restricted yet.",
    "org.access.give.submit": "Give access",
    "org.access.give.submitInvite": "Send invite",
    "org.access.give.done": "{name} is now {role} at {path}",
    "org.access.give.invited": "Invited {email} as {role} at {path}",
    "org.access.give.submitError": "Couldn't give access. Nothing was changed.",
    "org.access.give.loadError": "Couldn't open Give access. You may not be able to see this organization's people.",

    // -- AQU-2321 Places lens editing: change a direct row's role, remove a grant (keeps / loses) --
    "org.access.edit.changeRole": "Change {name}'s role",
    "org.access.edit.remove": "Remove {name}'s access here",
    "org.access.edit.cancelInvite": "Cancel the invitation to {email}",
    "org.access.edit.roleChanged": "{name} is now {role} at {path}",
    "org.access.edit.roleError": "Couldn't change the role. Nothing was changed.",
    "org.access.edit.denied.owner_only": "Only an Owner can change organization roles",
    "org.access.edit.denied.maintainer_only": "Only an org Maintainer can change team members",
    "org.access.edit.denied.lead_only": "Only a Project lead or above here can change this",
    "org.access.edit.denied.team_above_you": "This team holds a role above yours",
    "org.access.edit.denied.maintainer_on_project": "Only a Maintainer or above on this project can remove its members",
    "org.access.edit.denied.target_outranks": "They hold a role at or above yours ({cap})",
    "org.access.edit.denied.self": "You can't change your own access here",
    "org.access.edit.denied.lanes": "This is their language access. Change it on each language below the project.",
    "org.access.edit.denied.creator": "Creator access comes with making the project and can't be changed",
    "org.access.edit.denied.invite": "An invitation's role is set when it's sent. Cancel it and send a new one.",
    "org.access.remove.title": "Remove {name}'s access",
    "org.access.remove.titleInvite": "Cancel the invitation to {email}",
    "org.access.remove.description": "Nothing changes until you confirm.",
    "org.access.remove.removes": "Removes {role} at {path}",
    "org.access.remove.removesTeam": "Removes them from the team {team}",
    "org.access.remove.removesWithLastLane": "Also ends their {role} membership of {path}: only their language grants opened it",
    "org.access.remove.laneLoses": "Can no longer open {lane}",
    "org.access.remove.laneOpenedNothing": "Their {lane} grant opened nothing on its own; removing it tidies the list",
    "org.access.remove.laneStillOpens": "Still opens {lane} as {role} through their project role",
    "org.access.remove.laneNotRestricted": "Still opens {lane}: access to a project's languages is not restricted yet",
    "org.access.remove.loading": "Checking what changes…",
    "org.access.remove.error": "Couldn't check this removal. Close the dialog and try again.",
    "org.access.remove.losesHeading": "Loses",
    "org.access.remove.loses": "Can no longer open {list}",
    "org.access.remove.losesNothing": "Every project they open now stays open.",
    "org.access.remove.inviteLoses": "The invitation to {list} stops working",
    "org.access.remove.andMore": plural({
      one: "{count} more",
      other: "{count} more",
    }),
    "org.access.remove.leavesTeams": "Also leaves {list}: removing someone from the organization takes them off its teams",
    "org.access.remove.becomesGuest": "Becomes a Guest: no organization membership",
    "org.access.remove.keepsHeading": "Keeps",
    "org.access.remove.keepsDirect": "{role} on {project} through their direct grant there, given {date}",
    "org.access.remove.keepsDirectUndated": "{role} on {project} through their direct grant there",
    "org.access.remove.keepsTeam": "{role} on {project} through the team {team}",
    "org.access.remove.keepsOrg": "{role} on {project} through their organization role",
    "org.access.remove.keepsCreator": "{role} on {project} as its creator",
    "org.access.remove.keepsHidden": "{role} on {project} through a grant you can't see",
    "org.access.remove.alsoRemove": "Also remove these. Other grants are left as they are.",
    "org.access.remove.alsoDirect": "Also remove their {role} grant on {project}",
    "org.access.remove.alsoTeam": "Also remove them from the team {team}",
    "org.access.remove.alsoOrg": "Also remove them from the organization",
    "org.access.remove.confirm": "Remove access",
    "org.access.remove.confirmInvite": "Cancel invitation",
    "org.access.remove.keepInvite": "Keep invitation",
    "org.access.remove.done": "{name} no longer has that access",
    "org.access.remove.doneInvite": "Invitation to {email} cancelled",
    "org.access.remove.failed": "Couldn't remove access. Nothing was changed.",
    "org.access.remove.partial": "Removed {done} of {total}, then a removal failed. The list shows what changed.",

    // -- AQU-2319 People lens: one roster, reach columns, CSV and print --
    "org.access.people.person": "Person",
    "org.access.people.highestRole": "Highest role",
    "org.access.people.grantedAt": "Granted at",
    "org.access.people.reaches": "Reaches",
    "org.access.people.lastActive": "Last active",
    "org.access.people.noAccessYet": "No access yet",
    "org.access.people.invited": "Invited",
    "org.access.people.noActivity": "No recent activity",
    "org.access.people.noMatches": "No one matches",
    "org.access.people.membershipOpensNothing": "Nothing. Org membership alone opens no project.",
    "org.access.people.everything": "Everything · {teams}, {projects}",
    "org.access.people.teamCount": plural({
      one: "{count} team",
      other: "{count} teams",
    }),
    "org.access.people.projectCount": plural({
      one: "{count} project",
      other: "{count} projects",
    }),
    "org.access.people.laneCount": plural({
      one: "{count} language lane",
      other: "{count} language lanes",
    }),
    "org.access.people.filterEveryone": "Everyone",
    "org.access.people.filterMembers": "Members",
    "org.access.people.filterGuests": "Guests",
    "org.access.people.filterInvites": "Pending invites",
    "org.access.people.filterGranters": "Can give access",
    "org.access.people.filterInactive": "Inactive 90 days",
    "org.access.people.extraGrants": "+{count}",
    "org.access.people.filtersAriaLabel": "Filter the people list",
    "org.access.people.openPersonAriaLabel": "Open {name}",

    // -- AQU-1072 access audit: owners and maintainers, one tree per person --
    "org.accessAudit.title": "Access audit",
    "org.accessAudit.description":
      "Each person's organization role, the teams they belong to, and the role they actually have on " +
      "each project — the same answer the access checks use — plus their language lane grants.",
    "org.accessAudit.print": "Print",
    "org.accessAudit.loadError": "Couldn't load the access audit for this organization.",
    "org.accessAudit.roleRequired":
      "The access audit is available to organization owners and maintainers.",
    "org.accessAudit.empty": "No people to list in this access audit.",
    "org.accessAudit.noTeams": "No teams",
    "org.accessAudit.noProjects": "No project access",
    "org.accessAudit.noLanes": "No language lane grants",
    "org.accessAudit.notOrgMember": "Not an organization member",
    "org.accessAudit.csvOrgRole": "Organization role",
    "org.accessAudit.csvEffectiveRole": "Effective role",
    "org.accessAudit.csvSource": "Comes from",
    "org.accessAudit.csvLane": "Language lane",
    "org.accessAudit.csvLaneRole": "Language lane role",
    "org.accessAudit.generatedAt": "Generated {when}",
    "org.accessAudit.teamMembership": "{name} ({role})",
    "org.accessAudit.projectAccess": "{role} ({source})",
    "org.accessAudit.laneGrant": "{lane} ({role})",

    // -- OrgDataEgress: maintainer/owner multi-project archive --
    "org.egress.title": "Data egress",
    "org.egress.description": "Everything your organization has stored — review it, filter it, and take it with you as one zip archive.",
    "org.egress.selectOrgDescription": "Data egress is managed within a single organization.",
    "org.egress.roleRequired":
      "Data egress is available to organization owners, and to other roles when an owner enables " +
      "them in Organization settings.",
    "org.egress.exportCount": plural({ one: "Export {count} file", other: "Export {count} files" }),
    "org.egress.loading": "Loading organization files",
    "org.egress.loadFailed": "Couldn’t load files",
    "org.egress.portfolioUnavailable":
      "Portfolio stats are unavailable — language lane, audio, and last-edit columns may be incomplete.",
    "org.egress.policyRestricted": "Export restricted by org policy",
    "org.egress.selectAll": "Select all files",
    "org.egress.selectFile": "Select {file}",
    "org.egress.column.lanes": "Language lanes",
    "org.egress.column.lastEdit": "Last edit",
    "org.egress.filterPlaceholder": "Filter files…",
    "org.egress.selectedCount": "{selected} of {total} selected",
    "org.egress.options.title": "Export options",
    "org.egress.options.textMode": "Text export mode",
    "org.egress.options.text.original.label": "Original format (round-trip)",
    "org.egress.options.text.original.description": "Each file in the format it was imported as; formats without a round-trip exporter use the conversion format below.",
    "org.egress.options.text.convert.label": "Convert to…",
    "org.egress.options.text.convert.description": "Every file converted to one uniform format.",
    "org.egress.options.text.none.label": "Text off",
    "org.egress.options.text.none.description": "No text entries in the export.",
    "org.egress.options.conversionFormat": "Conversion format",
    "org.egress.options.targetLanes": "Language lanes",
    "org.egress.options.lane": "Language lane {lane}",
    "org.egress.options.includeSources": "Include original source documents",
    "org.egress.options.includeSourcesDescription": "The raw files you uploaded, as stored.",
    "org.egress.options.audioMode": "Audio export mode",
    "org.egress.options.audio.none.description": "No audio in the export.",
    "org.egress.options.audio.separate.label": "Every clip separately",
    // AQU-2488 (review, Nov 9): true again now that every export is what
    // Play plays.
    "org.egress.options.audio.separate.description":
      "One audio file per recording, with a list of where each sits. Lines voiced together share their recording’s file.",
    "org.egress.options.audio.file.label": "One clip per file",
    "org.egress.options.audio.file.description": "Each file as it plays: every track, on the file’s own timing.",
    "org.egress.options.audio.voice.label": "One clip per voice",
    "org.egress.options.audio.voice.description": "Each voice’s recordings joined together, no gaps.",
    "org.egress.options.audio.timeline.label": "Voice timeline stems (silence while others speak)",
    "org.egress.options.audio.timeline.description": "One aligned track per voice; all tracks share the file’s timeline.",
    // AQU-1575: the file format a broadcast studio asks for, by name.
    "org.egress.options.audioWav": "Convert every clip to WAV (16-bit, 48 kHz, mono)",
    "org.egress.options.audioWavDescription":
      "For broadcast delivery. Off, a clip that plays whole at its recorded level is copied as it was saved, which may be compressed or at a lower sample rate; one that is trimmed, cut, has its own volume or fades, would pass full volume, or has damaged samples is written as WAV either way.",
    "org.egress.options.useCache": "Reuse cached exports for unchanged projects",
    "org.egress.options.empty":
      "These options would export nothing — pick a language lane, an audio mode, or source documents.",
    "org.egress.options.estimate": "{fileCount} · {cellCount}",
    "org.egress.options.estimateAudio": " · ~{minutes} min recorded audio",
    "org.egress.results.preparing": "Preparing",
    "org.egress.results.preparingExport": "Preparing export…",
    "org.egress.results.exportingText": "Exporting text",
    "org.egress.results.exportingAudio": "Exporting audio",
    "org.egress.results.packaging": "Packaging",
    "org.egress.results.finishing": "Finishing",
    "org.egress.results.projectStatus": "{phase} — {project} ({current} of {total}){cached}",
    "org.egress.results.phaseStatus": "{phase}…",
    "org.egress.results.cachedSuffix": " (cached)",
    "org.egress.results.progress": "Export progress",
    "org.egress.results.failed": "Export failed: {message}",
    "org.egress.results.complete": "Export complete — your download has started.",
    "org.egress.results.cached": "cached",
    "org.egress.results.entryCount": plural({ one: "{count} entry", other: "{count} entries" }),
    "org.egress.results.skipped": "Skipped {scope}: {reason}",
    "org.egress.results.noteLine": "Note: {file}: {note}",

    // -- OrgSwitcher: sidebar dropdown that swaps the active org --
    // AQU-1113: `org.switcher.workspaceFallback` ("Workspace") was retired —
    // it was an orphan (translated into 6 locales, referenced by nothing; the
    // switcher hardcoded an English "Workspace" literal instead) and it named
    // the same unnamed-org placeholder the breadcrumb already calls
    // "Organization". The switcher now uses org.breadcrumb.organizationFallback.
    "org.switcher.triggerAriaLabel": "Organization switcher: {org}",
    "org.switcher.searchPlaceholder": "Find an organization…",
    "org.switcher.searchAriaLabel": "Find an organization",
    "org.switcher.clearSearchAriaLabel": "Clear search",
    "org.switcher.noOrganizationsFound": "No organizations found.",
    "org.switcher.allProjects": "All projects",
    "org.switcher.create": "Create",
    // AQU-882/AQU-883: retry affordances for the two independent load failures
    // the switcher can show — the member-org list, and the project directory
    // that backs guest orgs.
    "org.switcher.retryOrganizationsAriaLabel": "Retry loading organizations",
    "org.switcher.retrySharedOrganizationsAriaLabel": "Retry loading shared organizations",
    "org.switcher.couldNotLoadSharedOrganizations": "Couldn’t load shared organizations",
    "org.switcher.searchFailed": "Couldn’t search organizations",

    // -- LaneChips: per-lane progress chips on an OrgHome project row --
    "org.laneChips.tooltip": "{label} — {pct} translated",
    "org.laneChips.ariaLabel": "{label}: {pct} translated",
    // Media redesign slice 1: the same chip for a language that delivers audio.
    "org.laneChips.recordedTooltip": "{label} — {pct} recorded",
    "org.laneChips.recordedAriaLabel": "{label}: {pct} recorded",

    // -- OrgHome: org dashboard (org list, project portfolio, signed-out/empty states) --
    "org.orgHome.signedOut.heading": "Sign in to see your workspace",
    "org.orgHome.signedOut.description":
      "Your session has ended or you are not signed in. Sign in to access your projects and translation data.",
    "org.orgHome.loadingDashboard": "Loading dashboard",

    "org.orgHome.pendingInvitations.heading": "Pending invitations",
    "org.orgHome.pendingInvitations.invitedByAs": "Invited by {username} as",
    "org.orgHome.pendingInvitations.expiresOn": "expires {date}",
    "org.orgHome.pendingInvitations.reviewAccept": "Review & accept",

    "org.orgHome.organizations": "Organizations",
    // AQU-1071 / AQU-1598: the enterprise billing band — active target lanes.
    "org.orgHome.activeLanguages": "Active language lanes",
    "org.orgHome.activeLanguagesHint": "Language lanes",
    "org.orgHome.avgTranslated": "Avg translated",
    "org.orgHome.avgValidated": "Avg validated",
    "org.orgHome.avgAudio": "Avg audio",
    "org.orgHome.stalled": "Stalled",
    "org.orgHome.overdue": "Overdue",
    "org.orgHome.overdueProjects": "Overdue projects",
    "org.orgHome.dueSoon": "Due soon",
    "org.orgHome.dueDate": "Due {date}",
    "org.projectStatus.onTrack": "On track",
    "org.projectStatus.behindPlan": "Behind plan",
    "org.projectStatus.archived": "Archived",
    "org.orgHome.pctTranslated": "{pct}% translated",
    "org.orgHome.pctValidated": "{pct}% validated",
    "org.orgHome.pctRecorded": "{pct}% recorded",
    // AQU-2178 / AQU-2179: the two halves of "{pct}% validated", for the rows
    // that sit under no column headings and so must name their own figures —
    // the project overview's archived languages, and the org projects table's
    // expanded per-language rows. A row prints only the halves its language
    // owes, so neither key ever stands in for a missing figure.
    "org.orgHome.pctTextValidated": "{pct}% text validated",
    "org.orgHome.pctAudioValidated": "{pct}% audio validated",
    // AQU-883: the project directory backs shared/guest projects; its failure used to
    // be indistinguishable from an empty list, so it gets its own announced state.
    "org.orgHome.projectDirectoryError.title": "Couldn’t load your project directory",
    "org.orgHome.projectDirectoryError.description":
      "Projects shared with you and guest organizations may be missing from this view.",
    // AQU-882: the all-organizations route's own org-list load failure —
    // distinct from projectDirectoryError above, which is the accessible-
    // projects/guest-org feed.
    "org.orgHome.allOrgsError.title": "Couldn’t load your organizations",
    // AQU-864: no org in scope at all — offer the only thing that moves the
    // caller forward, creating one. "Create organization" button reuses
    // `org.createDialog.title` (identical text).
    "org.orgHome.noOrgYet.title": "You're not part of an organization yet",
    "org.orgHome.noOrgYet.description":
      "Create one to start a translation project, or ask a teammate to invite you to theirs.",

    "org.orgHome.organizationsPanel.countFraction": "{shown} of {total}",
    "org.orgHome.organizationsPanel.filterPlaceholder": "Filter organizations…",
    "org.orgHome.organizationsPanel.filterAria": "Filter organizations by name",
    "org.orgHome.organizationsPanel.noOrganizationsYet": "No organizations yet.",
    "org.orgHome.organizationsPanel.noMatchingOrganizations": "No matching organizations.",
    "org.orgHome.organizationsPanel.projectCount": plural({ one: "{count} project", other: "{count} projects" }),

    "org.orgHome.projectsPanel.clearFilterAria": "Clear project filter",
    "org.orgHome.projectsPanel.statusLabel": "Status",
    "org.orgHome.projectsPanel.statusFilterAria": "Project status filter",
    "org.orgHome.originFilter.aria": "Filter projects by origin",
    "org.orgHome.projectsPanel.sortByLabel": "Sort by",
    "org.orgHome.projectsPanel.sortAria": "Project sort",
    "org.orgHome.projectsPanel.sortProjectsAria": "Sort projects",
    "org.orgHome.projectsPanel.noMatchingProjects": "No matching projects.",

    "org.orgHome.statusFilter.all": "All",
    "org.orgHome.statusFilter.shared": "Shared",

    "org.orgHome.emptyTitle.stalled": "No stalled projects.",
    "org.orgHome.emptyTitle.attention": "No projects need attention.",
    "org.orgHome.emptyTitle.overdue": "No overdue projects.",

    // Invite-cohort copy; the Projects table no longer uses these. Invite lives
    // on Overview via OrgSetupChecklist.
    "org.orgHome.readyTitle": "Your organization is ready",
    "org.orgHome.readyDescription":
      "Start a translation project, or bring your team in first — Aquilla is built for people working together.",
    "org.orgHome.inviteYourTeam": "Invite your team",

    "org.orgHome.workloadVisibilityDescription":
      "Who can see each teammate's assignment progress on this org's overview.",
    "org.orgHome.usageVisibilityDescription": "Who can see each teammate's usage on this org's overview.",
    // AQU-1771: the org overview's Team workload / Team usage cards list
    // people by name, so they can never be more open than the member list.
    "org.orgHome.teamVisibilityRosterFloorHint":
      "This card lists members by name, and the member list is set to “{floor}”. To go lower, lower the member list setting in Organization settings → Security first.",

    "org.orgHome.lens.recentDescription": "Latest project activity across all organizations",
    "org.orgHome.lens.attentionDescription":
      "Highest-priority projects by project deadline, activity, and progress",
    "org.orgHome.lens.leastTranslatedDescription": "Projects with the lowest translation progress",
    "org.orgHome.lens.mostProgressLabel": "Most progress",
    "org.orgHome.lens.mostProgressDescription": "Projects with the highest translation progress",
    "org.orgHome.lens.nameDescription": "Projects sorted alphabetically",
    "org.orgHome.lens.pmDescription": "Projects grouped by their designated project manager",

    // "Org" column heading → common.org (identical text)
    "org.orgHome.table.languageHeader": "Language",
    "org.orgHome.table.translatedHeaderLabel": "Translated",
    "org.orgHome.table.validatedHeaderLabel": "Validated",
    // AQU-2178: the project overview's Languages table splits that one heading
    // in two — a language's validated TEXT under this one, its approved
    // recordings under org.projectOverview.audioValidated, whose tile on the
    // same page shows the very same figure. Title case follows those tiles, so
    // the pair reads alike wherever both are on screen.
    "org.orgHome.table.textValidatedHeaderLabel": "Text validated",
    "org.orgHome.table.audioHeaderLabel": "Has audio",
    "org.orgHome.table.audioPctAria": "{pct}% audio",
    // Media redesign slice 1: a project whose languages all deliver audio has
    // no text to translate; its Translated cell shows a dash with this name.
    "org.orgHome.table.noTextToTranslateAria": "No text to translate: this project delivers audio",

    // -- Guest org projects page: same table as a member org, guest copy --
    "org.guestOrgHome.orgFallbackWithId": "Org #{id}",
    "org.guestOrgHome.description":
      "Projects in {orgName} shared with you. You’re a guest here — you have access to these projects, but not to the organization itself.",
    "org.guestOrgHome.emptyTitle": "Nothing shared with you from {orgName} yet.",
    "org.guestOrgHome.emptyDescription":
      "When someone invites you to a project in this organization, it shows up here.",
    "org.guestOrgHome.newBadge": "New",

    // -- ProjectMembersPage (AQU-180): per-project Members page --
    "org.membersPage.loadingMembers": "Loading members",
    // "Invite link" tab → projectSettings.share.tabInviteLink (identical text)
    "org.membersPage.lockedHintOrgAccess": "Access via org membership — remove from org to revoke",
    // "Project creator" tooltip → projectSettings.share.lockedHintCreator (identical text; see
    // org.membersPage.sourceProjectCreator's duplicate-exceptions.ts entry for the lowercase
    // badge-fragment sibling that stays distinct)
    "org.membersPage.remove": "Remove",
    "org.membersPage.rosterHiddenTitle": "Member list hidden",
    "org.membersPage.allOrgMembersAdded": "All org members are already on this project.",
    "org.membersPage.addMembersAction": "add members to this project",
    "org.membersPage.accessRevokedTitle": "Access revoked",
    "org.membersPage.directGrantRemoved": "Direct grant for {username} has been removed.",
    "org.membersPage.noDirectGrantToRemove": "{username} had no direct grant to remove.",
    "org.membersPage.accessStillGrantedVia": "Access still granted via:",
    // "Done" → common.done (identical text)
    "org.membersPage.revokeAllAccessTitle": "Revoke all access",
    "org.membersPage.revokeAllExplanation":
      "This will remove {username}'s direct membership grant from this project. Any access they have via org, team, or creator status will remain.",
    "org.membersPage.currentGrantPathsFor": "Current grant paths for {username}:",
    "org.membersPage.typeToConfirm": "Type {username} to confirm",
    // "Revoking…" → common.revoking (identical text)
    "org.membersPage.revokeAccess": "Revoke access",
    "org.membersPage.willBeRemoved": "will be removed",
    "org.membersPage.staysGranted": "stays",
    "org.membersPage.sourceDirectInvite": "direct invite",
    "org.membersPage.sourceViaTeam": "via team",
    "org.membersPage.sourceViaOrg": "via org",
    "org.membersPage.sourceProjectCreator": "project creator",
    "org.membersPage.createdThisProject": "Created this project",
    "org.membersPage.changeRoleAria": "Change role",
    "org.membersPage.inviteLinkReadyHeading": "Invite link ready",
    "org.membersPage.inviteLinkReadyBody":
      "Send this link to the recipient. Anyone with the link can join.",
    // "Copy URL" → projectSettings.share.copyUrlLabel (identical text)
    "org.membersPage.inviteRecipientNote":
      "The recipient signs in (or signs up) and is added as {role}. To revoke later, use the Members tab to remove them.",
    // "a member" fallback → projectSettings.share.recipientJoinsAsFallbackRole (identical text)
    // "Create another link" → projectSettings.share.createAnotherLinkButton (identical text)
    // "Create invite link" → projectSettings.share.createInviteLinkButton (identical text)
    // "Role" field label → common.roleLabel (identical text)
    // "Sign in to create an invite link" hint → projectSettings.share.signInToCreateLink (identical text)
    "org.membersPage.recipientEmailLabel": "Recipient email (optional)",
    // invalid-email error → projectSettings.share.inviteEmailInvalid (identical text)
    // sign-in-required error → projectSettings.share.signInToInvite (identical text)
    // create-invite-failed error → projectSettings.share.createInviteFailed (identical text)
    "org.membersPage.emailPrefillHint": "The join page prefills sign-up with this email.",
    // open-link hint → projectSettings.share.openLinkNote (identical text)
    // "Link expires" label → projectSettings.share.linkExpiresLabel (identical text)
    // "1 day" expiry option → projectSettings.share.expiryOneDay (identical text)
    "org.membersPage.expiry7DaysDefault": "7 days (default)",
    // "30 days" expiry option → common.thirtyDays (identical text)
    // "No expiry" expiry option → common.noExpiry (identical text)
    // -- TeamsList: org's list of teams --
    "org.teamsList.pageDescription": "Group members and grant project access together.",
    "org.teamsList.newTeamButton": "New team",
    "org.teamsList.searchPlaceholder": "Search teams…",
    // ── AQU-2740: strings that were hard-coded in English at the call site ──
    "org.membersTable.searchPlaceholder": "Search by name or email",
    "org.teamDetail.projectsSearchPlaceholder": "Search by name",
    "org.archivedProjects.searchPlaceholder": "Search archived projects…",
    "org.archivedProjects.deletedFilesSearchPlaceholder": "Search deleted files…",
    "org.assignedToMe.searchPlaceholder": "Search assignments…",
    "org.projectOverview.archiveConfirmCheckbox": "I understand this project will be hidden from the active list.",
    "org.teamsList.sortByAriaLabel": "Sort teams by",
    "org.teamsList.sortNameLabel": "Name (A–Z)",
    "org.teamsList.sortMembersLabel": "Members (most first)",
    "org.teamsList.sortProjectsLabel": "Projects (most first)",
    "org.teamsList.visibilityFilterAriaLabel": "Filter teams by visibility",
    "org.teamsList.visibilityInternalLabel": "Internal only",
    "org.teamsList.visibilityPublicLabel": "Public only",
    "org.teamsList.selectOrgTitle": "Select an organization",
    "org.teamsList.selectOrgDescription":
      "Teams are managed within a single organization. Choose one from the switcher to continue.",
    "org.teamsList.noTeamsTitle": "No teams in this org yet.",
    "org.teamsList.noTeamsAdminDescription":
      "Create a team to group members and grant project access together.",
    "org.teamsList.noTeamsNonAdminDescription":
      "An organization owner or maintainer can create teams to group members and grant project access together.",
    "org.teamsList.noTeamsMatchQuery": "No teams match “{query}”",
    "org.teamsList.noPublicTeams": "No public teams in this organization",
    "org.teamsList.noInternalTeams": "No internal teams in this organization",
    "org.teamsList.noTeamsMatchFilters": "No teams match your filters",
    "org.teamsList.publicBadge": "Public",
    "org.teamsList.memberBadge": "Member",
    "org.teamsList.memberCount": plural({ one: "{count} member", other: "{count} members" }),
    "org.teamsList.createErrorFallback": "Couldn't create team.",

    // -- Shared team-form fields (TeamsList create dialog + TeamDetail edit dialog) --
    "org.teamForm.nameLabel": "Team name",
    // "Description (optional)" → common.descriptionOptional (identical text)

    // -- TeamDetail: a single team's page --
    "org.teamDetail.notFoundTitle": "Team not found.",
    "org.teamDetail.notFoundDescription":
      "This team may have been deleted, or you may not have access to it.",
    "org.teamDetail.deleteTeamButton": "Delete team",
    "org.teamDetail.editDialogTitle": "Edit team",
    "org.teamDetail.deleteConfirmTitle": "Delete '{name}'?",
    "org.teamDetail.deleteConfirmBody": "This removes the team and all its grants.",
    "org.teamDetail.deletingButton": "Deleting…",
    "org.teamDetail.accessLevelDefinitionsAriaLabel": "Access level definitions",
    "org.teamDetail.addMemberButton": "Add member",
    "org.teamDetail.removeAriaLabel": "Remove {name}",
    "org.teamDetail.allMembersAddedNotice": "All org members are already in this team.",
    // AQU-2238: direct invite-to-team for someone who is not an org member.
    "org.teamDetail.outsideOrgLabel": "Invite someone outside the organization",
    "org.teamDetail.outsideOrgPlaceholder": "Username or email",
    "org.teamDetail.outsideOrgScopeWithProjects":
      "Someone outside the organization joins this team only, and reaches its projects: {projects}. They are not added to the organization's member list and see nothing else.",
    "org.teamDetail.outsideOrgScopeNoProjects":
      "Someone outside the organization joins this team only. No project is attached to this team yet, so they will see nothing until one is. They are not added to the organization's member list.",
    "org.teamDetail.outsideOrgRole": "Outside org",
    "org.teamDetail.outsideOrgRoleTooltip":
      "Not on this organization's member list. They reach only the projects attached to the teams they are on.",
    "org.teamDetail.addErrorPrefix": "Couldn't add: {error}",
    "org.teamDetail.couldntBeAddedFallback": "couldn't be added",
    // "Adding…" → common.adding (identical text)
    "org.teamDetail.noMembersTitle": "No members.",
    "org.teamDetail.noMembersAdminDescription":
      "Add org members to this team to grant them shared project access.",
    "org.teamDetail.roleForAriaLabel": "Role for {name}",
    "org.teamDetail.orgLevelRoleAriaLabel": "Org-level role: {role}",
    // AQU-1352 P2: team-scope role column.
    "org.teamDetail.teamRoleColumn": "Team role",
    "org.teamDetail.teamRoleInherit": "Inherit",
    "org.teamDetail.teamRoleForAriaLabel": "Team-wide role of {name}",
    "org.teamDetail.teamRoleUpdateFailed": "Couldn't update the team role.",
    "org.teamDetail.removeMaintainersOnlyAriaLabel": "Remove {username} — maintainers only",
    "org.teamDetail.removeRequiresMaintainerTooltip":
      "Only maintainers and org owners can remove members from a team. Ask a maintainer to remove someone.",
    "org.teamDetail.roleDescriptionViewer":
      "Viewer — read-only access. No edit or management actions. Org membership at this level does " +
      "not open projects until the person is added to a project or team.",
    "org.teamDetail.roleDescriptionCommenter":
      "Commenter — can read and leave comments. Cannot edit content.",
    "org.teamDetail.roleDescriptionReviewer":
      "Reviewer — can read, comment, and review. Cannot make direct edits.",
    "org.teamDetail.roleDescriptionContributor":
      "Contributor — can edit project content. Maximum level grantable via share link.",
    "org.teamDetail.roleDescriptionProjectLead":
      "Project Lead — can add members to projects, create share-link invites, and lead project work.",
    "org.teamDetail.roleDescriptionMaintainer":
      "Maintainer — can create/manage teams, rename the org, set project deadlines, and remove " +
      "project members.",
    "org.teamDetail.roleDescriptionOwner":
      "Owner — full control: add/remove org members, archive/restore projects, and all maintainer " +
      "actions.",
    "org.teamDetail.lockedOrgRoleUnknownDescription": "This member's org-level role is unknown.",
    "org.teamDetail.lockedOrgRoleTooltip":
      "{description} This permission is set at the org level and can only be changed by an org owner.",
    "org.teamDetail.attachProjectButton": "Attach project",
    "org.teamDetail.projectToAttachAriaLabel": "Project to attach",
    "org.teamDetail.grantedRoleAriaLabel": "Granted role",
    "org.teamDetail.noProjectsTitle": "No projects.",
    "org.teamDetail.noProjectsAdminDescription":
      "Attach a project to grant this team access at a chosen role.",
    "org.teamDetail.detachButton": "Detach",
    "org.teamDetail.detachAriaLabel": "Detach {name}",
    "org.teamDetail.searchMembersPlaceholder": "Search members…",
    "org.teamDetail.selectedCount": plural({ one: "{count} selected", other: "{count} selected" }),
    "org.teamDetail.membersToAddAriaLabel": "Members to add",
    "org.teamDetail.searchOrgMembersPlaceholder": "Search org members…",
    "org.teamDetail.searchOrgMembersAriaLabel": "Search org members",
    "org.teamDetail.noMembersMatch": "No available members match.",
    "org.teamDetail.orgMembersGroupAriaLabel": "Org members",
    "org.teamDetail.saveTeamErrorFallback": "Couldn't save team.",
    "org.teamDetail.addMembersErrorFallback": "Couldn't add members.",

    // -- MemberAccessPanel: per-project access row for an org member --
    "org.memberAccessPanel.projectsWithAccessCount": plural({
      one: "{count} project with explicit access",
      other: "{count} projects with explicit access",
    }),
    "org.memberAccessPanel.orgRoleOnlyNote": "org-role only; no project overrides",
    "org.memberAccessPanel.orgRoleLabel": "Org role:",
    "org.memberAccessPanel.orgRoleAppliesNote": "— can see every project in this org.",
    "org.memberAccessPanel.orgRoleNoProjectAccessNote":
      "— does not grant project access. Add them to a project or team.",
    "org.memberAccessPanel.noOrgRole": "No org-wide role.",
    "org.memberAccessPanel.noGrantsNote": "No direct, team, or creator grants on any project.",
    "org.memberAccessPanel.resolvedLabel": "resolved:",
    "org.memberAccessPanel.directLabel": "direct:",
    "org.memberAccessPanel.teamGrantLabel": "team {name}:",
    "org.memberAccessPanel.orgGrantLabel": "org:",
    "org.memberAccessPanel.creatorGrantLabel": "creator",
    "org.memberAccessPanel.revokeButton": "Revoke direct grant",
    "org.memberAccessPanel.viaTeamLabel": "team \"{name}\"",
    "org.memberAccessPanel.viaOrgRoleLabel": "org role",
    "org.memberAccessPanel.alsoViaNote": "Also via {paths} — manage in Teams / Members.",

    // -- MemberActivityPanel: a member's recent activity panel --
    "org.memberActivityPanel.kindTargetCellCreate": "Created a translation",
    "org.memberActivityPanel.kindTargetCellCommit": "Edited a translation",
    "org.memberActivityPanel.kindTargetCellDelete": "Deleted a translation",
    "org.memberActivityPanel.kindSourceCellCreate": "Created a source cell",
    "org.memberActivityPanel.kindSourceCellCommit": "Edited a source cell",
    "org.memberActivityPanel.kindCellValidate": "Validated a cell",
    "org.memberActivityPanel.kindCellUnvalidate": "Unvalidated a cell",
    "org.memberActivityPanel.kindCellWaive": "Waived a QA flag",
    "org.memberActivityPanel.kindCellUnwaive": "Unwaived a QA flag",
    "org.memberActivityPanel.kindCommentCreate": "Left a comment",
    "org.memberActivityPanel.kindCommentEdit": "Edited a comment",
    "org.memberActivityPanel.kindCommentResolve": "Resolved a comment",
    "org.memberActivityPanel.kindCellBacktranslationSet": "Set a back-translation",
    "org.memberActivityPanel.kindCellGlossSet": "Corrected a statistical gloss",
    "org.memberActivityPanel.kindCellLabelSet": "Labeled a cell",
    "org.memberActivityPanel.kindCellAudioAttach": "Attached audio",
    "org.memberActivityPanel.kindCellAudioSelect": "Selected an audio take",
    "org.memberActivityPanel.kindCellRetime": "Retimed a cell",
    "org.memberActivityPanel.heading": "Activity — {username}",
    "org.memberActivityPanel.closeAriaLabel": "Close member activity",
    "org.memberActivityPanel.loadingActivity": "Loading activity…",
    "org.memberActivityPanel.loadErrorFor": "Couldn't load activity for {username}.",
    "org.memberActivityPanel.filesWorkedOnHeading": "Files worked on",
    "org.memberActivityPanel.noTrackedEdits": "No tracked edits yet.",
    "org.memberActivityPanel.recentActionsHeading": "Recent actions",
    "org.memberActivityPanel.noRecentActions": "No recent actions.",

    // -- ProjectOverview: per-project overview page --
    "org.projectOverview.loadingProjectDetails": "Loading project details",
    "org.projectOverview.unreachableMessage":
      "Can't reach the server — this project may still be available.",
    "org.projectOverview.verseProgressUnavailable": "Verse progress unavailable. Retry",
    "org.projectOverview.chapterProgressUnavailable": "Progress unavailable. Retry",
    "org.projectOverview.signInMessage": "Sign in to open this project from the cloud.",
    "org.projectOverview.inactiveBadge": "Inactive",
    // "Restore" → common.restore (identical text)
    "org.projectOverview.moreActionsAria": "More actions",
    "org.projectOverview.markAsActive": "Mark as active",
    "org.projectOverview.markAsInactive": "Mark as inactive",
    "org.projectOverview.archive": "Archive",
    // Project Download UI (Phase 5) — Tauri desktop only.
    "org.projectOverview.makeAvailableOffline": "Make available offline",
    "org.projectOverview.offlineDownloading": "Downloading…",
    "org.projectOverview.offlineDownloadingProgress": "Downloading… ({done}/{total} files)",
    "org.projectOverview.offlineReadyBadge": "Available offline",
    // Offline org pages — Tauri desktop only (OfflineProjectsPage).
    "org.offlineProjects.description": "Projects downloaded to this computer",
    "org.offlineProjects.banner": "You're offline. Only projects downloaded to this computer can be opened.",
    "org.offlineProjects.emptyTitle": "No downloaded projects here",
    "org.offlineProjects.emptyDescription": "Use “Make available offline” on a project while you're connected to work on it without a connection.",
    "org.offlineProjects.syncedAt": "Synced {when}",
    "org.offlineProjects.storeErrorTitle": "Downloaded projects couldn't be opened",
    "org.offlineProjects.storeErrorDescription": "The offline storage on this computer didn't start. Restart the app to try again — your downloaded projects and unsynced changes are kept.",
    "org.projectOverview.saveMediaOffline": "Save audio for offline",
    "org.projectOverview.offlineMediaSaving": "Saving audio {done}/{total}",
    "org.projectOverview.offlineMediaSaved": plural({
      one: "{count} clip saved on this device ({failed} unavailable)",
      other: "{count} clips saved on this device ({failed} unavailable)",
    }),
    "org.projectOverview.offlineMediaBudget": "Storage full: {count} of {total} clips saved",
    "org.projectOverview.offlineMediaUnavailable": "This device can't store audio",
    "org.projectOverview.removeOfflineCopy": "Remove offline copy",
    "org.projectOverview.offlineRemoveBlocked": plural({
      one: "Can't remove yet — {count} change hasn't synced to the server. Reconnect and wait for it to sync first.",
      other: "Can't remove yet — {count} changes haven't synced to the server. Reconnect and wait for them to sync first.",
    }),
    "org.projectOverview.customizeStatsAria": "Customize stats",
    // "Customize" → common.customize (identical text)
    "org.projectOverview.showStats": "Show stats",
    "org.projectOverview.aiDrafted": "AI drafted",
    "org.projectOverview.aiDraftedTooltip":
      "Cells drafted by AI (via 'Translate all') that have not yet been human-edited or validated. A human edit or validation will move them into the Translated or Validated counts. Only cells saved after this marker was introduced are tracked — earlier AI drafts are indistinguishable from human edits.",
    "org.projectOverview.hasAudioTooltip":
      "Percentage of cells that have at least one audio recording attached. This is coverage, not " +
      "validation — see 'Audio validated' for review status.",
    "org.projectOverview.validatedBothTooltip":
      "In a language that delivers text and audio, a line counts here only when both its text and its recording are validated.",
    "org.projectOverview.audioValidated": "Audio validated",
    "org.projectOverview.audioValidatedTooltip":
      "Share of all cells whose selected recording has been validated. Counted against every cell, the same way as Validated, so it agrees with the Plan below.",
    "org.projectOverview.audioValidatedOfRecorded":
      "Of the audio recorded, {percent}% is validated.",
    "org.projectOverview.crossLaneTooltip":
      "Across all language lanes — not broken down per language lane.",
    // AQU-1954: a language tab whose language is off and has no recordings.
    "org.projectOverview.laneNoAudioTooltip":
      "This language lane doesn't deliver audio. Choose Audio, or Text and audio, under Delivers in " +
      "Project settings → Languages.",
    "org.projectOverview.cellsSuffix": "cells",
    "org.projectOverview.laneDefaultFallback": "Default",
    "org.projectOverview.legendTranslated": "translated",
    "org.projectOverview.filesHeadingTruncated": "Files (top {cap} of {total})",
    "org.projectOverview.filesHeadingCount": "Files ({count})",
    "org.projectOverview.filesListAria": "File list",
    "org.projectOverview.fileListActionsAria": "File list actions",
    "org.projectOverview.copyCsvTooltip": "Copy the file list below as CSV",
    "org.projectOverview.copyCsv": "Copy CSV",
    "org.projectOverview.copyCsvCopied": "CSV copied to clipboard",
    "org.projectOverview.downloadCsvTooltip": "Download the file list below as a .csv file",
    "org.projectOverview.downloadCsv": "Download CSV",
    "org.projectOverview.downloadOriginals": "Download all originals",
    "org.projectOverview.downloadOriginalAria": "Download original {fileName}",
    "org.projectOverview.importedOriginalsHeading": "Imported originals",
    "org.projectOverview.importedOriginalsListAria": "Imported original files",
    "org.projectOverview.copyCsvFailed": "Couldn't copy to clipboard.",
    "org.projectOverview.filterFilesPlaceholder": "Filter files by name…",
    "org.projectOverview.filterFilesAria": "Filter files by name",
    "org.projectOverview.sortFilesByAria": "Sort files by",
    "org.projectOverview.noFilesMatch": "No files match “{query}”.",
    "org.projectOverview.columnFilled": "Filled",
    "org.projectOverview.columnApproved": "Validated",
    "org.projectOverview.columnTotal": "Total",
    "org.projectOverview.columnWords": "Words",
    "org.projectOverview.expandFileAria": "Expand {fileName}",
    "org.projectOverview.collapseFileAria": "Collapse {fileName}",
    "org.projectOverview.fileStatsTooltip": "Cells filled / cells validated / total cells · word count",
    "org.projectOverview.fileStatsAria":
      "{filled} filled, {approved} validated, {total} total cells, {words} words",
    "org.projectOverview.moreFilesShowAll": plural({
      one: "+{count} more file — show all",
      other: "+{count} more files — show all",
    }),
    "org.projectOverview.deadlineHeading": "Project deadline",
    "org.projectOverview.noDeadlineSet": "No project deadline set",
    "org.projectOverview.change": "Change",
    "org.projectOverview.setDeadline": "Set project deadline",
    "org.projectOverview.changeDeadlineDialogTitle": "Change project deadline",
    "org.projectOverview.setDeadlineDialogTitle": "Set project deadline",
    "org.projectOverview.deadlineDialogDescription":
      "The project deadline runs to the end of that day anywhere on Earth.",
    "org.projectOverview.deadlineDateLabel": "Date",
    "org.projectOverview.deadlineDatePlaceholder": "July 03, 2026",
    "org.projectOverview.projectManagerHeading": "Project manager",
    "org.projectOverview.unassigned": "Unassigned",
    "org.projectOverview.changeProjectManagerDialogTitle": "Change project manager",
    "org.projectOverview.assignProjectManagerDialogTitle": "Assign project manager",
    "org.projectOverview.pmDialogDescription":
      "The project manager is responsible for this project. They must be a member of the project.",
    // Shown when a person is the PM (overview, behind the circled-i beside the
    // heading) or is selected in the dialog. Hidden while the field is
    // Unassigned — clearing does not add a role.
    "org.projectOverview.pmGrantsProjectLead":
      "Naming them project manager also adds them as a Project Lead on this project. An existing higher role is kept. Clearing the project manager does not remove that membership.",
    "org.projectOverview.pmGrantsProjectLeadAriaLabel": "What naming a project manager does",
    "org.projectOverview.selectMemberPlaceholder": "Select a member",
    "org.projectOverview.teamVisibilityDescription":
      "Who can see each teammate's assignment progress on this project.",
    "org.projectOverview.membersVisibilityDescription": "Who can see the member list on this project.",
    // AQU-1779: under the Team card's "Who can see this section" picker when
    // the lower options are disabled. The Team card lists people, so it can
    // never be more open than the member list.
    "org.projectOverview.teamVisibilityRosterFloorHint":
      "This card lists members, and the member list is set to “{floor}”. To go lower, lower it on " +
      "the Members card or in Organization settings → Security first.",
    // AQU-1771: amber line under the Team card's visibility badge right after a
    // Members change moved the Team card's level with it.
    "org.projectOverview.teamVisibilityAdjusted": "Visibility adjusted",
    "org.projectOverview.teamVisibilityAdjustedWhyAriaLabel": "Why the visibility was adjusted",
    "org.projectOverview.teamVisibilityMovedByMembers":
      "Changed to “{level}” because Members changed. This card lists members, so it is never more open than the member list.",
    // AQU-1771: under a project's Team / Members visibility picker when the
    // options below the organization's setting are greyed out.
    "org.projectOverview.visibilityOrgFloorHint":
      "A project can only be stricter than its organization, which is set to “{floor}”. To go lower, " +
      "an org owner lowers it in Organization settings → Security first.",
    // AQU-1771: a toast when a project's Team / Members visibility change was not saved.
    "org.projectOverview.visibilitySaveFailed": "Couldn't change who can see this section",
    "org.projectOverview.visibilitySaveOffline": "You're offline. Reconnect, then change it again.",
    "org.projectOverview.visibilitySaveForbidden":
      "Only people who can change this project's settings can change who sees this.",
    // AQU-2479: the card's own title. NOT editor.navTitle.team ("Team") —
    // that read like the project's roster, while the card only ever lists
    // open assignments. The roster is the Members card below it.
    "org.projectOverview.teamAssignmentsTitle": "Team assignments",
    // A failed read must not look like an empty list. Paired with common.retry.
    "org.projectOverview.teamAssignmentsLoadError": "Couldn't load team assignments.",
    "org.projectOverview.noOpenAssignments": "No open assignments in this project yet.",
    // AQU-2479: under that empty state, so "no assignments" is never read as
    // "no team". Opens the Members card, which is the actual roster.
    "org.projectOverview.noOpenAssignmentsMembersLink": "See who has access under Members",
    "org.projectOverview.openAssignmentsStat": "{count} open · {percent}",
    "org.projectOverview.viewActivityAria": "View activity for {username}",
    "org.projectOverview.hide": "Hide",
    "org.projectOverview.archiveForbidden": "Only owners can archive a project.",
    "org.projectOverview.restoreForbidden": "Only owners can restore a project.",
    "org.projectOverview.archiveConfirmBody":
      "Archive \"{name}\"? It will be hidden from the active projects list. Data is kept and maintainers can restore it anytime from Archived projects.",
    "org.projectOverview.archiveConfirmBodyNoName":
      "Archive this project? It will be hidden from the active projects list. Data is kept and maintainers can restore it anytime from Archived projects.",
    "org.projectOverview.loadingVerses": "Loading verses…",
    "org.projectOverview.versesAria": "{chapter} verses",
    "org.projectOverview.loadingChapterBreakdown": "Loading breakdown…",
    "org.projectOverview.chaptersAria": "{book} chapters",
    "org.projectOverview.noChapterStructure": "No section breakdown available for this file.",
    "org.projectOverview.sectionBreakdownAria": "Section breakdown",
    "org.projectOverview.chapterBreakdownAria": "Chapter breakdown",
    "org.projectOverview.audioRecordedSummary": "{minutes} min recorded · {percent} of cells have audio",

    // -- hooks/useProjectLifecycle: freeze/reactivate toggle re-entrancy guard --
    "org.projectLifecycle.toggleInProgressError": "A status change is already in progress.",

    // -- lib/sync/org-settings.ts AND lib/sync/project-settings.ts: shared
    // fallback for a 409 response whose body is missing the expected
    // latest-state payload, so the caller can't offer the usual
    // reload-and-merge conflict flow. Both files reuse this one key so its
    // text never needs to exist twice in the catalog. --
    "org.sync.versionConflictError": "This was changed by someone else — reload and try again.",

    // -- lib/permissions/denial.ts (actionGateProps): generic disabled-button
    // tooltip. Currently unused by any call site (only denialMessage(), the
    // richer sibling helper, is wired into the UI today) — keyed now so it's
    // ready and never drifts from the catalog the moment something adopts it. --
    "org.actionGate.deniedTooltip": "Requires at least {minRole} access",

    // -- lib/frontier/roles.ts: per-role capability blurb (ROLE_INFO), shown
    // under the role name in RoleSelect (AD-6/AQU-138), ProjectSettings/
    // MembersSection and StaffLanePopover. Distinct from the shorter common.role.*Description blurbs used
    // by MembersMatrixCellEditor/ProjectMembersPage/SharePanel — both are
    // real, separately-live UI copy; see the ROLE_INFO doc comment. --
    "org.role.descriptionViewer": "Read-only access. No edit or management actions.",
    "org.role.descriptionCommenter": "Can read and leave comments. Cannot edit content.",
    "org.role.descriptionReviewer": "Can read, comment, and review. Cannot make direct edits.",
    "org.role.descriptionContributor": "Can edit project content. Maximum level grantable via share link.",
    "org.role.descriptionProjectLead":
      "Can add members to projects, create share-link invites, and lead project work.",
    "org.role.descriptionMaintainer":
      "Can create/manage teams, rename the org, set project deadlines, and remove project members.",
    "org.role.descriptionOwner":
      "Full control: add/remove org members, archive/restore projects, and all maintainer actions.",

    // -- OrgSidebar: left nav for org-scoped routes --
    "org.orgSidebar.archived": "Archived",
    "org.orgSidebar.admin": "Admin",

    // -- hooks/useOrgSettings: patch()/requestPromotion() error fallback when
    // called with no signed-in session or no resolved org id (guards a race
    // at mount, not a normal user-reachable path) --
    "org.orgSettings.noSessionError": "No session or organization — sign in and try again.",

    // -- OrgSettingsExport: who may export a project's deliverables --
    "org.exportSettings.deliverablesGroupLabel": "Deliverables",
    "org.exportSettings.whoCanExportLabel": "Who can export",
    // Sam, Oct 29: one short line under each setting; the rest behind its (i).
    "org.exportSettings.whoCanExportSummary": "The lowest role that can export a project's deliverables.",
    "org.exportSettings.whoCanExportInfo":
      "Lower it to let translators export their own work, or raise it to keep deliverables " +
      "with leads. CSV and TSV files are made in the browser from cells already loaded, so " +
      "this setting can't block them.",
    "org.exportSettings.ownersOnlyPolicyNote": "Only org owners can change the export permission policy.",
    "org.exportSettings.roleOptionPlain": "{role}",
    "org.exportSettings.roleOptionViewer": "{role} — anyone with project access",
    "org.exportSettings.roleOptionMaintainer": "{role} — default",
    "org.exportSettings.roleOptionOwner": "{role} — most restrictive",
    "org.exportSettings.saveFailedFallback": "Couldn't save the export permission.",

    // -- OrgSettingsSecurity › EgressAccessSection: who may use Data egress (AQU-907) --
    "org.egressSettings.whoCanEgressLabel": "Who can use Data egress",
    "org.egressSettings.whoCanEgressSummary": "The lowest role that can download every project as one archive.",
    "org.egressSettings.whoCanEgressInfo":
      "That happens on the Data egress page. Owners can always use it, and each project's " +
      "export setting still decides what goes into the archive.",
    "org.egressSettings.ownersOnlyPolicyNote": "Only org owners can change who can use Data egress.",
    "org.egressSettings.roleOptionViewer": "{role} — anyone with project access",
    "org.egressSettings.roleOptionOwner": "{role} — default",
    "org.egressSettings.saveFailedFallback": "Couldn't save the egress permission.",

    // -- CreditsPanel: org credits/usage panel --

    // -- OrgSetupChecklist: org onboarding checklist --
    "org.setupChecklist.heading": "Get your organization started",
    "org.setupChecklist.dismissAriaLabel": "Dismiss checklist",
    "org.setupChecklist.progress": "{done} of {total} complete",
    // "Create your first project" step → onboarding.step.project.heading (identical text)
    "org.setupChecklist.inviteTeammateStep": "Invite a teammate to your organization",
    "org.setupChecklist.inviteButton": "Invite",

    // -- OrgCreateDialog: create-org dialog --
    "org.createDialog.title": "Create organization",
    "org.createDialog.description": "Give your team an organization for projects, members, and settings.",
    "org.createDialog.nameLabel": "Organization name",
    "org.createDialog.namePlaceholder": "Acme Bible Translation",
    // "Creating…" busy label → common.creating (identical text)
    "org.createDialog.genericError": "Couldn't create your organization.",
    "org.createDialog.nameRequiredError": "Organization name is required",

    // -- OrgRenameDialog: rename-org dialog --
    "org.renameDialog.title": "Rename organization",
    "org.renameDialog.description":
      "This name is shown across the organization — in the sidebar, settings, and member lists.",
    "org.renameDialog.genericError": "Couldn't rename your organization.",

    // -- OrgRouteGate: route guard for /orgs/:orgId/... --
    "org.routeGate.errorTitle": "Couldn’t load organizations",
    "org.routeGate.invalidTitle": "Invalid organization",
    "org.routeGate.missingTitle": "Organization not found",
    "org.routeGate.invalidBody": "That organization URL isn’t valid.",
    "org.routeGate.missingBody": "You don’t have access to organization #{orgId}, or it doesn’t exist.",
    "org.routeGate.errorFallbackBody": "Something went wrong loading your organizations.",
    "org.routeGate.loading": "Loading organization",

    // -- OrgInviteByEmail: owner-only invite-by-email form --
    "org.inviteByEmail.emailLabel": "Invitee email",
    "org.inviteByEmail.emailPlaceholder": "teammate@example.com (optional)",
    "org.inviteByEmail.roleLabel": "Org role",
    "org.inviteByEmail.submit": "Send invite",
    "org.inviteByEmail.invalidEmailError": "Enter a valid email, or leave blank for an open link.",
    "org.inviteByEmail.notSignedInError": "Sign in to invite teammates.",
    "org.inviteByEmail.sentToEmail": "Invitation sent to {email}.",
    "org.inviteByEmail.linkCreated": "Invite link created — share it below.",
    "org.inviteByEmail.createError":
      "Couldn't create the invite. You may not have permission, or the server is unreachable.",
    // "Copy" button → common.copy (identical text)

    // -- ExternalCollaboratorsSection: org-level external-collaborator governance list --
    "org.externalCollaborators.title": "External collaborators",
    "org.externalCollaborators.description":
      "People outside this organization with access to specific projects (via invite links, direct adds, or teams). Revoking removes their access to that project only.",
    "org.externalCollaborators.badge": "external",
    "org.externalCollaborators.revokeAriaLabel": "Revoke {username}'s access to {project}",
    "org.externalCollaborators.viaTeamTooltip":
      "Access via a team: detach the team or remove them from it to revoke",
    "org.externalCollaborators.viaSourceLabel": "via {source}",

    // -- MembersPage (AQU-538): org-level Members page. `org.membersPage.*` is
    // already used by ProjectMembersPage (per-project), so this org-level page
    // is scoped under `org.membersPage.orgPage.*` to avoid name collisions.
    // AQU-511/AQU-832 dedupe: several strings below that duplicated a sibling
    // per-project `org.membersPage.*` key (or `editor.navTitle.members`, the
    // page-title owner per docs/swarm/TRACES.md's `derivetitle-parallel-source`
    // note) were NOT a deliberate exception — they were removed and their call
    // sites now reuse the existing key directly. --
    "org.membersPage.orgPage.description": "People in this organization and their access.",
    "org.membersPage.orgPage.loadErrorTitle": "Couldn't load your organization",
    "org.membersPage.orgPage.loadErrorHint":
      "Common causes: the server is unreachable, your session expired, or the request timed out. Check your network and try again.",
    "org.membersPage.orgPage.signInTitle": "Sign in to manage members",
    "org.membersPage.orgPage.selectOrgDescription":
      "Member access is managed within a single organization. Choose one from the switcher to continue.",
    "org.membersPage.orgPage.signInDescription":
      "Member access requires an Aquilla session. Sign in from the dashboard and come back to this page.",
    "org.membersPage.orgPage.pageDescriptionPrefix": "People in",
    "org.membersPage.orgPage.pageDescriptionSuffix":
      ". Org-level roles apply across every project; per-project access can be granted separately using Add to projects.",
    "org.membersPage.orgPage.addToProjectsTooltip":
      "Add someone to specific projects without granting org-wide access.",
    "org.membersPage.orgPage.addToProjectsButton": "Add to projects",
    "org.membersPage.orgPage.tabsAriaLabel": "Members views",
    "org.membersPage.orgPage.roster": "Member list",
    "org.membersPage.orgPage.matrixTab": "Matrix",
    "org.membersPage.orgPage.inviteSectionTitle": "Invite a teammate by email",
    "org.membersPage.orgPage.inviteSectionDescription":
      "Bring someone new into this organization. They don't need an Aquilla account yet — they'll be guided to create one when they accept.",
    "org.membersPage.orgPage.loadingMembers": "Loading members…",
    "org.membersPage.orgPage.rosterSectionDescription":
      "Org members and their org-wide role. Add by username, change a role, or remove someone.",
    "org.membersPage.orgPage.projectAccessTitle": "Project access",
    "org.membersPage.orgPage.projectAccessDescription": "Expand a member to see their per-project roles.",
    "org.membersPage.orgPage.matrixHint":
      "Every member × every project you can see, at a glance. Click a cell to change a role; hover a " +
      "row to load its language lane scopes.",
    "org.membersPage.orgPage.pendingInvitesDescription":
      "Share-link invitations that haven't been redeemed yet. Revoke to cancel.",
    "org.membersPage.orgPage.invitedByLabel": "by {username}",
    "org.membersPage.orgPage.unknownInviter": "unknown",
    "org.membersPage.orgPage.expiresInDays": plural({
      one: "expires in {count} day",
      other: "expires in {count} days",
    }),
    "org.membersPage.orgPage.expiresInHours": plural({
      one: "expires in {count} hour",
      other: "expires in {count} hours",
    }),
    "org.membersPage.orgPage.expiresInMinutes": plural({
      one: "expires in {count} minute",
      other: "expires in {count} minutes",
    }),
    "org.membersPage.orgPage.expired": "expired",
    "org.membersPage.orgPage.noExpiry": "no expiry",
    "org.membersPage.orgPage.expiresRelativePrefix": "expires {relative}",
    "org.membersPage.orgPage.revokeInviteTooltip": "Revoke invitation",
    "org.membersPage.orgPage.revokeInviteAriaLabel": "Revoke invitation to {project}",
    "org.membersPage.orgPage.targetedInviteTooltip":
      "Targeted invite: sign-up form will be prefilled with this email",
    // "open link" connector → projectSettings.share.openLinkConnector (identical text)
    "org.membersPage.orgPage.openLinkTooltip": "Open link: anyone with the link can join",
    "org.membersPage.orgPage.orgOwnerHint": "Org owner",

    // -- Shared: DataTableRowActionsButton accessible name, the "Actions for
    // X" phrasing (distinct from the "More actions for X" phrasing
    // org.orgProjectsDataTable.moreActionsAriaLabel uses for a different set
    // of tables) — reused verbatim by OrgMembersTable, TeamDetail (member AND
    // project rows), and OverviewLaneTable so the four never drift. --
    "org.rowActionsAriaLabel": "Actions for {name}",

    // -- OrgMembersTable: org roster table and member-management dialogs --
    "org.membersPage.orgTable.addMemberTitle": "Add a member",
    "org.membersPage.orgTable.addMethodAriaLabel": "Add member method",
    "org.membersPage.orgTable.addMembersTab": "Add members",
    "org.membersPage.orgTable.inviteByEmailTab": "Invite by email",
    "org.membersPage.orgTable.noMembersTitle": "No members in this org yet.",
    "org.membersPage.orgTable.noSearchMatch": "No members match this search.",
    "org.membersPage.orgTable.removeFromOrg": "Remove from org",
    "org.membersPage.orgTable.copyEmailAriaLabel": "Copy {email}",
    "org.membersPage.orgTable.projectAccessAriaLabel": "Project access for {username}",
    "org.membersPage.orgTable.removeOwnersOnlyAriaLabel": "Remove {username} — owners only",
    "org.membersPage.orgTable.removeRequiresOwner":
      "Only org owners can remove members from the organization. Ask an owner to remove someone.",
    "org.membersPage.orgTable.emailCopied": "Email copied to clipboard",
    "org.membersPage.orgTable.noMembersOwnerHint":
      "Add people by username, or invite someone by email.",
    "org.membersPage.orgTable.noMembersHint": "An org owner can add members to this organization.",
    "org.memberAdd.failed": "Could not add — please try again.",
    "org.memberAdd.failedPeople": plural({
      one: "Couldn't add {count} person: {people}.",
      other: "Couldn't add {count} people: {people}.",
    }),

    // -- Org settings: consolidated security and permission-floor controls --
    "org.settingsSecurity.groupLabel": "Permissions",
    "org.settingsSecurity.groupDescription":
      "Who can export deliverables, claim work, and manage terminology.",

    // -- ProjectsList: org-wide "all projects" list --
    "org.projectsList.signedOutTitle": "Sign in to see your projects",
    "org.projectsList.loadingLabel": "Loading projects",

    // -- OrgProjectsDataTable: org projects data table --
    "org.orgProjectsDataTable.pmColumn": "PM",
    "org.orgProjectsDataTable.updatedColumn": "Updated",
    "org.orgProjectsDataTable.actionsColumnSrOnly": "Project actions",
    "org.orgProjectsDataTable.moreActionsAriaLabel": "More actions for {name}",

    // -- OverviewLaneTable: per-project lane table on the project overview --
    "org.overviewLaneTable.peopleColumn": "People",
    "org.overviewLaneTable.lastActivityColumn": "Last activity",
    "org.overviewLaneTable.actionsColumn": "Actions",
    "org.overviewLaneTable.noActivityYet": "No activity yet",
    "org.overviewLaneTable.openAction": "Open",
    "org.overviewLaneTable.staffAction": "Staff…",
    "org.overviewLaneTable.addLanguageAction": "Add language lane",
    "org.overviewLaneTable.manageLanguagesAction": "Manage language lanes",
    "org.overviewLaneTable.archivedGroup": "Archived ({count})",
    "org.overviewLaneTable.archivedBadge": "Archived",

    // -- ProjectLaneSubRows: expanded per-lane detail for an OrgHome project row --
    "org.projectLaneSubRows.noActivity": "No activity",

    // -- ArchivedProjects --
    "org.archivedProjects.selectOrgDescription":
      "Archived projects are managed within a single organization.",
    "org.archivedProjects.emptyTitle": "No archived projects.",
    "org.archivedProjects.loadingLabel": "Loading archived projects",

    // -- SharedProjectsPage: dedicated "shared with you" home --
    "org.sharedProjectsPage.scopedDescription": "Projects in {org} shared with you.",
    "org.sharedProjectsPage.unscopedDescription":
      "Projects shared with you from organizations you’re not a member of, gathered in one place.",
    "org.sharedProjectsPage.emptyUnscopedTitle": "Nothing shared with you yet.",
    "org.sharedProjectsPage.emptyDescription":
      "When someone invites you to a project in another organization, it shows up here.",

    // -- AssignWork: manager assign-a-scope-to-a-member affordance --
    // AQU-511/AQU-832 dedupe: title/submit/selectMemberPlaceholder/deadlineLabel/
    // youSuffix/the two error sentences/chaptersLabel all re-minted an existing
    // dialog.assign.* or editor.milestone.vocab.* key — call sites now reuse
    // those directly instead of duplicating them here.
    "org.assignWork.assignButtonLabel": "Assign…",
    "org.assignWork.chooseAssignee": "Choose an assignee.",
    "org.assignWork.chooseFile": "Choose a file.",
    "org.assignWork.chooseLane": "Choose the language lane this work is for.",
    "org.assignWork.assigneeLabel": "Assignee",
    "org.assignWork.bookLabel": "Book",
    "org.assignWork.wholeBookNoChapters": "Whole book — this file has no chapters to narrow to.",
    "org.assignWork.wholeBookNoneChecked": "Whole book (none checked)",
    "org.assignWork.chaptersSelectedCount": plural({
      one: "{count} chapter selected",
      other: "{count} chapters selected",
    }),
    "org.assignWork.clearAllChapters": "Clear all",
    "org.assignWork.selfAssignNote": "Self-assignment is on — you can claim this work for yourself.",
    // AQU-1994: the lane field offers only lanes someone on the project is on.
    // When that is none, there is nothing truthful to offer.
    "org.assignWork.noStaffedLanes":
      "No one on this project is on any of its language lanes yet, so there is no language lane to " +
      "assign work in. Staff someone on a language lane first.",
    // AQU-1308: the assignee picker must never render an empty "Select
    // member…" when the roster fetch failed — say which failure it was.
    "org.assignWork.rosterHiddenError":
      "Your organization restricts who can see this project's member list, so there is no one to pick. Ask an owner or maintainer for access.",
    "org.assignWork.rosterLoadError":
      "Couldn’t load this project’s members, so the assignee list is empty. Close the panel and try again.",

    // -- AssignedToMe: assignee's open-assignments inbox --
    "org.assignedToMe.selectOrgDescription": "Assignments are scoped to a single organization.",
    "org.assignedToMe.emptyTitle": "You have no open assignments.",
    "org.assignedToMe.loadingLabel": "Loading assignments",
    "org.assignedToMe.cellsProgress": "{done}/{total} cells · {pct}%",
    "org.assignedToMe.cellsProgressHint": "{done} of the {total} cells in this assignment are done. The count covers only this assignment, not the whole file.",

    // -- SectionVisibilityBadge: "who can see this section" affordance --
    "org.sectionVisibilityBadge.floorEveryone": "Everyone can see this",
    "org.sectionVisibilityBadge.floorContributor": "Contributors & up can see this",
    "org.sectionVisibilityBadge.floorProjectLead": "Project Leads & up can see this",
    "org.sectionVisibilityBadge.floorMaintainer": "Only maintainers & owners can see this",
    "org.sectionVisibilityBadge.floorOwner": "Only owners can see this",
    "org.sectionVisibilityBadge.rolePickerEveryone": "Everyone with access",
    "org.sectionVisibilityBadge.rolePickerContributor": "Contributors and up",
    "org.sectionVisibilityBadge.rolePickerProjectLead": "Project Leads and up",
    "org.sectionVisibilityBadge.rolePickerMaintainer": "Maintainers and owners",
    "org.sectionVisibilityBadge.rolePickerOwner": "Owners only",
    "org.sectionVisibilityBadge.changeVisibilityAriaLabel": "{label}. Change section visibility",
    "org.sectionVisibilityBadge.whoCanSeeLabel": "Who can see this section",
    "org.sectionVisibilityBadge.whyOptionsOffAriaLabel": "Why some options are unavailable",
    // AQU-1771: on a project's Team / Members badge, where the shown setting
    // comes from — the organization, or this project's own stricter choice.
    "org.sectionVisibilityBadge.originOrg": "Org default",
    "org.sectionVisibilityBadge.originProject": "Stricter for this project",
    "org.sectionVisibilityBadge.orgDefaultOption": "{label} (org default)",
    "org.sectionVisibilityBadge.followOrgOption": "Follow the org ({label})",
    // AQU-1771: the same, said under the picker in the badge's popover.
    "org.sectionVisibilityBadge.originOrgLine": "Follows your org's setting.",
    "org.sectionVisibilityBadge.originProjectLine": "Stricter than your org ({label}).",
    "org.sectionVisibilityBadge.originUndoHint": "Pick “{option}” to undo.",

    // -- WorkloadRollup: org Overview team-workload manager rollup --
    "org.workloadRollup.title": "Team workload",
    "org.workloadRollup.removeTooltip": "Remove this assignment",
    "org.workloadRollup.removeAriaLabel": "Remove assignment: {scope} ({user})",
    "org.workloadRollup.removeConfirmAriaLabel": "Confirm removing assignment: {scope} ({user})",
    "org.workloadRollup.removeCancelAriaLabel": "Cancel removing assignment: {scope} ({user})",
    "org.workloadRollup.unknownUser": "User {id}",
    // AQU-2294: the date line under an assignment row's scope label.
    "org.workloadRollup.assignedLabel": "Assigned",
    "org.workloadRollup.assignedDate": "Assigned {date}",
    "org.workloadRollup.removeErrorGeneric":
      "Can't remove this assignment — it has no matching cells.",

    // -- UsageRollup: org Overview per-member usage manager rollup --
    "org.usageRollup.title": "Team usage",
    "org.usageRollup.audioSecondsOnly": "{seconds} s audio",
    "org.usageRollup.audioMinutesSeconds": "{minutes} min {seconds} s audio",
    "org.usageRollup.audioMinutesOnly": "{minutes} min audio",
    "org.usageRollup.aiRequestCount": plural({ one: "{count} AI request", other: "{count} AI requests" }),

    // -- AccessModelLegend: collapsible legend explaining the four grant paths --
    "org.accessModelLegend.heading": "Access model legend",
    "org.accessModelLegend.badgeColumn": "Badge",
    "org.accessModelLegend.pathColumn": "Grant path",
    "org.accessModelLegend.meaningColumn": "Meaning",
    "org.accessModelLegend.maxWinsHeading": "Effective role: highest role wins",
    "org.accessModelLegend.maxWinsDescription":
      "A person's effective role on a project is the highest role they hold across all contributing paths. Adding a lower grant never reduces access. To remove someone, all contributing grant paths must be cleared.",
    "org.accessModelLegend.direct.label": "Direct",
    "org.accessModelLegend.direct.description":
      "A role granted explicitly to this person on this project only. The most specific path — adding or removing it affects only this project.",
    "org.accessModelLegend.viaGroup.label": "Via team",
    "org.accessModelLegend.viaGroup.description":
      "A role inherited because a team this person belongs to has access to this project. Edit the team's membership to change or remove this grant.",
    "org.accessModelLegend.orgWide.label": "Org-wide",
    "org.accessModelLegend.orgWide.description":
      "A Maintainer or Owner org role that applies to every project in this org. Contributor and below do not get project access from org membership — add them to a project or team instead.",
    "org.accessModelLegend.creator.label": "Creator",
    "org.accessModelLegend.creator.description":
      "Owner role is permanent until project ownership is transferred. Manage it in Project settings " +
      "→ Members.",

    // -- JoinOrgPage: org-invite landing page (/join-org/:token) --
    "org.joinOrgPage.organizationLine": "Organization: {name}",
    "org.joinOrgPage.unnamedOrgFallback": "Unnamed organization",
    // "Loading invitation details…" → auth.join.loadingDetails (identical text)
    "org.joinOrgPage.unavailableTitle": "Invitation unavailable",
    "org.joinOrgPage.unavailableDescription":
      "This invitation is invalid or no longer available. Ask the person who invited you for a new link.",
    "org.joinOrgPage.previewErrorTitle": "Couldn't check invitation",
    "org.joinOrgPage.previewErrorDescription":
      "We couldn't load the invitation details. Check your connection and try again.",
    // "Invalid invite link" → auth.join.invalidInviteLink (identical text)
    // "Go home" → error.notFound.goHome (identical text)
    "org.joinOrgPage.cantJoinTitle": "Can't join",
    "org.joinOrgPage.youreInTitle": "You're in",
    "org.joinOrgPage.joinedRedirect": "Joined {org}. Taking you there…",
    "org.joinOrgPage.fallbackOrgName": "the organization",
    // Role-line sentences below deliberately keep the source's lowercase
    // "you'll join as" (not auth.join.roleLineSingle's capitalized "You'll") —
    // this page always opens the clause mid-sentence-register, even with no
    // "Invited by" prefix, so the English text must not change to match; see
    // the duplicate-exceptions.ts entries for these two keys. The inviter
    // variants are byte-identical to auth.join.roleLineSingleInviter(Email)
    // (both open with "Invited by …", so the case question doesn't arise) —
    // call sites reuse those two directly instead of duplicating them here.
    "org.joinOrgPage.roleLine": "you'll join as {role}.",
    "org.joinOrgPage.roleLineEmail": "you'll join as {role} — invitation sent to {email}.",
    "org.joinOrgPage.joinTitle": "Join {orgName}",
    "org.joinOrgPage.joinTitleNoName": "Join organization",
    "org.joinOrgPage.joining": "Joining…",
    "org.joinOrgPage.logInPrompt": "Log in to accept your invitation.",
    "org.joinOrgPage.signUpPrompt": "Create an account to accept your invitation.",
    "org.joinOrgPage.switchToSignUp": "Need an account? Sign up",
    "org.joinOrgPage.switchToLogIn": "Already have an account? Log in",
    "org.joinOrgPage.wrongAccount":
      "This invite was sent to a different email address. Log in with the invited account.",
    "org.joinOrgPage.expiredOrUsed":
      "This invite link has expired or was already used. Ask the org owner for a fresh one.",
    "org.joinOrgPage.invalidLink": "This invite link is invalid. Ask the org owner for a fresh one.",
    "org.joinOrgPage.joinFailed": "Couldn't join the organization. Please try again.",

    // -- MemberAccessDrillDown: per-member project-access breakdown panel --
    "org.memberAccessDrillDown.heading": "Project access breakdown",
    // "Close" → common.close (identical text)
    "org.memberAccessDrillDown.loadingAccess": "Loading access…",
    "org.memberAccessDrillDown.orgLevelBaseline": "Org-level baseline",
    "org.memberAccessDrillDown.projectsAccessibleCount": plural({
      one: "{count} project accessible",
      other: "{count} projects accessible",
    }),
    "org.memberAccessDrillDown.noAccessEmptyTitle": "{username} has no access to any project in this org.",
    "org.memberAccessDrillDown.pathDirect": "direct · {role}",
    "org.memberAccessDrillDown.pathGroup": "team \"{group}\" · {role}",
    "org.memberAccessDrillDown.pathOrgLevel": "org-level · {role}",

    // -- MemberLaneScopeEditor: freeform lane/file scope editor popover (matrix) --
    "org.memberLaneScopeEditor.editScopesAriaLabel":
      "Edit {username}'s language lane scopes on this project",
    "org.memberLaneScopeEditor.scopesHeading": "{username}'s scopes",
    "org.memberLaneScopeEditor.languagesLegend": "Language lanes they can work in",
    "org.memberLaneScopeEditor.mainLanguageFallback": "Main language",
    "org.memberLaneScopeEditor.unknownLane": "{lane} (not a language lane in this project)",
    "org.memberLaneScopeEditor.laneCodePlaceholder": "Language lane code (e.g. es)",
    "org.memberLaneScopeEditor.newLaneCodeAriaLabel": "New language lane code",
    // "Add" → common.add (identical text)
    "org.memberLaneScopeEditor.saveScopesButton": "Save scopes",
    // AQU-1783: the read wall decides from lane GRANTS, not from these scopes,
    // so the inspector reports the grants rather than claiming "full access".
    "org.memberLaneScopeEditor.grantsLegend": "Language lanes they can read",
    "org.memberLaneScopeEditor.laneNoAccess": "no access",
    // AQU-2355: "unscoped" described the retired "every lane, forever" meaning.
    "org.memberLaneScopeEditor.laneGapWarning":
      "This member has no grant on some language lanes. The language lanes marked " +
      "“no access” read as empty for them.",
    "org.memberLaneScopeEditor.grantAllButton": "Grant all current language lanes",
    "org.memberLaneScopeEditor.grantAllHint": "Takes effect for them within 15 minutes, or on their next sign-in.",
    "org.memberLaneScopeEditor.visibleByRole":
      "Every language lane is visible to this member through their role.",

    // -- MemberMultiAddRow: shared staged-multi-add affordance (AQU-734) --
    "org.memberMultiAddRow.peopleToAddAriaLabel": "People to add",
    // "Role" aria-label → common.roleLabel (identical text)

    // -- MembersMatrixCellEditor: inline per-cell role editor in the members × projects matrix --
    "org.membersMatrixCellEditor.alsoHasAccessAriaLabel": "Also has access via other paths",
    "org.membersMatrixCellEditor.alsoHasAccessVia": "Also has access via:",
    // "Saving…" → common.saving (identical text)
    "org.membersMatrixCellEditor.removeFromProject": "Remove from project",
    "org.membersMatrixCellEditor.creatorGrantHeading": "Creator grant",
    "org.membersMatrixCellEditor.creatorGrantDescription":
      "This person created the project. Their Owner role is permanent until project ownership is transferred. The effective role here is Owner (highest role wins). Manage it in Project settings → Members.",
    "org.membersMatrixCellEditor.viaGroupHeading": "Effective role: via team (highest role wins)",
    "org.membersMatrixCellEditor.viaGroupDescription":
      "This role comes from a team attached to this project. Edit the team's membership to change or remove this grant. To override for this project only, add a direct grant below.",
    "org.membersMatrixCellEditor.orgWideHeading": "Effective role: org-wide (highest role wins)",
    "org.membersMatrixCellEditor.orgWideDescription":
      "This Maintainer or Owner org role applies to every project. A direct project grant added here will supersede the org-wide grant for this project only (the highest role still wins — only a higher direct role changes the effective role).",
    "org.membersMatrixCellEditor.addToProjectAriaLabel": "Add {username} to project",
    // "Add {username}" popover title → workspace.typeahead.addUser (identical text)
    "org.membersMatrixCellEditor.editRoleAriaLabel": "Edit {username}'s role on this project",
    "org.membersMatrixCellEditor.editPopoverTitle": "Edit {username}",

    // -- MembersMatrixView: members × projects scan view with inline cell editing --
    "org.membersMatrixView.buildingMatrix": "Building portfolio matrix…",
    "org.membersMatrixView.memberColumnHeader": "Member",
    "org.membersMatrixView.howAccessResolvedAriaLabel": "How access is resolved",
    "org.membersMatrixView.accessResolutionExplanation":
      "Every member's access is the highest role they hold across up to four paths: a direct project grant, any team attached to this project, a Maintainer or Owner org role, or creator status. Adding a lower grant never reduces access — to remove someone, all contributing paths must be cleared.",
    "org.membersMatrixView.soleOwnerWarning": "Sole Owner: losing this person locks the project",
    "org.membersMatrixView.orgInheritedTooltip":
      "Access on every project comes from a Maintainer or Owner org role; no per-project overrides.",

    // -- MembersPanel: shared roster list (per-project and org membership) --
    // "via org" badge → org.membersPage.sourceViaOrg (identical text)
    "org.membersPanel.sourceViaGroup": "via team",
    // "creator" badge → org.memberAccessPanel.creatorGrantLabel (identical text)
    // "Change role" aria-label → org.membersPage.changeRoleAria (identical text)
    // AQU-2054: a project lead can be limited to lanes, and can grant only
    // the lanes they hold. Someone who already has every lane stays read-only
    // for that caller, because changing them would remove other languages.
    "org.membersPanel.lanesLegend": "Language lanes",
    "org.membersPanel.laneCheckboxAriaLabel": "Language lane {lane}",
    // "Files" fieldset legend → nav.dock.filesTab (identical text)
    // File checkbox aria-label → comments.scope.file (identical "File {file}" text)

    // -- MultiProjectInviteDialog: unified add-to-projects dialog (AQU-322) --
    // "Add to projects" dialog title AND button → org.membersPage.orgPage.addToProjectsButton (identical text)
    "org.multiProjectInviteDialog.recipientLabel": "Recipient",
    "org.multiProjectInviteDialog.emailModeHint":
      "They'll receive one email per selected project with a single-use invite link.",
    "org.multiProjectInviteDialog.projectsFieldLabel": "Projects",
    // AQU-1150: filter box above the project checklist.
    "org.multiProjectInviteDialog.searchPlaceholder": "Search projects…",
    "org.multiProjectInviteDialog.searchProjectsAriaLabel": "Search projects",
    // "No projects match your search." → org.orgProjectsDataTable.noSearchMatch (identical text)
    "org.multiProjectInviteDialog.selectProjectAriaLabel": "Select {name}",
    "org.multiProjectInviteDialog.noProjectsAvailable":
      "No projects available — create one first or check back when sync completes.",
    "org.multiProjectInviteDialog.projectsSelectedCount": plural({
      one: "{count} project selected",
      other: "{count} projects selected",
    }),
    "org.multiProjectInviteDialog.rolesSuffix": " — roles: {roles}",
    "org.multiProjectInviteDialog.sendInvitesButton": "Send invites",
    // AQU-1149: page-level confirmation. The in-dialog "added"/"invited" row
    // badges stay; these outlive the dialog so the outcome survives closing it.
    "org.multiProjectInviteDialog.addedToast": plural({
      one: "Added {username} to {count} project",
      other: "Added {username} to {count} projects",
    }),
    "org.multiProjectInviteDialog.invitedToast": plural({
      one: "Invite sent to {email} for {count} project",
      other: "Invites sent to {email} for {count} projects",
    }),

    // -- RemoveOrgMemberDialog: confirm-and-optionally-cascade org removal --
    "org.removeOrgMemberDialog.title": "Remove {username} from {orgName}?",
    "org.removeOrgMemberDialog.warningBody":
      "{username} will lose org-wide access. They will still keep access to any projects they were added to individually unless you also remove them below.",
    "org.removeOrgMemberDialog.loadingProjects": "Loading projects…",
    "org.removeOrgMemberDialog.noDirectMemberships": "No direct project memberships in this org.",
    // "Cancel" → common.cancel (identical text)

    // -- StaffLanePopover: one-gesture staffing control (AQU-538 §3.4) --
    "org.staffLanePopover.staffLaneHeading": "Staff {lane}",
    // AQU-2048: {member} names both groups the search actually covers. Someone
    // in neither is still a project invite (searchScopeNote + inviteToProjectLink).
    "org.staffLanePopover.orgMemberPhrase": "org member or someone already invited",
    "org.staffLanePopover.addOrgMemberDescription":
      "Add an {member} to this project, scoped to this language lane.",
    "org.staffLanePopover.searchPlaceholder": "Search org members and project invitees",
    // AQU-731: the four ways the org roster comes back unusable, each named
    // rather than collapsed into "no one in your organization yet".
    "org.staffLanePopover.rosterLoading": "Loading your organization…",
    "org.staffLanePopover.rosterNoOrg":
      "No organization is selected, so there is no member list to search. Invite the person to the " +
      "project instead.",
    "org.staffLanePopover.rosterHidden":
      "Your organization hides its member list. Invite the person to the project instead.",
    "org.staffLanePopover.rosterNoAccess":
      "You can staff this language lane, but you can’t see this organization’s member list. Invite " +
      "the person to the project instead.",
    // Same two blocks, but only when people already on the project are listed
    // under the note. "Invite instead" would be false there — those people
    // are the list. Anyone in neither group still uses the footer invite.
    "org.staffLanePopover.rosterHiddenWithInvitees":
      "Your organization hides its member list. People already on this project are listed below.",
    "org.staffLanePopover.rosterNoAccessWithInvitees":
      "You can staff this language lane, but you can’t see this organization’s member list. People " +
      "already on this project are listed below.",
    "org.staffLanePopover.rosterLoadFailed": "Couldn’t load your organization’s members.",
    "org.staffLanePopover.rosterEmpty": "No one in your organization yet.",
    "org.staffLanePopover.rosterNoMatch": "No org members or project invitees match.",
    "org.staffLanePopover.searchScopeNote":
      "Searches org members and people already invited to this project. Adding someone who is neither?",
    "org.staffLanePopover.inviteToProjectLink": "Invite them to the project",
    // "Change" → org.projectOverview.change (identical text)
    // "Role" aria-label → common.roleLabel (identical text)
    // AQU-1998: the popover's unstaff half — who is on this lane now, and the
    // guard that refuses the last one. "Remove" itself reuses
    // org.membersPage.remove (identical text).
    "org.staffLanePopover.staffedHeading": "On this language lane",
    "org.staffLanePopover.staffedEmpty": "No one is staffed on this language lane yet.",
    "org.staffLanePopover.removeFromLaneAriaLabel": "Remove {name} from {lane}",
    "org.staffLanePopover.lastLaneNote":
      "This is {name}’s only language lane. Taking it away here would leave them with no language " +
      "lane limit at all — which the project reads as every language lane, not none — so it would " +
      "widen their access instead of narrowing it. To take {name} off the project, go to:",
    "org.staffLanePopover.teamMembersLink": "Project settings → Members",
    "org.staffLanePopover.lastLaneRefused":
      "This is now their only language lane. Removing it would leave them with no language lane " +
      "limit at all — which means every language lane, not none — so nothing was saved.",
    // AQU-1999: the decided answer for the two cases AQU-1998 left open — the
    // last lane stays blocked (the note above), and open assignments in the
    // lane are closed with the removal, after a confirmation that says how
    // many. A lane the person holds no open assignment in is removed in one
    // press, with no extra step.
    "org.staffLanePopover.removeClosesAssignments": plural({
      one:
        "{name} has {count} open assignment in {lane}. Removing them from this language lane closes " +
        "it. Work they have already finished stays as it is.",
      other:
        "{name} has {count} open assignments in {lane}. Removing them from this language lane closes " +
        "them. Work they have already finished stays as it is.",
    }),
    "org.staffLanePopover.removeClosesAssignmentsConfirm": "Remove and close",
    "org.staffLanePopover.assignmentCheckFailed":
      "Couldn’t check what {name} has open in this language lane, so nothing was removed. Try again.",
    "org.staffLanePopover.addToLaneButton": "Add to {lane}",
    // AQU-2027: picking someone who is maintainer or above. The server refuses
    // to lane-limit them, because they see every language already.
    "org.staffLanePopover.alreadySeesEveryLanguage":
      "{name} is a Maintainer or above on this project, so they already see every language lane. No " +
      "language lane limit is needed.",

    // AQU-1030: one sentence for the grant the form will make, shared by every
    // add/invite submit. {scope} is one of the scope.* phrases below.
    "org.grantScope.sentence.person": "{name} will join as {role} {scope}",
    // AQU-2027: the person is already on the project at this role and keeps it.
    "org.grantScope.sentence.personStays": "{name} remains {role} {scope}",
    "org.grantScope.sentence.people": "{names} will join as {role} {scope}",
    "org.grantScope.sentence.link": "Anyone with this link will join as {role} {scope}",
    "org.grantScope.sentence.unset": "They will join as {role} {scope}",
    "org.grantScope.scope.organization": "of the whole organization — every project",
    // AQU-2289: an org role below Maintainer opens no project (AQU-1107).
    "org.grantScope.scope.organizationOnly": "of the organization — no projects until added to one",
    "org.grantScope.scope.projectAllLanes": "on {project} — every language lane",
    "org.grantScope.scope.projectNoLanes": "on {project} — no language lanes",
    "org.grantScope.scope.project": "on {project}",
    "org.grantScope.scope.laneOnly": "on {project}, {lane} language lane only",
    "org.grantScope.scope.lanesOnly": "on {project}, {lanes} language lanes only",
    "org.grantScope.echo.organization": "every project",
    "org.grantScope.echo.organizationOnly": "organization only",
    "org.grantScope.echo.allLanes": "every language lane",
    "org.grantScope.echo.noLanes": "no language lanes",
    "org.grantScope.echo.laneOnly": "{lane} language lane only",
    "org.grantScope.echo.lanesOnly": "{lanes} language lanes only",
    "org.grantScope.button": "{action} — {scope}",
    "org.grantScope.thisProject": "this project",

    // -- ArchivedProjects: org-level archived-projects / recently-deleted-files admin page --
    // "Project" header → common.project (identical text)
    // "Archived" header + tooltip label → org.orgSidebar.archived (identical text)
    // "Files" header → nav.dock.filesTab (identical text)
    // "Actions" sr-only header (both tables) → org.overviewLaneTable.actionsColumn (identical text)
    // "File" header → common.file (identical text)
    "org.archivedProjects.deletedColumnLabel": "Deleted",
    "org.archivedProjects.viewsAriaLabel": "Archived views",
    // "Projects" tab → nav.projects (identical text)
    // "Recently deleted" tab → nav.sidebarSection.trash (identical text)
    // "Select an organization" → org.teamsList.selectOrgTitle (identical text)
    // "Restore" menu item (both tables) → common.restore (identical text)
    "org.archivedProjects.emptyDescription":
      "When you archive a project, it shows up here until you restore it.",
    "org.archivedProjects.noSearchMatch": "No archived projects match your search.",
    // "Clear" → common.clear (identical text)
    "org.archivedProjects.loadingDeletedFilesLabel": "Loading recently deleted files",
    // "No recently deleted files." → workspace.trash.empty. Both this table's
    // empty state and the project trash dialog say the same thing about the same
    // kind of list; the scopes differ (org-wide vs one project) but the sentence
    // does not, so a translator is asked for it once.
    "org.archivedProjects.noDeletedFilesDescription":
      "When you delete a file from a project, it shows up here until you restore it.",
    "org.archivedProjects.noDeletedFilesSearchMatch": "No deleted files match your search.",
    "org.archivedProjects.filesDescription":
      "Files deleted from projects in this organization. Restore one to put it back in its project.",
    "org.archivedProjects.projectsDescription":
      "Projects you've archived. Restore one to bring it back to the active list.",
    "org.archivedProjects.restoreFileForbidden": "Only project leads and above can restore a file.",
    "org.archivedProjects.restoreFileFailed": "Couldn't restore that file.",

    // -- AssignedToMe: assignee's open-assignments inbox table --
    "org.assignedToMe.assignmentColumnLabel": "Assignment",
    // "File" header → common.file (identical text)
    // "Project" header → common.project (identical text)
    // "Progress" header → fileDetails.progress (identical text)
    "org.assignedToMe.dueColumnLabel": "Due",
    // "Assigned to me" page title → editor.navTitle.assignedToMe (identical text)
    "org.assignedToMe.pageDescription":
      "Open work assigned to you across this organization's projects.",
    // "Select an organization" → org.teamsList.selectOrgTitle (identical text)
    "org.assignedToMe.noOpenAssignmentsDescription":
      "When a manager assigns you a book or chapter, it will show up here.",
    "org.assignedToMe.noAssignmentsMatchFilters": "No assignments match your filters",
    "org.assignedToMe.noAssignmentsMatchSearch": "No assignments match your search.",
    // "Clear" → common.clear (identical text)

    // -- MemberActivityPanel: per-member recent-activity + file-rollup panel --
    "org.memberActivityPanel.fileRollupSummary": "{cells} cells · {words} words · {timestamp}",

    // -- OrgHome: all-orgs dashboard call-site wiring (most strings here reuse
    // existing org.orgHome.* / common.* / nav.* keys already defined above —
    // see the call site for the full mapping). Only genuinely new strings: --
    "org.orgHome.pendingInvitations.description":
      "Invites sent to your email that you have not accepted yet.",
    "org.orgHome.projectsPanel.sectionDescription":
      "Projects across organizations you belong to, plus any shared with you.",
    // Distinct from org.orgHome.noProjectsYet ("No projects yet.", with a
    // period) — this is the DataTable's own inline empty-state title, which
    // the source renders without one.
    "org.orgHome.projectsPanel.emptyTitle": "No projects yet",
    "org.orgHome.organizationsPanel.sectionDescription": "Organizations you belong to across Aquilla.",
    // Distinct from org.orgHome.organizationsPanel.noOrganizationsYet ("No
    // organizations yet.", with a period) — this is the DataTable's own
    // empty-state title, which the source renders without one.
    "org.orgHome.organizationsPanel.emptyTitle": "No organizations yet",
    // Distinct from org.orgHome.organizationsPanel.noMatchingOrganizations
    // ("No matching organizations.", with a period) — same split as above.
    "org.orgHome.organizationsPanel.searchEmptyTitle": "No matching organizations",

    // -- OrgOverview: single-org operator home (rollup tiles + recent projects) --
    "org.overview.loadingLabel": "Loading overview",
    "org.overview.needsAttentionHeading": "Needs attention",
    "org.overview.needsAttentionDescription":
      "Active projects that are overdue, due soon, or stalled.",
    "org.overview.allClearTitle": "All clear",
    "org.overview.allClearDescription":
      "No active project is overdue, due soon, or stalled right now.",
    "org.overview.projectsDescription": "Most recently updated first.",
    "org.overview.showMoreProjects": plural({
      one: "Show {count} more",
      other: "Show {count} more",
    }),
    "org.overview.emptyDescription": "Create a project to start translating.",

    // -- OrgProjectsDataTable: shared portfolio projects DataTable (page/embedded) --
    // "Project" header → common.project (identical text)
    // "Org" header → common.org (identical text)
    // "Language" header → org.orgHome.table.languageHeader (identical text)
    // "Translated" header → org.orgHome.table.translatedHeaderLabel (identical text)
    // "Validated" header → org.orgHome.table.validatedHeaderLabel (identical text)
    // "Audio" header → nav.lens.audio (identical text)
    // "Role" header → common.roleLabel (identical text)
    // "Unassigned" → org.projectOverview.unassigned (identical text)
    // "Status" header → org.orgHome.projectsPanel.statusLabel (identical text)
    // "Updated" header + tooltip label → org.orgProjectsDataTable.updatedColumn (identical text)
    // "Project actions" sr-only header → org.orgProjectsDataTable.actionsColumnSrOnly (identical text)
    // "Assign work" menu item → dialog.assign.title (identical text)
    // "Add member" menu item → org.teamDetail.addMemberButton (identical text)
    "org.orgProjectsDataTable.noSearchMatch": "No projects match your search.",
    // AQU-1097: the plan rollup. Never says "books" — a unit is a book, an
    // episode or a document depending on the project.
    "org.orgProjectsDataTable.unitsColumn": "Done",
    "org.orgProjectsDataTable.unitsDoneValue": "{done} of {total}",
    "org.orgProjectsDataTable.unitsDoneAria": "{done} of {total} units marked done",
    "org.orgProjectsDataTable.unitsOverdueTooltip": plural({
      one: "{count} unit is past its target date",
      other: "{count} units are past their target date",
    }),
    // "Clear" → common.clear (identical text)

    // -- OrgProjectsPage: single-org projects list page --
    // "Sign in to see your projects" → org.projectsList.signedOutTitle (identical text)
    // "Sign in" → auth.login.submitDefault (identical text)
    // "Loading projects" → org.projectsList.loadingLabel (identical text)
    // "Projects" page title → nav.projects (identical text)
    "org.orgProjectsPage.pageDescription":
      "Open a project to edit, or start a new translation workspace.",
    // AQU-1044: the toolbar's four narrowing dimensions (Status, PM, Role,
    // Updated) live in one combined "Sort by" menu (ProjectSortMenu), one
    // submenu per dimension. Reused keys:
    // "Sort by" trigger → org.orgHome.projectsPanel.sortByLabel (identical text)
    // "Status" submenu → org.orgHome.projectsPanel.statusLabel (identical text)
    // "PM" submenu → org.orgProjectsDataTable.pmColumn (identical text)
    // "Role" submenu → common.roleLabel (identical text)
    // "Updated" submenu → org.orgProjectsDataTable.updatedColumn (identical text)
    // Status options → org.orgHome.statusFilter.all/stalled/overdue,
    //   org.overview.needsAttentionHeading (same keys as ProjectStatusFilter)
    // AQU-1040: designated-PM options. The PM names themselves are usernames,
    // not strings.
    "org.orgProjectsPage.pmFilter.all": "All PMs",
    // AQU-1027: identity option pinned above the named PMs. PM designation
    // (projects.pm_user_id) is a different thing from the file assignments
    // behind "Assigned to me", so this is the only surface that exposes it.
    "org.orgProjectsPage.pmFilter.mine": "Managed by me",
    "org.orgProjectsPage.pmFilter.mineEmptyTitle": "You don’t manage any projects here.",
    // AQU-1042: viewer-role options. The role option labels come from
    // common.role.* (same keys as RoleLabel).
    "org.orgProjectsPage.roleFilter.all": "All roles",
    // AQU-1043: last-edit recency options. Fixed windows, not free-form
    // dates; "any time" is the default.
    // AQU-1070: toolbar toggle that folds soft-archived projects into the list,
    // greyed out, instead of sending the PM to the separate Archived page.
    "org.orgProjectsPage.showArchived": "Show archived",
    "org.orgProjectsPage.updatedFilter.any": "Updated any time",
    "org.orgProjectsPage.updatedFilter.lastDays": "Updated in last {days} days",
    // "Unassigned" PM option → org.projectOverview.unassigned (identical text)
    // "(you)" marker on the PM column's own row → editor.validation.you
    // Filtered-to-nothing empty title → org.orgHome.projectsPanel.noMatchingProjects
    // Zero-projects empty title → org.orgHome.projectsPanel.emptyTitle
    // Zero-projects empty description → org.overview.emptyDescription
    // Invite-a-teammate lives on Overview (OrgSetupChecklist), not this table.

    // -- OrgSwitcher: sidebar org-switcher combobox dropdown --
    // "Organizations" group label → org.orgHome.organizations (identical text)
    // "Couldn't load shared organizations" → org.switcher.couldNotLoadSharedOrganizations (identical text)
    // "Retry loading shared organizations" aria-label → org.switcher.retrySharedOrganizationsAriaLabel (identical text)
    // "Retry" → common.retry (identical text)
    "org.switcher.guestOrganizationsGroupLabel": "Guest organizations",
    // Role chip on guest-org rows in the switcher (not a ladder role).
    "org.switcher.guestRole": "Guest",
    // Tag on the caller's own personal workspace row (pinned first; replaces the Owner role).
    "org.switcher.personalWorkspace": "Personal",
    // AQU-2886: pinning an organization to the top of the switcher. The two
    // commands are a right-click menu item and the accessible name of the pin
    // control on the row; the group label heads the pinned section.
    "org.switcher.pinToTop": "Pin to top",
    "org.switcher.unpin": "Unpin",
    "org.switcher.pinnedGroupLabel": "Pinned",
    "org.switcher.pinAriaLabel": "Pin {org} to the top",
    "org.switcher.unpinAriaLabel": "Unpin {org}",
    // Platform-admin chip on viaPlatformAdmin rows → org.orgSidebar.admin (identical text)
    // "All projects" → org.switcher.allProjects (identical text)
    // "Retry loading organizations" aria-label → org.switcher.retryOrganizationsAriaLabel (identical text)
    // "Couldn't load organizations" → org.routeGate.errorTitle (identical text)
    // "Find an organization…" placeholder → org.switcher.searchPlaceholder (identical text)
    // "Find an organization" aria-label → org.switcher.searchAriaLabel (identical text)
    // "No organizations found." → org.switcher.noOrganizationsFound (identical text)
    // "Couldn't search organizations" → org.switcher.searchFailed (identical text)
    // "Create" → org.switcher.create (identical text)

    // -- OverviewLaneTable: per-project lane table (AQU-538 §3.3) --
    // "Actions" sr-only header → org.overviewLaneTable.actionsColumn (identical text)
    // "Staff {label}" sr-only trigger text → org.staffLanePopover.staffLaneHeading (identical text)
    // AQU-1998: the People cell is a button that opens the lane's Staff
    // popover. Named for what it shows rather than reusing the Staff heading —
    // the row's hidden popover anchor already carries that, and two buttons
    // with one name in a row tell a screen-reader user nothing apart.
    "org.overviewLaneTable.peopleCellAriaLabel": "People on {lane}",
    // AQU-2180: the card's subtitle is gone — no sibling card on the project
    // overview carries one, so its string went with it.

    // -- ProjectOverview: per-project overview page (most already i18n'd) --
    "org.projectOverview.chapterAbbrevLabel": "Ch {chapter}",
    // "Project settings" aria-label → editor.navTitle.projectSettings (identical text)
    "org.projectOverview.archiveDialogTitle": "Archive project",
    // AQU-2456: shown before any restore of an archived project. The confirm
    // button stays the primary Restore action — restoring makes the project
    // available again, so it is not a destructive (red) action.
    "org.restoreProject.dialogTitle": "Restore project",
    "org.restoreProject.dialogBody":
      "Everyone who had access to this project before will have access again.",
    "org.projectOverview.translationProgress": "Translation progress by language",
    "org.projectOverview.filterProgressByLanguageAriaLabel": "Filter progress by language lane",
    // ── AQU-1092…1098: the plan board ──────────────────────────────────
    // Copy is deliberately unit-agnostic. A planning unit is a Bible book in
    // one project, a dub episode in another, a document in a third — so
    // nothing here may say "books".
    "org.projectOverview.plan.heading": "Plan",
    "org.projectOverview.plan.laneMenuAria": "Language lane shown: {language}. Choose another.",
    "org.projectOverview.plan.regionAria": "Planning units, grouped by status",
    "org.projectOverview.plan.summaryDoneLabel": "of {total} done",
    "org.projectOverview.plan.summaryOverdueLabel": plural({ one: "overdue", other: "overdue" }),
    "org.projectOverview.plan.summaryInProgressLabel": plural({ one: "in progress", other: "in progress" }),
    // AQU-1278. Its own pill rather than a share of "in progress", because
    // this is the one bucket a manager can empty this week. Both plural forms
    // are identical for the same reason as its two siblings above: the count
    // is drawn as a bold numeral beside the phrase, never inside it.
    "org.projectOverview.plan.summaryNearlyCompleteLabel": plural({ one: "nearly complete", other: "nearly complete" }),
    // AQU-2088: shown in the plan's place on an archived project, whose
    // per-project reads the server refuses. It replaces a spinner that could
    // never resolve, so it has to say WHY there is nothing here.
    "org.projectOverview.archived.title": "This project is archived",
    "org.projectOverview.archived.bodyCanRestore":
      "Its plan and team are hidden while it is archived. Nothing has been deleted — choose Restore " +
      "above to bring it back.",
    "org.projectOverview.archived.bodyAskManager":
      "Its plan and team are hidden while it is archived. Nothing has been deleted — a maintainer " +
      "can restore it.",
    "org.projectOverview.plan.emptyTitle": "Nothing to plan yet",
    "org.projectOverview.plan.loading": "Loading the plan\u2026",
    "org.projectOverview.plan.saveFailed": "That change could not be saved, so it has been undone. Try again.",
    "org.projectOverview.plan.errorTitle": "The plan could not be loaded",
    "org.projectOverview.plan.error": "Something went wrong reading this project's plan. Nothing has been lost — try again.",
    "org.projectOverview.plan.importSource": "Import source",
    "org.projectOverview.plan.empty":
      "Import a source and its books, episodes or documents appear here as rows you can give target dates and mark done.",
    "org.projectOverview.plan.keyboardHint": "Arrow keys move between units \u00b7 Esc closes",
    "org.projectOverview.plan.cellCount": plural({ one: "{count} cell", other: "{count} cells" }),
    "org.projectOverview.plan.textBarsAria": "Text {translated}% translated, {validated}% validated",
    "org.projectOverview.plan.audioBarsAria": "Audio {recorded}% recorded, {validated}% validated",
    "org.projectOverview.plan.statusDone": "Done",
    "org.projectOverview.plan.statusOverdue": "Overdue",
    "org.projectOverview.plan.statusSoon": "Due soon",
    // AQU-1278. Fifteen characters, one over the ceiling the other statuses
    // carried. Sam's call was to keep the word and lift the ceiling to 16 for
    // the whole family rather than shorten this one — the six labels sit in
    // the same pill and are read against each other, so a translator sizing
    // one of them is sizing all six.
    "org.projectOverview.plan.statusNearlyComplete": "Nearly complete",
    "org.projectOverview.plan.statusInProgress": "In progress",
    "org.projectOverview.plan.statusNotStarted": "Not started",
    "org.projectOverview.plan.groupHintOverdue": "past target, not marked done",
    "org.projectOverview.plan.groupHintSoon": "target within a week",
    // The two numbers ARE the rule — `planNearlyCompleteThreshold` in
    // plan-status.ts is max(6% of the cells, 7). Nothing links the sentence to
    // the function, so a change to one is a change to both; the hint exists
    // because a group nobody can predict the membership of reads as a bug.
    "org.projectOverview.plan.groupHintInProgress": "active, comfortably ahead",
    "org.projectOverview.plan.groupHintNotStarted": "no content yet",
    "org.projectOverview.plan.groupHintDone": "marked complete by a manager",
    // The inspector docked beside the board.
    "org.projectOverview.plan.inspectorAria": "Details for {unit}",
    "org.projectOverview.plan.previousUnit": "Previous unit",
    "org.projectOverview.plan.openFile": "Open {fileName} in editor",
    "org.projectOverview.plan.nextUnit": "Next unit",
    "org.projectOverview.plan.targetDate": "Target date",
    "org.projectOverview.plan.noTarget": "No target",
    "org.projectOverview.plan.noTargetSet": "No target date set",
    "org.projectOverview.plan.targetMaintainerOnly": "Only maintainers can set target dates.",
    "org.projectOverview.plan.completion": "Completion",
    "org.projectOverview.plan.markDone": "Mark done",
    "org.projectOverview.plan.markDoneTooltip": "You can unmark this later.",
    "org.projectOverview.plan.markDoneAnyway": "Mark done anyway",
    "org.projectOverview.plan.unmarkDone": "Unmark",
    "org.projectOverview.plan.notMarkedDone": "Not marked done.",
    "org.projectOverview.plan.aMaintainer": "a maintainer",
    "org.projectOverview.plan.markedDoneBy": "Marked done {date} by {user}",
    // AQU-1494: a unit someone marked done that has work in it again — a
    // setting that counts more cells, a line added, an edit that un-validated
    // one. It stays done (that is a person's call); this says what came back.
    "org.projectOverview.plan.markedDoneWithWork": "Marked done \u00b7 {work}",
    // AQU-2498 (review, Nov 9): the same pause, naming the half that is short.
    "org.projectOverview.plan.doneShortText":
      "Text validated is at {validated}%. Marking done records your judgment, not the numbers — the bars stay visible beside the mark.",
    "org.projectOverview.plan.doneShortAudio":
      "Audio validated is at {validated}%. Marking done records your judgment, not the numbers — the bars stay visible beside the mark.",
    "org.projectOverview.plan.doneShortBoth":
      "Text validated is at {text}%, audio at {audio}%. Marking done records your judgment, not the numbers — the bars stay visible beside the mark.",
    "org.projectOverview.plan.progress": "Progress",
    "org.projectOverview.plan.lastActivity": "Last activity {when}.",
    "org.projectOverview.plan.noActivity": "No activity yet.",
    "org.projectOverview.plan.resizeInspector": "Resize the details panel",
    "org.projectOverview.plan.textBarLabel": "TXT",
    "org.projectOverview.plan.audioBarLabel": "AUD",
    "org.projectOverview.plan.noTargetShort": "—",
    "org.projectOverview.plan.daysLate": plural({ one: "{count} day late", other: "{count} days late" }),
    "org.projectOverview.plan.markedOn": "marked {date}",
    "org.projectOverview.plan.daysUntil": plural({ one: "in {count} day", other: "in {count} days" }),
    "org.projectOverview.plan.noTargetDate": "no target date",
    // ── AQU-1278: the shortfall line ───────────────────────────────────
    // What a unit still needs, on the row's second line and beside the
    // inspector's status pill. `planShortfallParts` picks at most two terms,
    // worst medium first, so these keys are always read as fragments and never
    // as a sentence. One key per medium because the count governs the noun,
    // and the join is a key of its own so a language that separates clauses
    // with a different mark — or with no spaces around it — can say so
    // instead of inheriting an English middot.
    "org.projectOverview.plan.shortfallTranslate": plural({ one: "{count} cell to translate", other: "{count} cells to translate" }),
    "org.projectOverview.plan.shortfallValidate": plural({ one: "{count} cell to validate", other: "{count} cells to validate" }),
    "org.projectOverview.plan.shortfallRecord": plural({ one: "{count} take to record", other: "{count} takes to record" }),
    // Never rendered today, and deliberately kept: `AUDIO_JUDGED_ON_RECORDED`
    // suppresses the audio-validate term because no client emits
    // `cell.audio.validate` yet (AQU-490 is the missing half), so the count is
    // zero on every project alive. The words exist so the flip is a constant,
    // not a copy round.
    "org.projectOverview.plan.shortfallAudioValidate": plural({ one: "{count} take to validate", other: "{count} takes to validate" }),
    // AQU-1278: the SHORT forms, used when two terms share one line. In full
    // they read "6 cells to translate \u00b7 8 cells to validate", which wraps in
    // the narrowest column on the board and takes the row's height with it —
    // and the second noun is the same word as the first, so the line spends
    // its width saying "cells" twice. The noun survives in the single-term
    // case, where there is room and no context to borrow from.
    "org.projectOverview.plan.shortfallTranslateBrief": plural({ one: "{count} to translate", other: "{count} to translate" }),
    "org.projectOverview.plan.shortfallValidateBrief": plural({ one: "{count} to validate", other: "{count} to validate" }),
    "org.projectOverview.plan.shortfallRecordBrief": plural({ one: "{count} to record", other: "{count} to record" }),
    // Keeps its noun where the other brief forms drop theirs: with both nouns
    // gone, "6 to validate · 8 to validate" would name one thing twice. Sam's
    // word for this is "validated", never "sign off" (2026-09-17).
    "org.projectOverview.plan.shortfallAudioValidateBrief": plural({ one: "{count} take to validate", other: "{count} takes to validate" }),
    "org.projectOverview.plan.shortfallPair": "{first} \u00b7 {second}",
    // A unit with nothing outstanding that nobody has marked done: it stays in
    // Overdue where its blown date belongs, and this line is how the row
    // admits the work itself is finished. Without it that row looks identical
    // to one with three hundred cells to go.
    "org.projectOverview.plan.nothingLeft": "Nothing left",
    // AQU-1278: the second line under that one, on a unit with NO target date.
    // It used to read "no target date", which is true and useless — the reader
    // is looking at a finished book and wants to know why it is not in Done.
    "org.projectOverview.plan.nothingLeftUndone": "not marked done",
    // AQU-1278: prefixes a row's second line when the unit's assignments have
    // been read and there are none. Only ever shown for a unit whose
    // assignments ARE known, so it says "nobody", never "nobody yet loaded".
    "org.projectOverview.plan.unassignedRow": "unassigned",
    // Where the outstanding cells actually are. The plural agrees with how
    // many chapters are in the list, which the caller passes alongside — it is
    // not in the string, the same arrangement the summary pills use.
    "org.projectOverview.plan.shortfallWhere": plural({ one: "chapter {list}", other: "chapters {list}" }),
    "org.projectOverview.plan.shortfallWhereMore": plural({ one: "chapters {list} and {count} more", other: "chapters {list} and {count} more" }),
    // AQU-1493: when the book's front matter is short too (a title, or a line
    // added above its first verse). Front matter alone reuses the grid tile's
    // own words, `org.projectOverview.plan.frontMatter`.
    "org.projectOverview.plan.shortfallWhereWithFrontMatter": "front matter and {chapters}",
    // The links out of the plan and into the editor, landing on the first cell
    // that is actually missing something. Two keys rather than one with a
    // {kind} placeholder: an inflecting language cannot build "first
    // untranslated" from a noun it is handed at runtime.
    "org.projectOverview.plan.goToFirstUntranslated": "Go to first untranslated",
    "org.projectOverview.plan.goToFirstUnvalidated": "Go to first unvalidated",
    "org.projectOverview.plan.goToFirstUnrecorded": "Go to first unrecorded",
    "org.projectOverview.plan.goToFirstUnsigned": "Go to first unvalidated take",
    // AQU-1278, round 7: what a bar's two percentages stand for, on hover.
    "org.projectOverview.plan.readoutTranslated": "{done} of {total} translated",
    "org.projectOverview.plan.readoutValidated": "{done} of {total} validated",
    "org.projectOverview.plan.readoutRecorded": "{done} of {total} recorded",
    "org.projectOverview.plan.readoutAudioValidated": "{done} of {total} validated",
    // AQU-1096: the list controls. Neutral throughout — the orphaned
    // filterFiles* keys say "files", which this surface never does.
    "org.projectOverview.plan.filterPlaceholder": "Filter by name\u2026",
    "org.projectOverview.plan.filterAria": "Filter the plan by name",
    "org.projectOverview.plan.clearFilter": "Clear the plan filter",
    "org.projectOverview.plan.noMatchTitle": "Nothing matches",
    "org.projectOverview.plan.noMatch": "No unit matches the filters you have set. Clear them to see the whole plan again.",
    "org.projectOverview.plan.showingCount": "Showing {shown} of {total}.",
    "org.projectOverview.plan.viewStatus": "By status",
    "org.projectOverview.plan.viewOrder": "In order",
    "org.projectOverview.plan.needsDate": "Needs a date",
    "org.projectOverview.plan.needsDateTooltip": "Show only the units nobody has given a target date yet.",
    // AQU-1278: fold every group to its header, and back. One button, two labels.
    "org.projectOverview.plan.collapseAll": "Collapse all",
    "org.projectOverview.plan.expandAll": "Expand all",
    "org.projectOverview.plan.collapseAllTooltip": "Fold every group to its header and count.",
    "org.projectOverview.plan.expandAllTooltip": "Open every group.",
    // AQU-1278: the in-order arrangement's folders.
    "org.projectOverview.plan.folderAll": "All files",
    "org.projectOverview.plan.folderTallyOverdue": plural({ one: "{count} overdue", other: "{count} overdue" }),
    "org.projectOverview.plan.folderTallySoon": plural({ one: "{count} due soon", other: "{count} due soon" }),
    "org.projectOverview.plan.folderTallyNearlyComplete": plural({ one: "{count} nearly complete", other: "{count} nearly complete" }),
    "org.projectOverview.plan.folderTallyInProgress": plural({ one: "{count} in progress", other: "{count} in progress" }),
    "org.projectOverview.plan.folderTallyNotStarted": plural({ one: "{count} not started", other: "{count} not started" }),
    "org.projectOverview.plan.folderTallyDone": plural({ one: "{count} done", other: "{count} done" }),
    // AQU-1278: the heading is just the noun. "Progress by chapter" described
    // the old stack of per-chapter bars; the grid beneath it now says how it
    // measures, and the legend sits on this very line saying what the colours
    // mean, so the words only have to name what is below them.
    "org.projectOverview.plan.chapters": "Chapters",
    "org.projectOverview.plan.sections": "Sections",
    "org.projectOverview.plan.chapterCount": plural({ one: "{count} chapter", other: "{count} chapters" }),
    "org.projectOverview.plan.sectionCount": plural({ one: "{count} section", other: "{count} sections" }),
    // ── AQU-1278: the chapter grid ─────────────────────────────────────
    // One tile per chapter under the inspector's heading, coloured by what
    // that chapter is short of. The two summary lines above it answer the
    // question the grid poses at a glance — how much of this is left — for a
    // reader who is counting tiles instead of reading them.
    "org.projectOverview.plan.chaptersShort": plural({ one: "{count} chapter short", other: "{count} chapters short" }),
    // AQU-1493: front matter is not a chapter, so when it is short it is named
    // in its own words rather than counted as one more chapter.
    "org.projectOverview.plan.frontMatterShort": "Front matter short",
    "org.projectOverview.plan.frontMatterAndChaptersShort": plural({
      one: "Front matter and {count} chapter short",
      other: "Front matter and {count} chapters short",
    }),
    "org.projectOverview.plan.unnumberedLine": "Unnumbered line",
    "org.projectOverview.plan.headingLine": "Heading",
    // AQU-1493: the same chip when the heading has a verse below it — the verse
    // it introduces, so a row of headings says where each one is.
    "org.projectOverview.plan.headingChipAt": "Heading \u00b7 {verse}",
    "org.projectOverview.plan.titleLine": "Title or intro",
    "org.projectOverview.plan.headingBefore": "Heading before {verse}",
    "org.projectOverview.plan.headingAfter": "Heading after {verse}",
    "org.projectOverview.plan.unnumberedBefore": "Unnumbered line before {verse}",
    "org.projectOverview.plan.unnumberedAfter": "Unnumbered line after {verse}",
    "org.projectOverview.plan.wordChipOrdinal": "{line} ({index} of {count})",
    "org.projectOverview.plan.unnumberedInChapter": plural({
      one: "{count} unnumbered line here has no verse reference; it’s counted with this chapter.",
      other: "{count} unnumbered lines here have no verse reference; they’re counted with this chapter.",
    }),
    // AQU-1493: the same note on a book's front-matter card, which is not a
    // chapter: lines added above a book's first verse count there.
    "org.projectOverview.plan.unnumberedInFrontMatter": plural({
      one: "{count} unnumbered line here has no verse reference; it’s counted with the book’s front matter.",
      other: "{count} unnumbered lines here have no verse reference; they’re counted with the book’s front matter.",
    }),
    "org.projectOverview.plan.chaptersComplete": "{done} of {total} complete",
    // "all complete", not the bare "complete" this legend would otherwise
    // read: the catalog already spends that string on autopilot.status.complete
    // and on the Living Memory brief's status, and the second of those holds a
    // reviewed entry in duplicate-exceptions.ts. A third key case-folding onto
    // the same value turns that group into a HARD failure of
    // no-duplicates.test.ts — an excused group may leave only one other key
    // colliding — and a swatch label does not earn a fourth exception. The
    // sense is unchanged: nothing outstanding in either medium.
    "org.projectOverview.plan.gridLegendComplete": "all complete",
    "org.projectOverview.plan.gridLegendTextShort": "text short",
    "org.projectOverview.plan.gridLegendAudioShort": "audio short",
    // A media file's sections are time ranges, not chapters, so the grid has
    // nothing to draw. It says why rather than rendering an empty frame, which
    // reads as a load that failed.
    // AQU-1278: the chapter card under the grid, opened by clicking a tile.
    // The title names the chapter the way the reader just clicked it; the line
    // beside it says what is outstanding in the medium that leads.
    "org.projectOverview.plan.chapterTitle": "Chapter {chapter}",
    // Sam, 2026-10-14 (meeting): the chapter card lists each queue under its
    // own label, every line once, under the first job it still needs.
    "org.projectOverview.plan.queueTranslateValidate": "Requires translation and validation ({count})",
    "org.projectOverview.plan.queueValidate": "Requires validation ({count})",
    "org.projectOverview.plan.queueRecordValidate": "Requires a recording and its validation ({count})",
    "org.projectOverview.plan.queueValidateRecording": "Recording requires validation ({count})",
    // The overflow chip at the end of the verse row, when the outstanding
    // verses outnumber the chips one row can hold.
    // …and its sibling for a document, which has no sections at all.
    // AQU-1278: a book's USFM front matter — cells with no chapter number,
    // filed before chapter 1. Lower case for a plan row's fragment; the grid's
    // tile and its card capitalise it (`useFrontMatterLabel`).
    "org.projectOverview.plan.frontMatter": "front matter",
    "org.projectOverview.plan.tileAria": plural({
      one: "Chapter {chapter}: {count} cell short",
      other: "Chapter {chapter}: {count} cells short",
    }),
    "org.projectOverview.plan.tileAriaSection": plural({
      one: "{section}: {count} cell short",
      other: "{section}: {count} cells short",
    }),
    // Audio hangs off the file, not off a target language, so every lane reads
    // the same recordings — a manager comparing two lanes' audio bars and
    // finding them identical is seeing the truth, not a stuck filter.
    // ── AQU-1278: per-assignment progress ──────────────────────────────
    // Who owns which slice of a unit, and how far along their slice is.
    "org.projectOverview.plan.assignedTo": "Assigned to",
    "org.projectOverview.plan.assign": "Assign",
    "org.projectOverview.plan.assignmentScope": plural({ one: "{scope} \u00b7 {count} cell", other: "{scope} \u00b7 {count} cells" }),
    "org.projectOverview.plan.assignmentDue": "due {date}",
    "org.projectOverview.plan.assignmentNoDeadline": "no deadline",
    // AQU-1278: the tail of a person's shortfall line — "2 to validate · ch. 12".
    // Abbreviated because it follows a count on a line three hundred pixels wide.
    "org.projectOverview.plan.shortfallInChapters": "ch. {list}",
    "org.projectOverview.plan.unassignedChapters": plural({ one: "{count} chapter is not assigned", other: "{count} chapters are not assigned" }),
    "org.projectOverview.plan.everyChapterAssigned": "Every chapter is assigned.",
    "org.projectOverview.plan.moreAssignees": "{count} more",

    // -- AQU-1969: a Validate assignment's own-approval progress, in words. One
    // renderer (use-validation-progress.ts) for the plan inspector, the Team
    // card and the org's Team workload. --
    "org.validationProgress.validated": "Validated {validated} of {total}",
    "org.validationProgress.textValidated": "Text validated {validated} of {total}",
    "org.validationProgress.audioValidated": "Audio validated {validated} of {total}",
    "org.validationProgress.left": plural({ one: "{count} left", other: "{count} left" }),
    "org.validationProgress.changedSince": plural({ one: "{count} changed since", other: "{count} changed since" }),
    "org.validationProgress.waitingOnTranslation": plural({
      one: "waiting on translation ({count})",
      other: "waiting on translation ({count})",
    }),
    "org.validationProgress.waitingOnRecording": plural({
      one: "waiting on a recording ({count})",
      other: "waiting on a recording ({count})",
    }),
    "org.validationProgress.kindChip": "Validating",
    "org.validationProgress.heading": "Validation assignments",

    // -- TeamDetail: single team's page. Most call-site strings here reuse
    // existing org.teamDetail.* / org.teamForm.* / common.* keys already
    // defined above (they were pre-seeded for this exact file); only
    // genuinely new strings follow. --
    // "Change role" dialog titles + menu items → org.membersPage.changeRoleAria (identical text)
    "org.teamDetail.changeRoleTitleFor": "Change role for {name}",
    "org.teamDetail.projectRoleDialogDescription":
      "Team members inherit this role on the project through the team grant.",
    "org.teamDetail.teamSettingsAriaLabel": "Team settings",
    "org.teamDetail.sectionsAriaLabel": "Team sections",
    "org.teamDetail.projectsTabDescription":
      "Projects this team can access, and the role granted to members.",
    "org.teamDetail.addedColumn": "Added",
    "org.teamDetail.attachProjectDialogTitle": "Attach project to '{name}'",
    "org.teamDetail.attachProjectDialogDescription": "Grant this team access at a chosen role.",
    "org.teamDetail.selectProjectPlaceholder": "Select a project…",
    "org.teamDetail.allProjectsAttachedNotice": "All org projects are already attached to this team.",
    // "Attach" confirm button → editor.media.attach (identical text)
    "org.teamDetail.noProjectsMatchSearch": "No projects match this search.",
    "org.teamDetail.membersTabDescription":
      "People on this team inherit its project grants at their org role.",
    "org.teamDetail.selectMembersPlaceholder": "Select members…",
    "org.teamDetail.removeFromTeamButton": "Remove from team",
    // "No members match this search." → org.membersPage.orgTable.noSearchMatch (identical text)

    // -- TeamsList: org's list of teams. Most call-site strings here reuse
    // existing org.teamsList.* / org.teamForm.* / common.* / editor.navTitle.* /
    // nav.* keys already defined above; only one genuinely new string. --
    "org.teamsList.noTeamsMatchSearch": "No teams match your search.",
    // -- AQU-2323: the person inspector (/orgs/:id/access/people/:userId) --
    "org.access.person.title": "{name}'s access",
    "org.access.person.back": "Back to People & access",
    "org.access.person.lastActive": "Last active {time}",
    "org.access.person.grantCount": plural({
      one: "{count} grant",
      other: "{count} grants",
    }),
    "org.access.person.reachesProjects": plural({
      one: "Reaches {count} project",
      other: "Reaches {count} projects",
    }),
    "org.access.person.removeAll": "Remove all access",
    "org.access.person.whereHeading": "Where {name} can go",
    "org.access.person.nowhere": "{name} cannot open any place you can see.",
    "org.access.person.reasonDirect": "Granted here",
    "org.access.person.reasonCreator": "Created this project",
    "org.access.person.reasonVia": "Reaches here through {place}",
    "org.access.person.reasonViaHidden": "Reaches here through a place you cannot see",
    "org.access.person.reasonAlso": "{list} gives the same role",
    "org.access.person.reasonRedundant": "The grant here adds nothing over {list}",
    "org.access.person.hiddenPlace": "a place you cannot see",
    "org.access.person.orgCount": plural({
      one: "{count} organization",
      other: "{count} organizations",
    }),
    "org.access.person.noAccessTitle": "No access",
    "org.access.person.noAccessHint": "Click a place to give access there",
    "org.access.person.giveHere": "Give access here",
    "org.access.person.giveHereAriaLabel": "Give {name} access at {path}",
    "org.access.person.grantsHeading": "Grants",
    "org.access.person.noGrants": "No direct grants you can see.",
    "org.access.person.grantedBy": "Given by {name} on {date}",
    "org.access.person.grantedOn": "Given on {date}",
    "org.access.person.grantedUnknown": "No record of when it was given",
    "org.access.person.gives": "Gives {list}",
    "org.access.person.redundant": "Redundant, safe to remove",
    "org.access.person.creatorCard": "Creator of this project. This cannot be removed.",
    "org.access.person.removeGrant": "Remove {role} at {path}",
    "org.access.person.historyHeading": "History",
    "org.access.person.historyEmpty": "Nothing recorded yet.",
    "org.access.person.historyNote": "Shows when each grant still in place was given, and changes made by platform staff. Other changes are not recorded yet.",
    "org.access.person.history.granted": "{by} gave {role} at {path}",
    "org.access.person.history.grantedNoActor": "Given {role} at {path}",
    "org.access.person.history.changed": "{by} changed {path} from {before} to {after}",
    "org.access.person.history.changedNoActor": "{path} changed from {before} to {after}",
    "org.access.person.history.removed": "{by} removed {role} at {path}",
    "org.access.person.history.removedNoActor": "{role} at {path} was removed",

    // -- Organization-level Files ("One tree"): folders, files, project chips --
    // Note: "Files" → nav.dock.filesTab, "Add" → common.add, "Done" → common.done,
    // "Cancel" → common.cancel, "Show {count} more" → common.listShowMore,
    // "Upload files" → importExport.landing.upload.title,
    // "New folder" / "Folder name" / "Create folder" / "from {name}" → org.access.tree.*,
    // "Undo" → editor.history.undoThis, "Google Drive" → importExport.landing.gdrive.title,
    // "Reconnect" → langquest.wizard.reconnect, "Try again" → auth.join.tryAgain.
    "org.files.connectFolder": "Connect a folder",
    "org.files.searchPlaceholder": "Search files",
    "org.files.noMatches": "No files match your search.",
    "org.files.loadError": "Couldn't load organization files.",
    "org.files.forbidden": "You don't have access to organization files.",
    "org.files.emptyTitle": "No files yet",
    "org.files.emptyBody": "Upload files, or connect a folder from Google Drive, Dropbox or your computer. Then choose which projects use them.",
    "org.files.adminsOnly": "Admins only",
    "org.files.folderSettings": "Folder settings",
    "org.files.lostConnection": "Lost connection",
    "org.files.reconnected": "Reconnected {name}",
    "org.files.moveLabel": "Move {name}",
    "org.files.moveTo": "Move to",
    "org.files.noOtherFolders": "No other folders",
    "org.files.folderFailed": "Couldn't create folder.",
    "org.files.uploadSuccess": "Uploaded {name}",
    "org.files.uploadFailed": "Couldn't upload {name}.",
    "org.files.provider.dropbox": "Dropbox",
    "org.files.provider.box": "Box",
    "org.files.provider.local_folder": "Local folder",
    "org.files.drag.dropOnFolder": "Drop on a folder",
    "org.files.drag.alreadyHere": "Already here",
    "org.files.drag.moveTo": "Move to {name}",
    "org.files.refuse.connectedChild": "Organized in {source}. Move it there.",
    "org.files.refuse.cycle": "Can't go inside itself.",
    "org.files.refuse.connectedTarget": "Add files to this folder in {source}.",
    "org.files.moved": "Moved to {place}.",
    "org.files.movedNowUsed": "Moved to {place}. Now used in {projects}.",
    "org.files.movedNoLongerUsed": "Moved to {place}. No longer used in {projects}.",
    "org.files.movedBoth": "Moved to {place}. Now used in {added}. No longer used in {lost}.",
    "org.files.moveFailed": "Couldn't move {name}.",
    "org.files.useInProjects": "Use in projects",
    "org.files.projectsUsing": "Projects using {name}: {projects}",
    "org.files.noneAddedHere": "none added here",
    "org.files.folderIncludesFuture": "Includes files added to this folder later.",
    "org.files.noProjects": "No projects in this organization yet.",
    "org.files.projectToggleFailed": "Couldn't update project assignment.",
    "org.files.settings.connectedTo": "Connected to",
    "org.files.settings.sourceAquilla": "Aquilla",
    "org.files.settings.saveBack": "Save translations back to this folder",
    "org.files.settings.pathPreview": "translations / {language} / {file}",
    "org.files.settings.languageExample": "French",
    "org.files.settings.fileNameFallback": "file name",
    "org.files.settings.adminsOnly": "Only admins can see this folder",
    "org.files.settings.saveFailed": "Couldn't save folder settings.",
    "org.files.connectDialog.body": "Live folder connections for Google Drive, Dropbox and local folders are coming next. For now, upload files or organize them into folders here and choose which projects use them.",
    "org.files.showArchived": "Show archived ({count})",
    "org.files.archivedBadge": "Archived",
    "org.files.archivedToast": "Archived {name}.",
    "org.files.restoredToast": "Restored {name}.",
    "org.files.archiveFailed": "Couldn't update archive status for {name}.",
    "org.files.replaceSuccess": "Uploaded version {version} of {name}.",
    "org.files.replaceSuccessSummary": "Uploaded version {version} of {name} (+{added} added, ~{updated} changed, -{removed} removed).",
    "org.files.replaceFailed": "Couldn't upload new version for {name}.",
    "org.files.versionOption": "v{version} · {user} · {when}",
    "org.files.download": "Download",
    "org.files.details.uploadedByWhen": "Uploaded by {user} · {when}",
    "org.files.details.previewSource": "Preview source",
    "org.files.details.replaceFile": "Replace file",
    "org.files.details.archive": "Archive",
    "org.files.details.projectExportsHeading": "Project exports",
    "org.files.details.noProjectExports": "Assign this file to a project to preview its translations.",
    "org.files.details.previewExport": "Preview export",
    "org.files.details.versionHistoryHeading": "Version history",
    "org.files.details.versionsError": "Couldn't load version history.",
    "org.files.details.noVersions": "No versions recorded yet.",
    "org.files.details.currentVersion": "Current",
    "org.files.details.initialVersion": "Initial version",
    "org.files.details.viewDiff": "View diff",
    "org.files.diff.title": "Changes in {name}",
    "org.files.diff.fromVersion": "Compare from version",
    "org.files.diff.toVersion": "Compare to version",
    "org.files.diff.loading": "Comparing versions…",
    "org.files.diff.error": "Couldn't compare these versions.",
    "org.files.diff.changedCount": "{count} changed",
    "org.files.diff.addedCount": "{count} added",
    "org.files.diff.removedCount": "{count} removed",
    "org.files.diff.sizeDelta": "{delta} size",
    // "All" filter tab → org.orgHome.statusFilter.all (same resting filter value)
    "org.files.diff.binaryUnavailable": "Text diff isn't available for this file type.",
    "org.files.diff.noChanges": "Both versions are identical.",
    "org.files.diff.noTextChanges": "File bytes changed, with no extractable text differences.",
    "org.files.diff.unchangedShort": "Identical",
    "org.files.diff.noTextChangesShort": "No text changes",
    "org.files.preview.targetLabel": "Preview source or project export",
    "org.files.preview.sourceVersion": "Source (v{version})",
    "org.files.preview.projectExport": "{project}",
    "org.files.preview.modeLabel": "Preview mode",
    "org.files.preview.roundTrip": "Round-trip preview",
    "org.files.preview.plain": "Plain preview",
    "org.files.preview.translatedProgress": "{translated} / {total} translated",
    "org.files.preview.notLinkedYet": "Not translated in {project} yet — showing source",
    "org.files.preview.error": "Couldn't load preview.",
    "org.files.preview.unsupported": "Preview isn't available for this file type. Use Download to inspect it.",
    "org.files.searchProjects": "Filter projects…",
    "org.files.linkedToProject": "Added {file} to {project}.",
    "org.files.linkedManyToProject": "Added {count} files to {project}.",
    "org.files.linkToProjectFailed": "Added to project list, but couldn't import: {files}.",

  },
  context: {
    _context: {
      description:
        "Organizations, teams, members and invitations — the permanent chrome above a project: the org switcher, breadcrumb trail, member and team management, invite flows and permission surfaces. Most of these strings sit in a narrow header or sidebar that is on screen on every route, so they compete for horizontal space with the project's own content.",
    },
    keys: {
      "org.accounts.create.open": {
        description: "Button in the header of the People & access page, for organization Maintainers and Owners. Opens a dialog that creates a new user account for a team member (username, email, role). Different from inviting: the person does not sign up themselves.",
      },
      "org.accounts.create.description": {
        description: "Explains what creating an account does, under the dialog title.",
        placeholders: { org: "The organization's name; not translated." },
      },
      "org.accounts.create.doneTitle": {
        description: "Dialog title after the account was created.",
        placeholders: { username: "The new account's username; not translated." },
      },
      "org.accounts.create.doneSent": {
        description: "Confirmation after the account was created and the email with the set-password link was sent.",
        placeholders: { org: "The organization's name; not translated.", email: "The new member's email address." },
      },
      "org.accounts.create.doneNotSent": {
        description: "Shown instead of the confirmation when the account was created but the email could not be sent. A 'Get a link' button follows.",
        placeholders: { email: "The new member's email address." },
      },
      "org.accounts.create.getLink": {
        description: "Button that opens the reset-password dialog for the account just created, so the creator can copy a set-password link.",
      },
      "org.accounts.rescue.open": {
        description: "Small button on a person's row in the People roster, shown only for accounts this organization created. Opens a dialog that creates a link for choosing a new password. Keep it short.",
      },
      "org.accounts.rescue.openAriaLabel": {
        description: "Accessible name of that button.",
        placeholders: { name: "The person's name; not translated." },
      },
      "org.accounts.rescue.title": {
        description: "Title of the dialog that confirms creating a set-password link for someone else's account.",
        placeholders: { username: "The account's username; not translated." },
      },
      "org.accounts.rescue.doneSent": {
        description: "After the link was created and emailed to the account's holder.",
        placeholders: { email: "The account holder's email address, or the phrase from org.accounts.rescue.theirAddress when it is not shown." },
      },
      "org.accounts.rescue.doneNotSent": {
        description: "After the link was created but the email could not be sent.",
        placeholders: { email: "The account holder's email address, or the phrase from org.accounts.rescue.theirAddress." },
      },
      "org.accounts.rescue.theirAddress": {
        description: "Stands in for an email address inside org.accounts.rescue.doneSent / doneNotSent when the address is not shown to this viewer. Lower case, mid-sentence.",
      },
      "org.accounts.rescue.linkHint": {
        description: "Above the copyable set-password link.",
        placeholders: { username: "The account's username; not translated." },
      },
      "org.accounts.passwordNotSet": {
        description: "Small badge on a person's row in the People roster: the organization created this account and the person has not chosen a password yet, so they have never signed in.",
      },
      "org.access.tree.kindFolder": {
        description: "Small grey label after a folder's name in the People & access tree. A folder groups projects inside an organization (stored as a team). Lower case, one word if possible.",
      },
      "org.access.tree.fromFolder": {
        description: "A row in the folder-tree people list for a folder (stored as a team) whose people can open this project, e.g. \"From the Asia folder\".",
        placeholders: { name: "The folder's name; not translated." },
      },
      "org.access.tree.moveTo": {
        description: "Label and tooltip of the small button on a project row in the People & access tree that opens the list of folders to move the project into.",
        placeholders: { name: "The project's name; not translated." },
      },
      "org.access.tree.noFolder": {
        description: "First entry in the move-to list: moving the project straight into the organization, out of every folder.",
        placeholders: { name: "The organization's name; not translated." },
      },
      "org.access.tree.moved": {
        description: "Toast after a project was moved into a folder (or into the organization itself). Shown with an Undo button.",
        placeholders: { project: "The project's name; not translated.", place: "The folder or organization it moved into; not translated." },
      },
      "org.access.tree.moveFailed": {
        description: "Error toast when a project move (or its undo) did not finish. Part of it may have happened, so the tree is re-read to show where the project is.",
        placeholders: { project: "The project's name; not translated." },
      },
      "org.access.tree.newFolder": {
        description: "Menu item under the + button on the organization row of the People & access tree; it adds a row where a new folder is named. A folder groups projects.",
      },
      "org.access.tree.newIn": {
        description: "Screen-reader label of the + button on a row that can create more than one kind of thing (a folder or a project). {name} is the row's name, not translated.",
        placeholders: { name: "The row's name (organization, folder or project); not translated." },
      },
      "org.access.tree.folderName": {
        description: "Placeholder and label of the text box where a new folder is named in the People & access tree.",
      },
      "org.access.tree.createFolder": {
        description: "Button beside the folder-name box that creates the folder.",
      },
      "org.access.tree.folderFailed": {
        description: "Error under the folder-name box when the folder could not be created.",
      },
      "org.access.tree.peopleAt": {
        description: "Screen-reader label of the stack of avatars on a row of the People & access folder tree. {count} people were added at the place {place} (a project, language or organization name, not translated). Hovering or focusing the stack opens the full list.",
        placeholders: { count: "How many people were added at this place.", place: "The place's name; not translated." },
      },
      "org.access.tree.nobodyHere": {
        description: "Shown instead of avatars on a folder-tree row where nobody was added directly, though people may still reach it from a folder above. Very short.",
      },
      "org.access.tree.addedHere": {
        description: "Heading of the first list in the folder-tree people popover: the {count} people added directly at this place.",
        placeholders: { count: "How many people were added at this place." },
      },
      "org.access.tree.onlyAbove": {
        description:
          "Beside a folder in the People & access tree where nobody was added at the folder itself, but people " +
          "reach it from a folder above. Follows org.access.tree.nobodyHere after a dot. Short form of org.access.tree.fromAbove.",
        placeholders: { count: "How many people and teams reach this folder from the folders above it." },
        maxLength: 20,
      },
      "org.access.tree.fromAbove": {
        description: "Heading of the second list in the folder-tree people popover: the {count} people (or teams) who can open this place because they were added to a folder that contains it.",
        placeholders: { count: "How many people or teams reach this place from a folder above." },
      },
      "org.access.tree.from": {
        description: "Under a person's name in the folder-tree people popover: the folder their access comes from. {name} is that folder's name, not translated.",
        placeholders: { name: "The folder, project or organization the access is set on; not translated." },
      },
      "org.access.tree.you": {
        description: "Tiny pill after the signed-in person's own name in the folder-tree people popover. One short word.",
      },
      "org.access.tree.addHint.org": {
        description: "Under the title of the add-person popover on the organization row: whatever role is picked applies everywhere inside the organization.",
      },
      "org.access.tree.addHint.team": {
        description: "Under the title of the add-person popover on a team: the role applies to every project in the team.",
      },
      "org.access.tree.addHint.project": {
        description: "Under the title of the add-person popover on a project: the role applies to the project and every language in it.",
      },
      "org.access.tree.addHint.lane": {
        description: "Under the title of the add-person popover on a language: the role applies to that one language.",
      },
      "org.access.tree.changePerson": {
        description: "Small button beside the chosen person in the add-person popover; it clears the choice so another person can be picked.",
      },
      "org.access.tree.roleBlurb.700": { description: "One-line summary under the role name Owner in the add-person popover's role list." },
      "org.access.tree.roleBlurb.600": { description: "One-line summary under the role name Maintainer in the add-person popover's role list." },
      "org.access.tree.roleBlurb.500": { description: "One-line summary under the role name Project lead in the add-person popover's role list." },
      "org.access.tree.roleBlurb.400": { description: "One-line summary under the role name Contributor in the add-person popover's role list." },
      "org.access.tree.roleBlurb.300": { description: "One-line summary under the role name Reviewer in the add-person popover's role list." },
      "org.access.tree.roleBlurb.200": { description: "One-line summary under the role name Commenter in the add-person popover's role list." },
      "org.access.tree.roleBlurb.100": { description: "One-line summary under the role name Viewer in the add-person popover's role list." },
      "org.access.tree.addAs": {
        description: "The add-person popover's confirm button. {role} is the localized role name picked above it, e.g. \"Add as Contributor\".",
        placeholders: { role: "Localized role name, e.g. Contributor." },
      },
      "org.access.tree.addPickRole": {
        description: "AQU-2880: the add-person popover's confirm button while no role is chosen, so it reads as an instruction rather than a bare noun. The button is disabled in this state. Short.",
      },
      "org.access.tree.addFailed": {
        description: "Error under the add-person popover when the grant could not be saved.",
      },
      "org.access.tree.newProject": {
        description: "Tooltip and label of the small + button that appears when hovering the organization row in the folder tree; it opens the new-project dialog.",
      },
      "org.access.tree.newLanguage": {
        description: "Tooltip and label of the small + button that appears when hovering a project row in the folder tree; it opens that project's Add language form. {name} is the project name, not translated.",
        placeholders: { name: "The project's name; not translated." },
      },
      "org.access.tree.expand": {
        description: "Screen-reader label of the chevron that opens a collapsed folder in the People & access tree. {name} is the folder's name, not translated.",
        placeholders: { name: "The folder's name; not translated." },
      },
      "org.access.tree.collapse": {
        description: "Screen-reader label of the chevron that closes an open folder in the People & access tree. {name} is the folder's name, not translated.",
        placeholders: { name: "The folder's name; not translated." },
      },
      "org.access.manage": {
        description:
          "AQU-2324: button or link on an older member list (organization Members, a team, a project's Members settings, a Language lane's staffing popover) that opens the People & access page on that same place. Short: it sits beside a title or in a popover.",
      },
      "org.membersPage.createdThisProject": {
        description:
          "AQU-2357: extra note on a member who created this project. It is history, not the source of their role. The role source is Direct, Organization, or a team.",
      },
      "org.membersTable.searchPlaceholder": {
        description:
          "Placeholder in the search box above a list of people (org members, project members, a team's members). Typing filters the list by display name or email address.",
      },
      "org.teamDetail.projectsSearchPlaceholder": {
        description:
          "Placeholder in the search box above a team's list of projects. Typing filters the projects by project name.",
      },
      "org.archivedProjects.searchPlaceholder": {
        description:
          "Placeholder in the search box above the list of archived projects on the Archived projects page.",
      },
      "org.archivedProjects.deletedFilesSearchPlaceholder": {
        description:
          "Placeholder in the search box above the list of deleted files on the Archived projects page.",
      },
      "org.assignedToMe.searchPlaceholder": {
        description:
          "Placeholder in the search box above the 'Assigned to me' table, which lists the chapters and files assigned to the signed-in user.",
      },
      "org.projectOverview.archiveConfirmCheckbox": {
        description:
          "Checkbox the user must tick before the Archive button in the 'Archive project' confirmation enables. First person, the user's own acknowledgement.",
      },
      "org.roleDialog.addPersonTitle": {
        description:
          "AQU-2289: title of the role dialog when it adds one known person, e.g. from an empty cell of the members matrix.",
        placeholders: {
          name: "The person's username. Not translated.",
          where: "The project's name. Not translated.",
        },
      },
      "org.roleDialog.moreAboutRolesAriaLabel": {
        description:
          "AQU-2289: screen-reader name of the (i) button beside the role dialog's one-line description. It opens the longer explanation in place.",
      },
      "org.roleDialog.ownerWarningMoreAriaLabel": {
        description:
          "AQU-2289: screen-reader name of the (i) button on the role dialog's Owner warning. It opens what being an Owner means, in place.",
      },
      "org.roleDialog.orgRoleDetails": {
        description:
          "AQU-2289 (was AQU-1107's add-member note): opened from the (i) in the role dialog for an organization role. States that organization membership below Maintainer opens no project. Role names are the picker's role vocabulary, not placeholders.",
      },
      "org.roleDialog.ownerWarning": {
        description:
          "AQU-2289: one-line warning in the role dialog when an organization owner picks Owner for someone. The rest is behind an (i).",
      },
      "org.access.addPeopleTo": {
        description:
          "AQU-1352: header of the add-people dialog on a team or project. {path} is the scope breadcrumb, e.g. 'Biblica › Pattani Malay Bible'.",
        placeholders: { path: "Scope breadcrumb of org/team/project names joined by ' › ' — not translated." },
      },
      "org.access.origin.inheritedFrom": {
        description: "Badge on a member row: the role comes from a grant at an ancestor scope.",
        placeholders: { path: "Scope breadcrumb such as \"Biblica ETT › biblica/bsb › Pattani Malay Bible\"; never translated." },
      },
      "org.access.roleBadge.lanes": {
        description:
          "AQU-2322: the solid role pill on a project for someone whose access there is language-lane grants: the role, then the languages.",
        placeholders: {
          role: "Localized role label, e.g. \"Contributor\".",
          lanes: "Comma-separated language lane names, e.g. \"Spanish\"; never translated.",
        },
      },
      "org.access.roleBadge.via": {
        description:
          "AQU-2317: the role pill for a grant inherited from an ancestor place — the role, then the place it is set at. The pill is a link to that place.",
        placeholders: {
          role: "Localized role label, e.g. \"Project Lead\".",
          path: "Scope breadcrumb of the place the grant is set at, such as \"Biblica ETT › biblica/bsb\"; never translated.",
        },
      },
      "org.access.roleBadge.origin": {
        description:
          "AQU-2317: the role pill when the grant comes from something that is not a place you can open — creator, platform admin, or an inherited grant whose source the viewer may not see.",
        placeholders: {
          role: "Localized role label, e.g. \"Project Lead\".",
          origin: "Localized origin label from org.access.origin.* / org.accessModelLegend.*, already translated.",
        },
      },
      "org.access.effective.direct": {
        description: "Direct role shown beside a different effective role.",
        placeholders: { role: "Localized role label, e.g. \"Project Lead\"." },
      },
      "org.access.effective.via": {
        description: "Effective role and the ancestor scope it is inherited through.",
        placeholders: { role: "Localized role label, e.g. \"Project Lead\".", path: "Scope breadcrumb such as \"Biblica ETT › biblica/bsb › Pattani Malay Bible\"; never translated." },
      },
      "org.access.inspector.open": {
        description: "Accessible name of the button that opens the member-access inspector for a person.",
        placeholders: { name: "The person's username or display name." },
      },
      "org.access.page.chip": {
        description: "People & access person view: one grant chip, the role held at a scope.",
        placeholders: { role: "Localized role label, e.g. \"Project Lead\".", path: "Scope breadcrumb such as \"Biblica ETT › biblica/bsb › Pattani Malay Bible\"; never translated." },
      },
      "org.access.places.viaProject": {
        description: "AQU-2318: one-line reason on an inherited row whose grant is set on the project, shown when a language lane is selected.",
        placeholders: { name: "The project's name. Not translated." },
      },
      "org.access.places.fromOrg": {
        description: "AQU-2318: one-line reason on an inherited row whose grant is set on the organization.",
        placeholders: { name: "The organization's name. Not translated." },
      },
      "org.access.places.fromTeam": {
        description: "AQU-2318: one-line reason on an inherited row that is a team grant.",
        placeholders: { name: "The team's name. Not translated." },
      },
      "org.access.places.fromPlace": {
        description: "AQU-2318: one-line reason on an inherited row when the source is not an organization, team, or project.",
        placeholders: { name: "The place's name. Not translated." },
      },
      "org.access.places.reachesFrom": {
        description: "AQU-2318: the tail of the summary sentence naming where inherited access comes from, when the organization is visible.",
        placeholders: { name: "The organization's name. Not translated." },
      },
      "org.access.places.openPlaceAriaLabel": {
        description: "AQU-2318: accessible name of the chevron that selects the place an inherited grant is set at.",
        placeholders: { name: "The source place's name. Not translated." },
      },
      "org.access.places.openPeople": {
        description: "AQU-2318: first sentence of the selected place's summary. The count is the number of rows in the two lists, not expanded team membership.",
        placeholders: {
          count: "How many rows can open this place; also selects the plural form.",
          place: "Localized kind of place: organization, team, project, or language lane.",
        },
      },
      "org.access.places.grantedCount": {
        description: "AQU-2318: the summary clause whose count equals the Granted here rows.",
        placeholders: { count: "Number of direct grants at this place; also selects the plural form." },
      },
      "org.access.places.reachesCount": {
        description: "AQU-2318: the summary clause whose count equals the Reaches here from above rows.",
        placeholders: {
          count: "Number of inherited sources at this place; also selects the plural form.",
          from: "Already-translated phrase naming the organization or the word above.",
        },
      },
      "org.access.give.laneOnly": {
        description: "AQU-2322: What changes line for a language-lane grant while the lane read wall is on.",
        placeholders: { lane: "The language lane's name, e.g. \"Spanish\"; never translated." },
      },
      "org.access.give.laneNotRestricted": {
        description:
          "AQU-2322: What changes line for a language-lane grant while the lane read wall is off: the grant is recorded, but other languages still open.",
        placeholders: { lane: "The language lane's name, e.g. \"Spanish\"; never translated." },
      },
      "org.access.remove.removesWithLastLane": {
        description:
          "AQU-2322: Remove dialog line when removing someone's last language-lane grant also ends the project membership it opened.",
        placeholders: {
          role: "Localized role label of that membership.",
          path: "Scope breadcrumb of the project; never translated.",
        },
      },
      "org.access.remove.laneLoses": {
        description: "AQU-2322: Remove dialog line: after the removal they can no longer open this language lane.",
        placeholders: { lane: "The language lane's name; never translated." },
      },
      "org.access.remove.laneOpenedNothing": {
        description: "AQU-2322: Remove dialog line: the lane grant being removed did not open anything, because nothing opened its project.",
        placeholders: { lane: "The language lane's name; never translated." },
      },
      "org.access.remove.laneStillOpens": {
        description: "AQU-2322: Remove dialog line: the lane still opens after the removal, through the person's role on the whole project.",
        placeholders: { lane: "The language lane's name; never translated.", role: "Localized role label they keep there." },
      },
      "org.access.remove.laneNotRestricted": {
        description: "AQU-2322: Remove dialog line while the lane read wall is off: the lane still opens, because languages are not restricted yet.",
        placeholders: { lane: "The language lane's name; never translated." },
      },
      "org.access.edit.changeRole": {
        description: "AQU-2321: accessible name of the role pill on a direct grant, which opens the role dropdown.",
        placeholders: { name: "The person's name or username." },
      },
      "org.access.edit.remove": {
        description: "AQU-2321: accessible name of the × on a direct grant row; opens the Remove dialog.",
        placeholders: { name: "The person's name or username." },
      },
      "org.access.edit.cancelInvite": {
        description: "AQU-2321: accessible name of the × on a pending invitation row.",
        placeholders: { email: "The invited email address; never translated." },
      },
      "org.access.edit.roleChanged": {
        description: "AQU-2321: toast after a role change on the Places lens.",
        placeholders: {
          name: "The person's name or username.",
          role: "Localized role label, e.g. \"Reviewer\".",
          path: "Scope breadcrumb of the place, e.g. \"Biblica › Pattani\"; never translated.",
        },
      },
      "org.access.edit.denied.target_outranks": {
        description: "AQU-2321: why a role pill or × is not editable: the person holds a role at or above the viewer's own there.",
        placeholders: { cap: "Localized label of the viewer's own role there, e.g. \"Project Lead\"." },
      },
      "org.access.remove.title": {
        description: "AQU-2321: title of the Remove dialog.",
        placeholders: { name: "The person's name or username." },
      },
      "org.access.remove.titleInvite": {
        description: "AQU-2321: title of the Remove dialog for a pending invitation.",
        placeholders: { email: "The invited email address; never translated." },
      },
      "org.access.remove.removes": {
        description: "AQU-2321: one line per grant the dialog removes.",
        placeholders: {
          role: "Localized role label of the grant being removed.",
          path: "Scope breadcrumb of the place, e.g. \"Biblica › Pattani\"; never translated.",
        },
      },
      "org.access.remove.removesTeam": {
        description: "AQU-2321: the line for removing a team membership that carries no team role of its own.",
        placeholders: { team: "The team's name; never translated." },
      },
      "org.access.remove.loses": {
        description: "AQU-2321: the projects the person can no longer open after the removal.",
        placeholders: { list: "Already-formatted list of project names, ending with \"N more\" when long, e.g. \"Genesis, Exodus and 3 more\"." },
      },
      "org.access.remove.inviteLoses": {
        description: "AQU-2321: the places a cancelled invitation would have opened.",
        placeholders: { list: "Already-formatted list of place names." },
      },
      "org.access.remove.andMore": {
        description: "AQU-2321: the last item of a shortened list of names, e.g. the \"3 more\" in \"Genesis, Exodus and 3 more\".",
        placeholders: { count: "How many names were left out; also selects the plural form." },
      },
      "org.access.remove.leavesTeams": {
        description: "AQU-2321: removing someone from the organization also takes them off its teams; this names those teams.",
        placeholders: { list: "Already-formatted list of team names." },
      },
      "org.access.remove.keepsDirect": {
        description: "AQU-2321: a project the person keeps after the removal, through their own grant on it.",
        placeholders: {
          role: "Localized role label they keep.",
          project: "The project's name; never translated.",
          date: "Already-formatted date the grant was given.",
        },
      },
      "org.access.remove.keepsDirectUndated": {
        description: "AQU-2321: as keepsDirect, when the grant's date is not known.",
        placeholders: { role: "Localized role label they keep.", project: "The project's name; never translated." },
      },
      "org.access.remove.keepsTeam": {
        description: "AQU-2321: a project the person keeps through a team.",
        placeholders: { role: "Localized role label they keep.", project: "The project's name; never translated.", team: "The team's name; never translated." },
      },
      "org.access.remove.keepsOrg": {
        description: "AQU-2321: a project the person keeps through their organization role.",
        placeholders: { role: "Localized role label they keep.", project: "The project's name; never translated." },
      },
      "org.access.remove.keepsCreator": {
        description: "AQU-2321: a project the person keeps because they created it.",
        placeholders: { role: "Localized role label they keep.", project: "The project's name; never translated." },
      },
      "org.access.remove.keepsHidden": {
        description: "AQU-2321: a project the person keeps through a grant the viewer is not allowed to see.",
        placeholders: { role: "Localized role label they keep.", project: "The project's name; never translated." },
      },
      "org.access.remove.alsoDirect": {
        description: "AQU-2321: checkbox offering to remove, too, the person's own grant that keeps them on a project.",
        placeholders: { role: "Localized role label of that grant.", project: "The project's name; never translated." },
      },
      "org.access.remove.alsoTeam": {
        description: "AQU-2321: checkbox offering to remove the person from the team that keeps them on a project.",
        placeholders: { team: "The team's name; never translated." },
      },
      "org.access.remove.done": {
        description: "AQU-2321: toast after a removal.",
        placeholders: { name: "The person's name or username." },
      },
      "org.access.remove.doneInvite": {
        description: "AQU-2321: toast after an invitation is cancelled.",
        placeholders: { email: "The invited email address; never translated." },
      },
      "org.access.remove.partial": {
        description: "AQU-2321: a removal of several grants stopped partway; removals are separate requests and are not undone.",
        placeholders: { done: "How many grants were removed.", total: "How many the dialog tried to remove." },
      },
      "org.access.give.outsidePeople": {
        description: "Give access person list: heading of the last group, accounts matching the typed username that are not on this organization's list of people.",
      },
      "org.access.give.outsideError": {
        description: "Give access person list: the search for accounts outside the organization failed, so no claim is made that nobody matches.",
      },
      "org.access.give.inviteEmail": {
        description: "AQU-2320: Give access person list item that turns a typed email address into an invitation.",
        placeholders: { email: "The typed email address; never translated." },
      },
      "org.access.give.theirPlaces": {
        description: "AQU-2320: heading of the place list group showing places the chosen person already has access to.",
        placeholders: { name: "The person's name or username." },
      },
      "org.access.give.reset.not_offered": {
        description: "AQU-2320: notice when choosing a place clears a role that kind of place does not have.",
        placeholders: {
          role: "Localized role label that was cleared, e.g. \"Project Lead\".",
          place: "Localized kind of place: organization, team, project, or language lane.",
        },
      },
      "org.access.give.reset.above_cap": {
        description: "AQU-2320: notice when choosing a place clears a role above the granter's own role there.",
        placeholders: {
          role: "Localized role label that was cleared.",
          cap: "Localized label of the granter's own role at that place.",
        },
      },
      "org.access.give.reset.above_invite_cap": {
        description: "AQU-2320: notice when an invitation clears a role above what an invitation may carry.",
        placeholders: { cap: "Localized label of the highest role an invitation carries there." },
      },
      "org.access.give.inviteCap": {
        description: "AQU-2880: first sentence of the line under the role list of the add-person popover and the Give access dialog when the chosen person is an email invitation. States the highest role an invitation carries at this kind of place. Followed in the same paragraph by org.access.give.inviteCapAfterAccept.",
        placeholders: { cap: "Localized label of the highest role an invitation carries there, e.g. \"Contributor\"." },
      },
      "org.access.give.inviteCapAfterAccept": {
        description: "AQU-2880: second sentence of that line — the way to give a role an invitation cannot carry, namely changing the person's role once they have accepted the invitation. Follows either org.access.give.inviteCap or org.access.give.reset.above_invite_cap in the same paragraph.",
        placeholders: { role: "Localized label(s) of the role(s) an invitation cannot carry there, comma-separated, e.g. \"Project Lead\"." },
      },
      "org.access.give.roleNeedsAccount": {
        description: "AQU-2880: reason shown in place of the one-line summary under a role in the add-person popover's role list when that role is disabled because the chosen person is an email invitation rather than an existing account. Short.",
      },
      "org.access.give.maintainerElsewhere": {
        description: "AQU-2880: hint under the role list of the add-person popover on a project or a language, telling the user that the Maintainer role is granted on the organization row or a team row, since people look for it here and a project does not offer it.",
      },
      "org.access.give.redundant": {
        description: "AQU-2320: What changes line when the person already holds this role or more at the place.",
        placeholders: {
          role: "Localized role label they already hold.",
          via: "Name of the place that already gives it (organization, team or project); never translated.",
        },
      },
      "org.access.give.gainsHere": {
        description: "AQU-2320: What changes line naming the role the person gets at the chosen place.",
        placeholders: {
          role: "Localized role label being given.",
          path: "Scope breadcrumb of the place, e.g. \"Biblica › Pattani › Spanish\"; never translated.",
        },
      },
      "org.access.give.replaces": {
        description: "AQU-2320: What changes line when the grant overwrites a row the person already holds at this place.",
        placeholders: { role: "Localized role label of the row being replaced." },
      },
      "org.access.give.raises": {
        description: "AQU-2320: What changes line grouping projects whose role goes up from one level to another.",
        placeholders: {
          from: "Localized role label before.",
          to: "Localized role label after.",
          count: "How many projects; also selects the plural form.",
        },
      },
      "org.access.give.lowers": {
        description: "AQU-2320: What changes line grouping projects whose role goes down from one level to another.",
        placeholders: {
          from: "Localized role label before.",
          to: "Localized role label after.",
          count: "How many projects; also selects the plural form.",
        },
      },
      "org.access.give.opens": {
        description: "AQU-2320: What changes line grouping projects the person could not open before and now opens.",
        placeholders: {
          count: "How many projects; also selects the plural form.",
          role: "Localized role label they open them with.",
        },
      },
      "org.access.give.futureProjects": {
        description: "AQU-2320: What changes line for a team grant: projects attached to the team later are opened too.",
        placeholders: { team: "The team's name; never translated." },
      },
      "org.access.give.inviteNote": {
        description: "AQU-2320: What changes line for an invitation to an email address.",
        placeholders: { email: "The invited email address; never translated." },
      },
      "org.access.give.done": {
        description: "AQU-2320: toast after access is given to an existing account.",
        placeholders: {
          name: "The person's name or username.",
          role: "Localized role label given.",
          path: "Scope breadcrumb of the place; never translated.",
        },
      },
      "org.access.give.invited": {
        description: "AQU-2320: toast after an invitation is sent from Give access.",
        placeholders: {
          email: "The invited email address; never translated.",
          role: "Localized role label the invitation carries.",
          path: "Scope breadcrumb of the place; never translated.",
        },
      },
      "org.access.people.everything": {
        description:
          "AQU-2319: Reaches cell when an organization Maintainer or Owner can open every place the reader can see.",
        placeholders: {
          teams: "Already-translated team count, such as \"2 teams\".",
          projects: "Already-translated project count, such as \"10 projects\".",
        },
      },
      "org.access.people.teamCount": {
        description: "AQU-2319: how many teams a person reaches, used inside the Everything sentence.",
        placeholders: { count: "Number of teams; also selects the plural form." },
      },
      "org.access.people.projectCount": {
        description: "AQU-2319: how many projects a person can open. Also the whole Reaches cell when that is the reach.",
        placeholders: { count: "Number of projects; also selects the plural form." },
      },
      "org.access.people.laneCount": {
        description: "AQU-2319: Reaches cell when the person can open language lanes and no whole project.",
        placeholders: { count: "Number of language lanes; also selects the plural form." },
      },
      "org.access.people.extraGrants": {
        description: "AQU-2319: after two place breadcrumbs in Granted at, how many further direct grants are not drawn.",
        placeholders: { count: "How many direct grants are hidden after the two that are shown." },
      },
      "org.access.people.filtersAriaLabel": {
        description: "AQU-2319: accessible name of the filter chips on the People lens. The chips themselves name each filter and its count.",
      },
      "org.access.people.openPersonAriaLabel": {
        description: "AQU-2319: accessible name of the link from a person on the People lens to the organization member list.",
        placeholders: { name: "The person's username, or the invited email when they have no account yet." },
      },
      "org.accessAudit.generatedAt": {
        description: "Print header on the access audit: when this copy of the report was generated.",
        placeholders: { when: "Localized date and time, already formatted. Not translated further." },
      },
      "org.accessAudit.teamMembership": {
        description: "One team in the access audit, with the role stored on that membership.",
        placeholders: {
          name: "The team's name. Not translated.",
          role: "Localized role label, e.g. \"Project Lead\".",
        },
      },
      "org.accessAudit.projectAccess": {
        description:
          "A project row in the access audit: the effective role and the grant path that produced it (direct, team, org-wide, creator, or platform admin).",
        placeholders: {
          role: "Localized role label, e.g. \"Contributor\".",
          source: "Localized name of the winning grant path, e.g. \"Team\" or \"Creator\".",
        },
      },
      "org.accessAudit.laneGrant": {
        description: "One lane grant under a project in the access audit, named by the lane's display name.",
        placeholders: {
          lane: "The lane's display name, e.g. \"French\". Not translated.",
          role: "Localized role label of the lane grant, e.g. \"Reviewer\".",
        },
      },
      "org.access.effective.creator": {
        description: "Effective role held because the person created the scope.",
        placeholders: { role: "Localized role label, e.g. \"Project Lead\"." },
      },
      "org.access.effective.platform": {
        description: "Effective role held as platform administrator.",
        placeholders: { role: "Localized role label, e.g. \"Project Lead\"." },
      },
      "org.access.inherited.tooltip": {
        description: "Tooltip on a disabled role control for an inherited grant.",
        placeholders: { path: "Scope breadcrumb such as \"Biblica ETT › biblica/bsb › Pattani Malay Bible\"; never translated." },
      },
      "org.access.inherited.link": {
        description: "Link beside a disabled inherited role control; goes to the scope where the grant lives.",
        placeholders: { path: "Scope breadcrumb such as \"Biblica ETT › biblica/bsb › Pattani Malay Bible\"; never translated." },
      },
      "org.access.inspector.guestOf": {
        description: "Member inspector header label for someone with no org membership.",
        placeholders: { org: "Organization name." },
      },
      "org.access.inspector.effectiveHere": {
        description: "Member inspector section heading: the role at the scope the inspector was opened from.",
        placeholders: { path: "Scope breadcrumb such as \"Biblica ETT › biblica/bsb › Pattani Malay Bible\"; never translated." },
      },
      "org.access.inspector.grantedBy": {
        description: "Who made a grant, inside a member inspector row.",
        placeholders: { name: "Display name of the granting user." },
      },
      "org.overview.showMoreProjects": {
        description:
          "Last-row control on the single-organization Overview's project table that expands the ten-project preview to reveal the remaining projects inline. Count is how many rows are still hidden, not the org total.",
        placeholders: { count: "Number of projects not currently shown." },
      },
      "org.egress.exportCount": {
        description: "Primary action on Data egress, showing how many selected files will be exported.",
        placeholders: { count: "Number of selected files; also selects the plural form." },
      },
      "org.egress.selectFile": {
        description: "Accessible name for one file-row selection checkbox.",
        placeholders: { file: "File name — not translated." },
      },
      "org.egress.selectedCount": {
        description: "Selection summary above the organization file inventory.",
        placeholders: {
          selected: "Number of selected files.",
          total: "Total number of files in the organization inventory.",
        },
      },
      "org.egress.options.lane": {
        description: "Accessible name for one target-lane checkbox in export options.",
        placeholders: { lane: "Target lane display label — not translated." },
      },
      "org.egress.options.estimate": {
        description: "Compact file-and-cell estimate at the bottom of Data egress options.",
        placeholders: {
          fileCount: "Already-localized file count, such as '2 files'.",
          cellCount: "Already-localized cell count, such as '40 cells'.",
        },
      },
      "org.egress.options.estimateAudio": {
        description: "Optional audio-duration suffix appended to the Data egress estimate.",
        placeholders: { minutes: "Rounded number of recorded-audio minutes." },
      },
      "org.egress.options.audioWav": {
        description:
          "Checkbox under the Data egress audio modes, shown only when 'Every clip separately' is " +
          "chosen. On re-encodes every clip as an uncompressed WAV file; off copies each clip in the " +
          "format it was saved in. '16-bit, 48 kHz, mono' is the technical audio format a broadcast " +
          "studio asks for — keep the numbers and units as they are.",
      },
      "org.egress.options.audioWavDescription": {
        description:
          "Help text under the convert-to-WAV checkbox in Data egress: the WAV files are for broadcast " +
          "delivery, and leaving the box unchecked keeps each clip as it was saved, which can mean a " +
          "compressed file or a lower sample rate, unless the clip is changed in the export anyway " +
          "(trimmed, cut, its own volume or fades, turned down so it does not pass full volume, or " +
          "damaged samples silenced).",
      },
      "org.egress.results.projectStatus": {
        description: "Live export progress line for one project in a multi-project organization export.",
        placeholders: {
          phase: "Localized current export phase.",
          project: "Project name — not translated.",
          current: "One-based current project number.",
          total: "Total number of projects being exported.",
          cached: "Localized cached suffix, or an empty string.",
        },
      },
      "org.egress.results.phaseStatus": {
        description: "Live organization-level packaging status after all individual projects finish.",
        placeholders: { phase: "Localized current export phase." },
      },
      "org.egress.results.failed": {
        description: "Terminal Data egress error message.",
        placeholders: { message: "Verbatim technical failure reason." },
      },
      "org.egress.results.entryCount": {
        description: "Number of archive entries produced for one project.",
        placeholders: { count: "Number of produced archive entries; also selects the plural form." },
      },
      "org.egress.results.skipped": {
        description: "Transparency line naming one skipped export scope and its reason.",
        placeholders: {
          scope: "File, lane, source, or audio scope identifier — not translated.",
          reason: "Verbatim skip reason from the export engine or server.",
        },
      },
      "org.egress.results.noteLine": {
        description:
          "Transparency line under a project's export results carrying one file's caveat — e.g. that a source document is not the byte-exact original upload. Only the leading word is translatable copy.",
        placeholders: {
          file: "File name — not translated.",
          note: "Verbatim caveat from the export engine.",
        },
      },
      "org.switcher.triggerAriaLabel": {
        description:
          "Accessible name for the sidebar button that opens the org switcher dropdown. {org} is the currently selected organization's name (or 'All organizations'/'Workspace').",
        placeholders: { org: "Name of the currently active organization, or the fallback label if unnamed." },
      },
      "org.switcher.searchAriaLabel": {
        description:
          "Accessible name for the org-switcher's search input. The visible placeholder for the same field ends in an ellipsis; this accessible name must not, per the catalog's ellipsis convention for screen readers.",
      },
      "org.switcher.clearSearchAriaLabel": {
        description: "Accessible name for the small × button that clears the org-switcher search field.",
      },
      "org.switcher.retryOrganizationsAriaLabel": {
        description:
          "Accessible name for the button shown in place of the org switcher when loading the caller's member organizations failed.",
      },
      "org.switcher.retrySharedOrganizationsAriaLabel": {
        description:
          "Accessible name for the retry control shown when loading the project directory that backs shared/guest organizations failed. Used both when it replaces the whole switcher (no member orgs) and on the inline retry row inside the open dropdown (member orgs still shown).",
      },
      "org.switcher.searchFailed": {
        description:
          "Empty-state copy in the org switcher when a server-side organization search failed. Distinct from the member-list load failure, which replaces the whole switcher with a retry affordance.",
      },
      "org.switcher.pinAriaLabel": {
        description:
          "AQU-2886: accessible name for the pin control on an org-switcher row, which lifts that organization into the pinned section at the top of the list. {org} is the organization's own name — never translated. The visible right-click menu item for the same action is org.switcher.pinToTop.",
        placeholders: { org: "The organization's name, as it is shown on the row." },
      },
      "org.switcher.unpinAriaLabel": {
        description:
          "AQU-2886: accessible name for the same control on a row that is already pinned; pressing it returns the organization to its alphabetical place. {org} is the organization's own name — never translated.",
        placeholders: { org: "The organization's name, as it is shown on the row." },
      },
      "org.laneChips.tooltip": {
        description:
          "Tooltip on a per-lane progress chip on the org project table (OrgHome). {label} is the lane's display name (a target language or a lane tag); {pct} is an already-locale-formatted, bidi-isolated percentage string like '31%' — do not add another '%' sign.",
        placeholders: {
          label: "Lane display name (target language or lane tag) — not translated, may be a language name.",
          pct: "Pre-formatted percentage string (e.g. '31%'), already locale-aware and bidi-isolated.",
        },
      },
      "org.laneChips.ariaLabel": {
        description:
          "Accessible name for a per-lane progress chip, read by screen readers in place of the chip's compact visual layout. Same {label}/{pct} semantics as org.laneChips.tooltip.",
        placeholders: {
          label: "Lane display name (target language or lane tag) — not translated, may be a language name.",
          pct: "Pre-formatted percentage string (e.g. '31%'), already locale-aware and bidi-isolated.",
        },
      },
      "org.orgHome.pendingInvitations.invitedByAs": {
        description:
          "Text before the role badge in a Pending invitations row on OrgHome: '{username} as <role badge>'. {username} is the inviter's username, rendered verbatim.",
        placeholders: { username: "Username of the person who sent the invite — not translated." },
      },
      "org.orgHome.pendingInvitations.expiresOn": {
        description:
          "Trailing clause on a Pending invitations row, shown only when the invite has an expiry: ' · expires {date}'. {date} is already locale-formatted.",
        placeholders: { date: "Already locale-formatted expiry date string." },
      },
      "org.orgHome.dueDate": {
        description:
          "Capitalised, standalone \"Due <date>\": the second line of the project-row deadline tooltip on OrgHome, and (AQU-2294) the visible due date on an assignment row in the org Overview's team-workload rollup, where it sits beside org.workloadRollup.assignedDate.",
        placeholders: { date: "Already-formatted deadline date (e.g. 'Jan 1, 2020')." },
      },
      "org.projectStatus.onTrack": {
        description:
          "Status of a project with no late dates and recent work, in the Status column of the projects table.",
      },
      "org.projectStatus.behindPlan": {
        description:
          "Status of a project whose own deadline is still ahead, but some of whose planned books or chapters are past their target dates. Must differ from Overdue.",
      },
      "org.projectStatus.archived": {
        description:
          "Status of a project that was archived, in the Status column of the projects table. Describes a project.",
      },
      "org.orgHome.table.noTextToTranslateAria": {
        description:
          "Accessible name of the em dash shown in a project row's Translated cell when every language of the project delivers audio, so there is no text to translate.",
      },
      "org.laneChips.recordedTooltip": {
        description:
          "Tooltip on a per-lane progress chip for a language that delivers audio: the share of its lines that have a recording. Same {label}/{pct} semantics as org.laneChips.tooltip.",
        placeholders: {
          label: "Lane display name (target language or lane tag) — not translated, may be a language name.",
          pct: "Pre-formatted percentage string (e.g. '31%'), already locale-aware and bidi-isolated.",
        },
      },
      "org.laneChips.recordedAriaLabel": {
        description:
          "Accessible name for a per-lane progress chip of a language that delivers audio. Same {label}/{pct} semantics as org.laneChips.tooltip.",
        placeholders: {
          label: "Lane display name (target language or lane tag) — not translated, may be a language name.",
          pct: "Pre-formatted percentage string (e.g. '31%'), already locale-aware and bidi-isolated.",
        },
      },
      "org.orgHome.pctRecorded": {
        description:
          "Accessible name for a language's progress figure when that language delivers audio: the share of its lines that have a recording.",
        placeholders: { pct: "Whole-number recorded percentage, e.g. 40." },
      },
      "org.orgHome.pctTranslated": {
        description:
          "Percentage-translated figure on OrgHome — used both as the org-card summary line ('{pct}% translated') and as the accessible name for a project row's translated-percent cell.",
        placeholders: { pct: "Whole-number translated percentage, e.g. 40." },
      },
      "org.orgHome.pctValidated": {
        description:
          "Percentage-validated figure on OrgHome — used both as the org-card summary line ('{pct}% validated') and as the accessible name for a project row's validated-percent cell.",
        placeholders: { pct: "Whole-number validated percentage, e.g. 20." },
      },
      "org.orgHome.pctTextValidated": {
        description:
          "A language's validated-TEXT figure on the rows that carry no column " +
          "headings — the project overview's archived languages, and the org projects " +
          "table's expanded per-language rows. Unlike the Languages table's 'Text " +
          "Validated' header this one names itself in a short lower-case phrase after " +
          "the percentage. 'text' distinguishes it from the audio figure beside it " +
          "(org.orgHome.pctAudioValidated) — the share of the language's lines whose " +
          "TRANSLATION a reviewer has signed off, not its recordings. Shown only for a " +
          "language that delivers text.",
        placeholders: { pct: "Whole-number text-validated percentage, e.g. 20." },
      },
      "org.orgHome.pctAudioValidated": {
        description:
          "A language's approved-RECORDINGS figure on the rows that carry no column " +
          "headings, the twin of org.orgHome.pctTextValidated and shown only for a " +
          "language that owes audio. 'audio' distinguishes it from the text figure " +
          "beside it — the share of the language's lines whose RECORDING a reviewer has " +
          "approved, not its translations.",
        placeholders: { pct: "Whole-number audio-validated percentage, e.g. 20." },
      },
      "org.orgHome.organizationsPanel.countFraction": {
        description:
          "Subheading under 'Organizations' on the all-orgs dashboard, showing how many of the caller's organizations match the current filter: '{shown} of {total}'.",
        placeholders: {
          shown: "Count of organizations currently visible after filtering.",
          total: "Total count of organizations the caller belongs to.",
        },
      },
      "org.orgHome.organizationsPanel.projectCount": {
        description:
          "Project count shown under an organization's name in the all-orgs org list (e.g. '3 " +
          "projects'), also reused on a TeamsList team card paired with org.teamsList.memberCount.",
        placeholders: {
          count: "How many projects are being counted; also selects the plural form.",
        },
      },
      "org.orgHome.organizationsPanel.filterAria": {
        description:
          "Accessible name for the search input that filters the all-orgs organization list by name. The visible placeholder for the same field ends in an ellipsis; this accessible name must not.",
      },
      "org.orgHome.projectsPanel.clearFilterAria": {
        description: "Accessible name for the small × button that clears the project-list search field.",
      },
      "org.orgHome.projectsPanel.statusFilterAria": {
        description:
          "Accessible name for the project status filter control (All / Stalled / Overdue / Needs attention) on OrgHome.",
      },
      "org.orgProjectsPage.updatedFilter.lastDays": {
        description:
          "Option label for one of the fixed recency windows in the Updated submenu of the org Projects page's combined Sort by menu.",
        placeholders: {
          days: "Length of the recency window in days — one of the fixed buckets 7, 30 or 90.",
        },
      },
      "org.orgHome.originFilter.aria": {
        description:
          "Accessible name for the All / Shared / Org tabs that filter the all-orgs projects table by whether a project comes from an organization the caller belongs to or was shared with them. The Org tab is omitted when the caller has no organization memberships.",
      },
      "org.orgHome.projectsPanel.sortProjectsAria": {
        description: "Accessible name for the 'Sort by' project-lens select control on OrgHome.",
      },
      "org.orgHome.projectsPanel.sortAria": {
        description: "Accessible name for the wrapper around the 'Sort by' label and project-lens select on OrgHome.",
      },
      "org.orgHome.table.audioPctAria": {
        description: "Accessible name for a project row's 'has audio' percent cell in the project table.",
        placeholders: { pct: "Whole-number audio-coverage percentage, e.g. 50." },
      },
      "org.guestOrgHome.orgFallbackWithId": {
        description:
          "Heading fallback on the guest-org projects page when the org's name hasn't loaded yet but its id is known.",
        placeholders: { id: "Numeric id of the guest organization." },
      },
      "org.guestOrgHome.description": {
        description:
          "Subheading on the guest-org projects page explaining the caller's guest access: they can see this org's shared projects but aren't a member of the organization itself.",
        placeholders: { orgName: "Display name of the guest organization — not translated." },
      },
      "org.guestOrgHome.emptyTitle": {
        description: "Empty-state title on the guest-org projects page when no projects in the guest org are shared with the caller.",
        placeholders: { orgName: "Display name of the guest organization — not translated." },
      },
      "org.membersPage.directGrantRemoved": {
        description:
          "Revoke-all result message: the member's direct grant was removed. Rendered via RichMessage with {username} in bold.",
        placeholders: { username: "The member's username — not translated." },
      },
      "org.membersPage.noDirectGrantToRemove": {
        description:
          "Revoke-all result message when the member had no direct grant to begin with. Rendered via RichMessage with {username} in bold.",
        placeholders: { username: "The member's username — not translated." },
      },
      "org.membersPage.revokeAllExplanation": {
        description:
          "Explains the scope of the revoke-all action above the typed-confirmation input. Rendered via RichMessage with {username} in bold.",
        placeholders: { username: "The member's username — not translated." },
      },
      "org.membersPage.currentGrantPathsFor": {
        description: "Heading above the list of grant paths (direct/org/team/creator) in the revoke-all dialog.",
        placeholders: { username: "The member's username — not translated." },
      },
      "org.membersPage.typeToConfirm": {
        description:
          "Instruction above the typed-confirmation input for revoke-all. Rendered via RichMessage with {username} in bold.",
        placeholders: { username: "The exact username the caller must type to confirm — not translated." },
      },
      "org.membersPage.changeRoleAria": {
        description:
          "Accessible name for a member row's role-change select trigger. The visible content is only the current role's name, so this is the only place a screen reader is told what the control does.",
      },
      "org.membersPage.inviteRecipientNote": {
        description:
          "Fine print under a freshly issued invite link, naming the role the recipient will join as.",
        placeholders: { role: "The invite's role display name (e.g. 'Contributor'), already localized, or a generic fallback." },
      },
      "org.teamsList.noTeamsMatchQuery": {
        description: "Empty-state title on TeamsList when a search query matches no team by name.",
        placeholders: { query: "The search text the user typed — rendered verbatim, not translated." },
      },
      "org.teamsList.sortByAriaLabel": {
        description: "Accessible name for the TeamsList sort-order select control.",
      },
      "org.teamsList.visibilityFilterAriaLabel": {
        description:
          "Accessible name for the All / Internal only / Public only segmented button group that filters TeamsList by visibility.",
      },
      "org.teamsList.memberCount": {
        description:
          "Member-count line on a team card in TeamsList (e.g. '3 members'), paired with " +
          "org.orgHome.organizationsPanel.projectCount's project count.",
        placeholders: { count: "How many members belong to the team; also selects the plural form." },
      },
      "org.teamDetail.deleteConfirmTitle": {
        description: "Title of the confirm-delete dialog for a team, naming the team about to be deleted.",
        placeholders: { name: "The team's name — not translated." },
      },
      "org.teamDetail.accessLevelDefinitionsAriaLabel": {
        description:
          "Accessible name for the small '?' help affordance next to the Members heading on TeamDetail, whose tooltip lists every access-level description.",
      },
      "org.teamDetail.removeAriaLabel": {
        description:
          "Accessible name for a 'remove' control on TeamDetail — used both for a staged-member chip's × button and for a team member row's Remove action. {name} is whichever person's username is being removed.",
        placeholders: { name: "Username of the person the control removes — not translated." },
      },
      "org.teamDetail.outsideOrgScopeWithProjects": {
        description:
          "AQU-2238: scope sentence under the 'invite someone outside the organization' field in the team add-member dialog, naming exactly what the guest will and won't reach (AQU-1030). {projects} is the team's attached projects. The no-project wording is a separate key.",
        placeholders: { projects: "The team's attached project names, joined as a localized list — project names are not translated." },
      },
      "org.teamDetail.addErrorPrefix": {
        description:
          "Prefix before the failure detail when adding one or more team members partially fails. {error} is a pre-built, comma-joined list of '<username> (<reason>)' entries.",
        placeholders: { error: "Comma-joined list of usernames with their per-person failure reason." },
      },
      "org.teamDetail.roleForAriaLabel": {
        description:
          "Accessible name for a role-picker select trigger on TeamDetail — used both for a team member's org-role picker and a team's per-project role picker. {name} names whichever person or project the picker is for.",
        placeholders: { name: "Username (member picker) or project name (project picker) — not translated." },
      },
      "org.teamDetail.teamRoleColumn": {
        description: "Column header on TeamDetail's members table for the member's role within this team.",
      },
      "org.teamDetail.teamRoleInherit": {
        description:
          "Team-role option meaning the member has no team-wide role and gets access only from each attached project's team grant.",
      },
      "org.teamDetail.teamRoleForAriaLabel": {
        description: "Accessible name for a member's team-role picker on TeamDetail.",
        placeholders: { name: "Username of the team member — not translated." },
      },
      "org.teamDetail.teamRoleUpdateFailed": {
        description: "Toast title when saving a member's team role fails.",
      },
      "org.teamDetail.orgLevelRoleAriaLabel": {
        description:
          "Accessible name for the read-only org-level role badge shown to non-owners on a team member row (owners see an editable picker instead).",
        placeholders: { role: "The member's role display name, already localized (or the 'Unknown' fallback)." },
      },
      "org.teamDetail.removeMaintainersOnlyAriaLabel": {
        description:
          "Accessible name for the disabled Remove affordance shown to a non-maintainer on a team member row, explaining in the name itself why it's inert.",
        placeholders: { username: "Username of the team member the disabled control would remove — not translated." },
      },
      "org.teamDetail.lockedOrgRoleTooltip": {
        description:
          "Tooltip on the read-only org-level role badge (non-owners), explaining what the role grants and that only an org owner can change it. {description} is one of the seven per-role description strings (org.teamDetail.roleDescription*), or the 'unknown role' fallback, both already localized.",
        placeholders: { description: "Already-localized role description sentence, or the 'unknown role' fallback." },
      },
      "org.teamDetail.projectToAttachAriaLabel": {
        description: "Accessible name for the project-picker select trigger in TeamDetail's attach-project row.",
      },
      "org.teamDetail.grantedRoleAriaLabel": {
        description: "Accessible name for the role-picker select trigger in TeamDetail's attach-project row.",
      },
      "org.teamDetail.detachAriaLabel": {
        description: "Accessible name for the Detach control on a team's project row.",
        placeholders: { name: "The project's name — not translated." },
      },
      "org.teamDetail.selectedCount": {
        description:
          "Trigger label for the multi-select org-member combobox once at least one person is staged (e.g. '2 selected'). Shown instead of org.teamDetail.searchMembersPlaceholder.",
        placeholders: { count: "How many people are currently staged; also selects the plural form." },
      },
      "org.teamDetail.membersToAddAriaLabel": {
        description: "Accessible name for the multi-select org-member combobox trigger in TeamDetail's add-member dialog.",
      },
      "org.teamDetail.searchOrgMembersAriaLabel": {
        description:
          "Accessible name for the org-member search input inside the add-member combobox popover. The visible placeholder for the same field ends in an ellipsis; this accessible name must not, per the catalog's ellipsis convention for screen readers.",
      },
      "org.teamDetail.orgMembersGroupAriaLabel": {
        description: "Accessible name for the checkbox list of available org members inside the add-member combobox popover.",
      },
      "org.memberAccessPanel.projectsWithAccessCount": {
        description:
          "Summary shown next to a member's name in the effective-access panel, counting projects with an explicit (direct/team/creator) grant beyond their org role.",
        placeholders: { count: "How many projects the member has explicit access to; also selects the plural form." },
      },
      "org.memberAccessPanel.orgRoleNoProjectAccessNote": {
        description:
          "Trailing clause after 'Org role: Contributor' (or Viewer / Project Lead) on the member access panel (AQU-1107). Explains that this org membership does not open projects; the next sentence tells the owner to add the person to a project or team.",
      },
      "org.memberAccessPanel.teamGrantLabel": {
        description:
          "Label prefix on a per-project access badge, naming the team whose grant contributes to the resolved role. Followed by the role name (e.g. 'team Translators: Contributor').",
        placeholders: { name: "The team's name — not translated." },
      },
      "org.memberAccessPanel.viaTeamLabel": {
        description:
          "One entry in the comma-joined 'Also via …' note listing non-direct grant paths for a project, naming a contributing team.",
        placeholders: { name: "The team's name — not translated." },
      },
      "org.memberAccessPanel.alsoViaNote": {
        description:
          "Note below a project's access badges listing every non-direct grant path (team/org/creator) that still applies after a direct grant is revoked.",
        placeholders: { paths: "Comma-joined, already-localized list of contributing grant paths (e.g. 'team \"Translators\", org role')." },
      },
      "org.memberActivityPanel.heading": {
        description: "Panel heading naming which member's activity is being shown.",
        placeholders: { username: "The member's username — not translated." },
      },
      "org.memberActivityPanel.closeAriaLabel": {
        description: "Accessible name for the × button that closes the member activity panel.",
      },
      "org.memberActivityPanel.loadErrorFor": {
        description: "Error message shown when a member's activity fails to load.",
        placeholders: { username: "The member's username — not translated." },
      },
      "org.projectOverview.moreActionsAria": {
        description:
          "Accessible name for the icon-only overflow (⋯) button in the project header that opens the archive/download/lifecycle menu.",
      },
      "org.projectOverview.customizeStatsAria": {
        description:
          "Accessible name for the small 'Customize' control above the Progress card's stat tiles, which opens a menu to show/hide individual stat widgets.",
      },
      "org.projectOverview.filterFilesAria": {
        description:
          "Accessible name for the text input that filters the per-file breakdown list by file name. The visible placeholder for the same field ends in an ellipsis; this accessible name must not.",
      },
      "org.projectOverview.sortFilesByAria": {
        description: "Accessible name for the dropdown that chooses the sort order of the per-file breakdown list.",
      },
      "org.projectOverview.pmGrantsProjectLeadAriaLabel": {
        description:
          "Accessible name for the small circled-i button beside the 'Project manager' heading on the project overview. It appears while a project manager is set, and clicking it expands a sentence explaining that naming a project manager also makes them a Project Lead.",
      },
      "org.projectOverview.fileListActionsAria": {
        description:
          "Accessible name for the icon-only overflow (⋯) button beside the file-list filter/sort controls. Distinct from org.projectOverview.moreActionsAria, which names the project-header overflow.",
      },
      "org.projectOverview.copyCsvCopied": {
        description:
          "Success toast shown after Copy CSV writes the filtered file list to the clipboard. The menu item itself stays labeled Copy CSV.",
      },
      "org.projectOverview.filesListAria": {
        description:
          "Accessible name for the list element wrapping the per-file breakdown rows, distinguishing it from other lists on the page for screen-reader navigation.",
      },
      "org.projectOverview.sectionBreakdownAria": {
        description:
          "Accessible name for the list of a file's flat section rows, shown when a file's row is expanded and its structure isn't chapter-shaped.",
      },
      "org.projectOverview.chapterBreakdownAria": {
        description:
          "Accessible name for the list of a file's book/chapter rollup rows, shown when a file's row is expanded.",
      },
      "org.projectOverview.filesHeadingTruncated": {
        description:
          "Heading over the per-file breakdown list when more files exist than the display cap, e.g. 'Files (top 12 of 16)'.",
        placeholders: {
          cap: "The maximum number of file rows shown before truncation.",
          total: "The total number of files matching the current filter.",
        },
      },
      "org.projectOverview.filesHeadingCount": {
        description:
          "Heading over the per-file breakdown list when every matching file is shown, e.g. 'Files (16)'.",
        placeholders: { count: "The number of files matching the current filter." },
      },
      "org.projectOverview.noFilesMatch": {
        description:
          "Empty state shown below the file filter/sort controls when the typed filter query matches no files.",
        placeholders: { query: "The text the user typed into the file-name filter box, echoed back verbatim." },
      },
      "org.projectOverview.expandFileAria": {
        description:
          "Accessible name for the chevron button that expands a file row to show its chapter/verse progress rollup.",
        placeholders: { fileName: "The file's display name — not translated." },
      },
      "org.projectOverview.collapseFileAria": {
        description:
          "Accessible name for the same chevron button as org.projectOverview.expandFileAria, once the row is already expanded.",
        placeholders: { fileName: "The file's display name — not translated." },
      },
      "org.projectOverview.fileStatsAria": {
        description:
          "Accessible name for a file row's compact numeric summary (filled/approved/total/words), which otherwise renders as bare tabular numbers with only a tooltip explaining them.",
        placeholders: {
          filled: "Number of cells filled in this file.",
          approved: "Number of cells approved in this file.",
          total: "Total number of cells in this file.",
          words: "Total word count in this file.",
        },
      },
      "org.projectOverview.downloadOriginalAria": {
        description:
          "Accessible name for the icon-only button on a project-overview imported-originals row that downloads the exact original imported file.",
        placeholders: { fileName: "The file's display name — not translated." },
      },
      "org.projectOverview.downloadOriginals": {
        description:
          "Button on the project-overview imported-originals card that downloads every stored original as a zip. Distinct from Download CSV, which is the plan progress table.",
      },
      "org.projectOverview.importedOriginalsHeading": {
        description:
          "Heading of the project-overview card that lists imported source files a PM can download as originals. Distinct from the Plan board, which is progress, not assets.",
      },
      "org.projectOverview.importedOriginalsListAria": {
        description:
          "Accessible name for the list of imported original files on the project overview, distinguishing it from the plan and team lists.",
      },
      "org.projectOverview.moreFilesShowAll": {
        description: "Link below the per-file breakdown list that reveals the files hidden past the display cap.",
        placeholders: { count: "The number of additional files not currently shown." },
      },
      "org.projectOverview.openAssignmentsStat": {
        description:
          "Compact stat beside a teammate's progress bar in the Team card: how many assignments are still open, and what percent of their assigned cells are done.",
        placeholders: {
          count: "The teammate's number of open (incomplete) assignments.",
          percent:
            "The teammate's completion percentage, already formatted with a '%' sign and bidi-isolated for RTL locales.",
        },
      },
      "org.projectOverview.viewActivityAria": {
        description:
          "Accessible name for the small button on a Team-card row that expands a teammate's recent-activity detail panel.",
        placeholders: { username: "The teammate's username — not translated." },
      },
      "org.projectOverview.versesAria": {
        description:
          "Accessible name for the grid of verse cells shown when a chapter row is expanded in a file's chapter/verse rollup.",
        placeholders: { chapter: "The chapter's reference label, e.g. 'GEN 1' — not translated." },
      },
      "org.projectOverview.chaptersAria": {
        description:
          "Accessible name for the list of chapter rows shown when a book row is expanded in a file's chapter/verse rollup.",
        placeholders: { book: "The book's short code, e.g. 'GEN' — not translated." },
      },
      "org.projectOverview.audioRecordedSummary": {
        description:
          "One-line summary below the audio progress bar in the Progress card, naming the total recorded time and what share of cells have audio.",
        placeholders: {
          minutes: "Total recorded minutes, as a plain localized number.",
          percent:
            "Percentage of cells with audio, already formatted with a '%' sign and bidi-isolated for RTL locales.",
        },
      },
      "org.projectLifecycle.toggleInProgressError": {
        description:
          "Error shown if a freeze/reactivate click lands while the previous toggle for " +
          "the same project is still in flight — a fast-double-click guard, not a normal " +
          "outcome.",
      },
      "org.actionGate.deniedTooltip": {
        description:
          "Generic disabled-button tooltip from actionGateProps() — not currently wired " +
          "into any UI (see key comment). {minRole} is passed through by the caller as-is; " +
          "existing callers pass the canonical machine-readable role name (lowercase, " +
          "underscored, e.g. 'project_lead') rather than a translated display label, which " +
          "is a pre-existing gap in this helper, not something to fix here — do not " +
          "translate the substituted value.",
        placeholders: {
          minRole: "Minimum role name required for the gated action, passed through verbatim.",
        },
      },
      "org.role.descriptionViewer": {
        description:
          "Capability blurb under 'Viewer' in RoleSelect and similar role pickers — the " +
          "sentence explaining what this role can and can't do, distinct from the shorter " +
          "common.role.viewerDescription used elsewhere (see the ROLE_INFO doc comment in " +
          "src/lib/frontier/roles.ts).",
      },
      "org.role.descriptionCommenter": {
        description: "Same shape as org.role.descriptionViewer, for the Commenter role.",
      },
      "org.role.descriptionReviewer": {
        description: "Same shape as org.role.descriptionViewer, for the Reviewer role.",
      },
      "org.role.descriptionContributor": {
        description: "Same shape as org.role.descriptionViewer, for the Contributor role.",
      },
      "org.role.descriptionProjectLead": {
        description: "Same shape as org.role.descriptionViewer, for the Project Lead role.",
      },
      "org.role.descriptionMaintainer": {
        description: "Same shape as org.role.descriptionViewer, for the Maintainer role.",
      },
      "org.role.descriptionOwner": {
        description: "Same shape as org.role.descriptionViewer, for the Owner role.",
      },
      "org.sync.versionConflictError": {
        description:
          "Fallback error for a settings-save 409 response whose body doesn't carry the " +
          "expected latest-state payload, so the normal 'reload the winning version' " +
          "conflict flow can't run — the reader's only recourse is a manual reload and " +
          "retry. Shared verbatim by the org-settings and project-settings save paths.",
      },
      "org.exportSettings.deliverablesGroupLabel": {
        description:
          "Heading of the settings group that holds the export-permission control on an organization's export settings page. A short plural noun for the finished files a team hands over to whoever commissioned the work — the exported documents themselves, not the act of exporting them.",
      },
      "org.exportSettings.whoCanExportLabel": {
        description:
          "Label for the dropdown that sets the lowest team role allowed to export files from any project in this organization, and also the name read aloud for that dropdown by screen readers. A question-shaped noun phrase with no question mark — it names the choice rather than asking one, so avoid turning it into a full question.",
      },
      "org.exportSettings.whoCanExportSummary": {
        description:
          "The one short line always shown under 'Who can export' on the organization's Security settings page, beside the dropdown of roles. It says the chosen role and every role above it can export the finished files of any project in this organization. Keep it to one short line.",
      },
      "org.exportSettings.whoCanExportInfo": {
        description:
          "The longer explanation that opens beneath 'Who can export' when the reader clicks the small (i) beside its title, addressed to the administrator making the choice. Two sentences: the first says what moving the role down or up achieves, the second warns that two spreadsheet formats are produced entirely inside the reader's own browser and so cannot be blocked by this setting. CSV and TSV are file-format names and stay exactly as they are.",
      },
      "org.exportSettings.ownersOnlyPolicyNote": {
        description:
          "Sentence explaining that the export-permission dropdown is not editable by this reader, because changing it is reserved for owners of the organization. Shown as quiet helper text under the dropdown for anyone below that level, and shown again as an error message when a save is refused for the same reason. A complete sentence stating a rule, not an instruction to the reader.",
      },
      "org.exportSettings.roleOptionPlain": {
        description:
          "One entry in the export-permission dropdown, for the two roles that need no further explanation (contributor and project lead). Just the role's own name, with no level number (AQU-2261).",
        placeholders: {
          role: "The role's already-translated display name, resolved from common.role.* — do not translate it again here.",
        },
      },
      "org.exportSettings.roleOptionViewer": {
        description:
          "The lowest entry in the export-permission dropdown. Same shape as org.exportSettings.roleOptionPlain, with a note after the dash saying that choosing it lets everyone who can open the project export from it — i.e. the most permissive setting.",
        placeholders: {
          role: "The role's already-translated display name, resolved from common.role.* — do not translate it again here.",
        },
      },
      "org.exportSettings.roleOptionMaintainer": {
        description:
          "Entry in the export-permission dropdown for the level a new organization starts on. Same shape as org.exportSettings.roleOptionPlain, with a one-word note after the dash marking it as the value in force unless somebody changes it.",
        placeholders: {
          role: "The role's already-translated display name, resolved from common.role.* — do not translate it again here.",
        },
      },
      "org.exportSettings.roleOptionOwner": {
        description:
          "The highest entry in the export-permission dropdown. Same shape as org.exportSettings.roleOptionPlain, with a note after the dash saying this choice narrows exporting to the fewest people — the opposite end of the ladder from org.exportSettings.roleOptionViewer.",
        placeholders: {
          role: "The role's already-translated display name, resolved from common.role.* — do not translate it again here.",
        },
      },
      "org.orgSettings.noSessionError": {
        description:
          "Error result surfaced in place of a save-confirmation when useOrgSettings' " +
          "patch()/requestPromotion() is called with no signed-in session or no resolved " +
          "org id — a mount-order race, not a normal user action. Rare in practice; " +
          "callers that show it should also offer a retry.",
      },
      "org.exportSettings.saveFailedFallback": {
        description:
          "Error shown under the export-permission dropdown when saving the new setting failed and the server gave no explanation of its own — the setting is unchanged and the reader can simply try again. A complete sentence in the product's voice.",
      },
      "org.egressSettings.whoCanEgressLabel": {
        description:
          "Label for the dropdown that sets the lowest organization role allowed to open the Data egress page (the organization-wide bulk download), and also the name read aloud for that dropdown by screen readers. A question-shaped noun phrase with no question mark — it names the choice rather than asking one. 'Data egress' is the page's own title (org.egress.title) and must match it.",
      },
      "org.egressSettings.whoCanEgressSummary": {
        description:
          "The one short line always shown under 'Who can use Data egress' on the organization's Security settings page, beside the dropdown of roles. It says the chosen role and every role above it can download all of this organization's projects together as a single archive file. Keep it to one short line.",
      },
      "org.egressSettings.whoCanEgressInfo": {
        description:
          "The longer explanation that opens beneath 'Who can use Data egress' when the reader clicks the small (i) beside its title. It names the page this setting opens ('Data egress' is that page's own title, org.egress.title, and must match it), then makes two statements: owners always have access whatever role is chosen, and each project's separate export setting still decides what the archive can contain.",
      },
      "org.egressSettings.ownersOnlyPolicyNote": {
        description:
          "Sentence explaining that the Data-egress permission dropdown is not editable by this reader, because changing it is reserved for owners of the organization. Shown as quiet helper text under the dropdown and again as an error when a save is refused for the same reason. A complete sentence stating a rule, not an instruction to the reader.",
      },
      "org.egressSettings.roleOptionViewer": {
        description:
          "The lowest entry in the Data-egress permission dropdown. Same shape as org.exportSettings.roleOptionPlain, with a note after the dash saying that choosing it lets everyone with project access use Data egress — the most permissive setting.",
        placeholders: {
          role: "The role's already-translated display name, resolved from common.role.* — do not translate it again here.",
        },
      },
      "org.egressSettings.roleOptionOwner": {
        description:
          "The highest entry in the Data-egress permission dropdown. Same shape as org.exportSettings.roleOptionPlain, with a one-word note after the dash marking it as the value in force unless somebody changes it — for this setting the owner level is the default, unlike the export dropdown where maintainer is.",
        placeholders: {
          role: "The role's already-translated display name, resolved from common.role.* — do not translate it again here.",
        },
      },
      "org.egressSettings.saveFailedFallback": {
        description:
          "Error shown under the Data-egress permission dropdown when saving the new setting failed and the server gave no explanation of its own — the setting is unchanged and the reader can simply try again. A complete sentence in the product's voice.",
      },
      "org.setupChecklist.dismissAriaLabel": {
        description:
          "Accessible name for the small × button that permanently dismisses the org-setup checklist for this org.",
      },
      "org.setupChecklist.progress": {
        description:
          "Small status line under the checklist heading, counting completed onboarding steps out of the total (currently always 2).",
        placeholders: {
          done: "How many of the checklist's steps are complete.",
          total: "Total number of steps in the checklist.",
        },
      },
      "org.routeGate.missingBody": {
        description:
          "Body text of the not-found state shown for an org id the caller can't access or that doesn't exist.",
        placeholders: { orgId: "The numeric organization id from the URL — not translated." },
      },
      "org.inviteByEmail.sentToEmail": {
        description:
          "Success status line shown after minting a targeted org invite, naming the email it was sent to.",
        placeholders: { email: "The invitee's email address, exactly as entered — not translated." },
      },
      "org.externalCollaborators.revokeAriaLabel": {
        description:
          "Accessible name for the icon-only button that revokes one external collaborator's direct grant on one project.",
        placeholders: {
          username: "The collaborator's username — not translated.",
          project: "The project's display name — not translated.",
        },
      },
      "org.externalCollaborators.viaSourceLabel": {
        description:
          "Small trailing label on a grant badge for a non-revocable grant (not a direct override), explaining how access was obtained.",
        placeholders: {
          source: "Machine-readable grant source ('group' or 'creator') — not translated, shown as-is.",
        },
      },
      "org.membersPage.orgPage.pageDescriptionPrefix": {
        description:
          "First fragment of the page subheading on the org Members page, immediately followed by the organization's name (rendered in bold, not through this catalog) and then org.membersPage.orgPage.pageDescriptionSuffix. English word order ('People in <Org Name>. Org-level roles…') may not fit every language — flag for review if your language needs the name repositioned.",
      },
      "org.membersPage.orgPage.tabsAriaLabel": {
        description: "Accessible name for the Roster/Matrix tab list on the org Members page.",
      },
      "org.membersPage.orgPage.invitedByLabel": {
        description:
          "Trailing byline on a pending-invite row, naming who sent it.",
        placeholders: {
          username: "The inviter's username — not translated — or the localized org.membersPage.orgPage.unknownInviter fallback.",
        },
      },
      "org.membersPage.orgPage.expiresInDays": {
        description:
          "Expiry countdown on a pending-invite row when more than a day remains, e.g. 'expires in 3 days'.",
        placeholders: { count: "Whole number of days until the invite expires; also selects the plural form." },
      },
      "org.membersPage.orgPage.expiresInHours": {
        description:
          "Expiry countdown on a pending-invite row when less than a day but at least an hour remains.",
        placeholders: { count: "Whole number of hours until the invite expires; also selects the plural form." },
      },
      "org.membersPage.orgPage.expiresInMinutes": {
        description:
          "Expiry countdown on a pending-invite row when less than an hour remains.",
        placeholders: { count: "Whole number of minutes until the invite expires; also selects the plural form." },
      },
      "org.membersPage.orgPage.expiresRelativePrefix": {
        description:
          "Fallback expiry line on a pending-invite row, used only when the day/hour/minute countdown can't be computed. {relative} is a pre-built relative-time phrase (e.g. '3 days from now').",
        placeholders: { relative: "Pre-formatted relative-time phrase — partially localized upstream." },
      },
      "org.membersPage.orgPage.revokeInviteAriaLabel": {
        description: "Accessible name for the icon-only button that revokes one pending org invite.",
        placeholders: { project: "The invited project's display name — not translated." },
      },
      "org.membersPage.orgTable.addMethodAriaLabel": {
        description:
          "Accessible name for the tabs that choose whether the org-member dialog adds an existing Aquilla user or sends an email invitation.",
      },
      "org.membersPage.orgTable.copyEmailAriaLabel": {
        description:
          "Accessible name for the small copy-to-clipboard icon button beside a member's " +
          "email address in the org roster table.",
        placeholders: { email: "The member's email address — not translated." },
      },
      "org.membersPage.orgTable.projectAccessAriaLabel": {
        description:
          "Accessible name for the expand/disclosure control on a member row that reveals " +
          "which projects they have access to and through which path.",
        placeholders: { username: "The member's username — not translated." },
      },
      "org.membersPage.orgTable.removeOwnersOnlyAriaLabel": {
        description:
          "Accessible name for a disabled remove-member control, explaining that only org " +
          "owners may remove members — shown to a non-owner viewing the roster.",
        placeholders: { username: "The member's username — not translated." },
      },
      "org.membersPage.orgTable.removeRequiresOwner": {
        description: "Reason shown on the disabled 'Remove from org' menu item.",
      },
      "org.membersPage.orgTable.emailCopied": {
        description: "Toast after clicking a member's email address.",
      },
      "org.membersPage.orgTable.noMembersOwnerHint": {
        description: "Under 'No members in this org yet.', for an owner.",
      },
      "org.membersPage.orgTable.noMembersHint": {
        description: "Under 'No members in this org yet.', for someone who is not an owner.",
      },
      "org.memberAdd.failed": {
        description: "Error under the add-people field when nobody could be added.",
      },
      "org.memberAdd.failedPeople": {
        description: "Error under the add-people field naming everyone who could not be added.",
        placeholders: {
          count: "How many people could not be added.",
          people: "List of usernames, each with its reason in brackets when there is one.",
        },
      },
      "org.rowActionsAriaLabel": {
        description:
          "Accessible name for the icon-only '⋯' row-actions button in several data tables " +
          "(org roster, team roster, team's attached projects, per-lane overview) — a " +
          "shared DataTableRowActionsButton convention distinct in wording from " +
          "org.orgProjectsDataTable.moreActionsAriaLabel's 'More actions for' tables.",
        placeholders: { name: "The row's subject — a username, project name, or lane label — not translated." },
      },
      "org.orgProjectsDataTable.actionsColumnSrOnly": {
        description:
          "Screen-reader-only column heading for the trailing '…' row-actions column in the org projects data table — no visible header text, just this announced label.",
      },
      "org.orgProjectsDataTable.moreActionsAriaLabel": {
        description:
          "Accessible name for the icon-only '…' button that opens a row's actions menu " +
          "(project row: Assign work / Add member; archived-file row: Restore) — shared by " +
          "the org projects data table and the Archived projects/files tables.",
        placeholders: { name: "The project's or file's name — not translated." },
      },
      "org.overviewLaneTable.archivedGroup": {
        description:
          "Toggle for the collapsible group under the project overview's Languages table " +
          "that tucks the project's archived (retired) target-language lanes out of the " +
          "main list; expanding it lists them, each with an 'Archived' badge. A heading " +
          "naming the group, with the count in parentheses — not a verb.",
        placeholders: { count: "Number of archived lanes in the group." },
      },
      "org.overviewLaneTable.archivedBadge": {
        description:
          "Small outline badge beside one lane's name inside the expanded Archived group " +
          "on the project overview, marking that language lane as archived (retired). It " +
          "describes the lane, so where the word must agree with a noun it agrees with " +
          "the word used for a language lane.",
      },
      "org.orgProjectsDataTable.unitsColumn": {
        description:
          "Column header on the org projects table: how many of a project's planning " +
          "units a manager has marked finished. Deliberately neutral — a unit is a Bible " +
          "book, a dub episode or a document depending on the project, so this must never " +
          "say 'Books'.",
        maxLength: 12,
      },
      "org.orgProjectsDataTable.unitsDoneValue": {
        description: "Cell value for the Done column, e.g. '5 of 66'.",
        placeholders: { done: "Units marked done — a number.", total: "Units in the project — a number." },
      },
      "org.orgProjectsDataTable.unitsDoneAria": {
        description: "Screen-reader label for the Done column cell.",
        placeholders: { done: "Units marked done — a number.", total: "Units in the project — a number." },
      },
      "org.orgProjectsDataTable.unitsOverdueTooltip": {
        description:
          "Tooltip on the red badge beside the Done count: how many units are past their " +
          "target date without a Done mark.",
        placeholders: { count: "Overdue units — a number." },
      },
      "org.sharedProjectsPage.scopedDescription": {
        description:
          "Subheading on the shared-with-you page when arriving scoped to one guest organization (via the org switcher), naming that organization.",
        placeholders: { org: "Display name of the guest organization — not translated." },
      },
      "org.assignWork.chooseLane": {
        description:
          "Shown in the Assign work panel's language-lane menu when no lane is " +
          "selected, and as the error when Assign is pressed anyway. Happens on " +
          "the All languages tab of a project that has several lanes: nothing is " +
          "pre-selected. Imperative sentence.",
      },
      "org.assignWork.chaptersSelectedCount": {
        description:
          "Status line above the chapter checkbox list in the Assign work panel, counting how many chapters are currently checked (zero checked means 'whole book').",
        placeholders: { count: "How many chapters are currently checked; also selects the plural form." },
      },
      "org.assignWork.noStaffedLanes": {
        description:
          "Shown where the language-lane picker would be, in the Assign work panel and the Assign dialog, when nobody on the project holds access to any of its target languages — and as the error if Assign is pressed anyway. Explains why there is nothing to choose and what to do about it.",
      },
      "org.assignWork.rosterHiddenError": {
        description:
          "Inline error under the Assignee dropdown in the Assign work panel when the member list was refused because the organization has restricted who may view rosters. Explains why the dropdown is empty and who to ask.",
      },
      "org.assignWork.rosterLoadError": {
        description:
          "Inline error under the Assignee dropdown in the Assign work panel when the member list could not be fetched at all (no access, or a network/server failure). Explains why the dropdown is empty.",
      },
      "org.assignedToMe.cellsProgress": {
        description:
          "Progress caption under an assignment row's progress bar in the assignee's 'Assigned to me' inbox: cells done of total, and the percentage.",
        placeholders: {
          done: "Whole-number count of cells completed in this assignment.",
          total: "Whole-number count of cells total in this assignment's scope.",
          pct: "Whole-number completion percentage, e.g. 40.",
        },
      },
      "org.assignedToMe.cellsProgressHint": {
        description:
          "Tooltip on the progress caption in the 'Assigned to me' inbox, saying what the " +
          "count is out of: the cells in that one assignment, not the whole file.",
        placeholders: {
          done: "Whole-number count of cells completed in this assignment.",
          total: "Whole-number count of cells in this assignment's scope.",
        },
      },
      "org.orgHome.teamVisibilityRosterFloorHint": {
        description:
          "Note in the org overview's Team workload and Team usage visibility popovers, expanded from a small circled-i button when the options below the member-list setting are greyed out. Explains why (the cards show people by name, so they can't be more open than the member list) and where to lower the member list first. 'Settings → Security' is the org settings page — use its localized name.",
        placeholders: {
          floor: "The member list's current setting as its already-localized picker label, e.g. 'Maintainers and owners' or 'Owners only'.",
        },
      },
      "org.projectOverview.teamVisibilityAdjusted": {
        description:
          "Two-word amber warning under the project overview's Team card visibility badge, shown right after a change to the Members card's visibility moved who can see the Team card. A small circled-i beside it opens the full explanation.",
      },
      "org.projectOverview.teamVisibilityAdjustedWhyAriaLabel": {
        description:
          "Screen-reader label for the small circled-i button beside 'Visibility adjusted' on the Team card; pressing it shows why the visibility changed.",
      },
      "org.projectOverview.teamVisibilityMovedByMembers": {
        description:
          "The full explanation opened from the circled-i beside the Team card's 'Visibility adjusted' note: a small line under the project overview's Team card visibility badge, shown right after a change to the Members card's visibility (or the org's member-list setting) moved who can see the Team card. 'Members' is the card of that name on the same page — use its localized name.",
        placeholders: {
          level: "The Team card's new setting as its already-localized picker label, e.g. 'Project Leads and up'.",
        },
      },
      "org.projectOverview.teamVisibilityRosterFloorHint": {
        description:
          "Note in the project overview's Team card visibility popover, expanded from a small circled-i button when the options below the member-list setting are greyed out. Explains why (the card shows people, so it can't be more open than the member list) and where to lower the member list first. 'Members card' is the card of that name on the same page; 'Settings → Security' is the org settings page — use the localized names of both.",
        placeholders: {
          floor: "The member list's current setting as its already-localized picker label, e.g. 'Maintainers and owners' or 'Owners only'.",
        },
      },
      "org.sectionVisibilityBadge.originOrg": {
        description:
          "Short tag after a project's 'who can see this section' badge (e.g. 'Only maintainers & owners can see this · Org default') when the project follows its organization's setting.",
      },
      "org.sectionVisibilityBadge.originProject": {
        description:
          "Short tag after a project's 'who can see this section' badge when the project chose its own setting, which can only ever be stricter (hide more) than the organization's.",
      },
      "org.sectionVisibilityBadge.orgDefaultOption": {
        description:
          "An option in a project's 'Who can see this section' picker: the role choice that equals the organization's setting. Choosing it makes the project follow the organization again.",
        placeholders: {
          label: "The option's already-localized role label, e.g. 'Maintainers and owners'.",
        },
      },
      "org.projectOverview.visibilitySaveFailed": {
        description:
          "Title of an error toast on the project overview when changing a Team or Members card's 'who can see this section' setting was not saved. The toast body gives the reason (sometimes the server's own English text).",
      },
      "org.projectOverview.visibilitySaveOffline": {
        description:
          "Body of that error toast when the device is offline, so the visibility change could not be saved.",
      },
      "org.projectOverview.visibilitySaveForbidden": {
        description:
          "Body of that error toast when the person's role does not allow changing this project's settings.",
      },
      "org.sectionVisibilityBadge.originOrgLine": {
        description:
          "Line under the picker in a project's 'Who can see this section' popover when the project follows its organization's setting.",
      },
      "org.sectionVisibilityBadge.originProjectLine": {
        description:
          "Line under the picker in a project's 'Who can see this section' popover when the project chose its own setting, which can only be stricter (hide more) than its organization's. The label in parentheses is the organization's setting.",
        placeholders: {
          label: "The organization's already-localized role label, e.g. 'Contributors and up'.",
        },
      },
      "org.sectionVisibilityBadge.originUndoHint": {
        description:
          "Follows 'Stricter than your org (…).' in the same popover: which picker option returns the project to its organization's setting.",
        placeholders: {
          option: "The exact label of that option, e.g. 'Follow the org (Maintainers and owners)' or 'Contributors and up (org default)'.",
        },
      },
      "org.sectionVisibilityBadge.followOrgOption": {
        description:
          "First option in a project's 'Who can see this section' picker when the project has its own (stricter) setting. Choosing it removes the project's own setting so the project follows its organization again; the label in parentheses is what the section would then show.",
        placeholders: {
          label: "The resulting already-localized role label, e.g. 'Maintainers and owners'.",
        },
      },
      "org.projectOverview.visibilityOrgFloorHint": {
        description:
          "Note in a project's Team / Members visibility popover, expanded from a small circled-i button when the options below the organization's setting are greyed out. A project may only hide more than its organization. 'Settings → Security' is the org settings page — use its localized name.",
        placeholders: {
          floor: "The organization's current setting as its already-localized picker label, e.g. 'Maintainers and owners'.",
        },
      },
      "org.sectionVisibilityBadge.whyOptionsOffAriaLabel": {
        description:
          "Accessible name for the small circled-i button beside 'Who can see this section'. It appears only when some options in that picker are greyed out, and clicking it expands a sentence explaining why.",
      },
      "org.sectionVisibilityBadge.changeVisibilityAriaLabel": {
        description:
          "Accessible name for the visibility-floor badge when the caller can edit it — the badge is a popover trigger, so the name states the current floor before naming the action it opens.",
        placeholders: { label: "The current floor's already-localized display label (e.g. 'Only maintainers & owners can see this')." },
      },
      "org.workloadRollup.removeAriaLabel": {
        description:
          "Accessible name for the icon-only × button that removes one row from the org Overview's team-workload manager rollup.",
        placeholders: {
          scope: "The assignment's scope label (e.g. a book or chapter range) — not translated.",
          user: "The assignee's username, or the localized org.workloadRollup.unknownUser fallback.",
        },
      },
      "org.workloadRollup.removeConfirmAriaLabel": {
        description:
          "Accessible name for the red Confirm button (common.confirm) that the small × on an assignment row turns " +
          "into, beside a Cancel button. Clicking it removes the assignment. Starts with the visible word, then says " +
          "which assignment, so a screen reader says what the click will do.",
        placeholders: {
          scope: "The assignment's scope label (e.g. a book or chapter range) — not translated.",
          user: "The assignee's username, or the localized fallback when it isn't known.",
        },
      },
      "org.workloadRollup.removeCancelAriaLabel": {
        description:
          "Accessible name for the Cancel button (common.cancel) beside the red Confirm when removing an assignment: " +
          "it turns both back into the × and removes nothing. Starts with the visible word, then says which assignment.",
        placeholders: {
          scope: "The assignment's scope label (e.g. a book or chapter range) — not translated.",
          user: "The assignee's username, or the localized fallback when it isn't known.",
        },
      },
      "org.workloadRollup.assignedLabel": {
        description:
          "AQU-2294: hover-detail prefix on the \"Assigned …\" date of an assignment row in the org Overview's team-workload rollup — it reads \"Assigned <full date and time>\". The same word opens the visible org.workloadRollup.assignedDate line, so keep the two consistent.",
      },
      "org.workloadRollup.assignedDate": {
        description:
          "AQU-2294: visible date line under an assignment row's scope in the org Overview's team-workload rollup, saying when the assignment was handed out. It sits beside the capitalised org.orgHome.dueDate (\"Due {date}\") on the same line, so the two should read as a pair.",
        placeholders: { date: "A short calendar date, already formatted — e.g. 'October 12'." },
      },
      "org.workloadRollup.unknownUser": {
        description:
          "Fallback shown in place of a username when a username isn't available — the org Overview team-workload rollup, the per-member usage rollup, and the project overview Team card.",
        placeholders: { id: "The user's numeric id, used only when their username is unavailable." },
      },
      "org.usageRollup.audioSecondsOnly": {
        description:
          "Per-member audio-usage figure on the org Overview's team-usage manager rollup, used when total recorded time is under a minute.",
        placeholders: { seconds: "Whole number of seconds of recorded audio." },
      },
      "org.usageRollup.audioMinutesSeconds": {
        description:
          "Per-member audio-usage figure on the org Overview's team-usage manager rollup, used when total recorded time is a minute or more with a remaining seconds part.",
        placeholders: {
          minutes: "Whole number of minutes of recorded audio.",
          seconds: "Whole number of remaining seconds of recorded audio, always non-zero here.",
        },
      },
      "org.usageRollup.audioMinutesOnly": {
        description:
          "Per-member audio-usage figure on the org Overview's team-usage manager rollup, used when total recorded time is a whole number of minutes with no remaining seconds.",
        placeholders: { minutes: "Whole number of minutes of recorded audio." },
      },
      "org.usageRollup.aiRequestCount": {
        description:
          "Per-member AI-request count on the org Overview's team-usage manager rollup, summing TTS and LLM requests (e.g. '8 AI requests').",
        placeholders: { count: "Combined TTS + LLM request count; also selects the plural form." },
      },
      "org.joinOrgPage.organizationLine": {
        description:
          "First line of the org-invite preview card on JoinOrgPage, naming the organization the invite belongs to. Rendered via RichMessage with {name} in bold.",
        placeholders: { name: "The organization's display name, or the localized org.joinOrgPage.unnamedOrgFallback — not translated." },
      },
      "org.joinOrgPage.joinedRedirect": {
        description:
          "Confirmation line shown after successfully accepting an org invite, immediately before an automatic redirect to the new organization.",
        placeholders: { org: "The organization's display name, or the localized org.joinOrgPage.fallbackOrgName fallback — not translated." },
      },
      "org.joinOrgPage.roleLine": {
        description:
          "Second line of the org-invite preview card on JoinOrgPage, naming the role the invite grants, used when no inviter and no bound email are known. Deliberately lowercase — always the start of a clause on this page, never a full sentence opener.",
        placeholders: { role: "The invite's role name, already humanized (underscores replaced with spaces) — not translated, rendered in a styled span." },
      },
      "org.joinOrgPage.roleLineEmail": {
        description:
          "Variant of org.joinOrgPage.roleLine used when the invite is bound to a specific email address but no inviter is known.",
        placeholders: {
          role: "The invite's role name, already humanized — not translated, rendered in a styled span.",
          email: "The email address the invite was sent to — not translated, rendered in a monospace span.",
        },
      },
      "org.joinOrgPage.joinTitle": {
        description: "Page heading on the organization invite page, before accepting.",
        placeholders: {
          orgName: "The organization's name, not translated.",
        },
      },
      "org.joinOrgPage.joinTitleNoName": {
        description: "Page heading on the organization invite page when the organization has no name.",
      },
      "org.joinOrgPage.joining": {
        description: "Accept-invitation button while the person is being added to the organization.",
      },
      "org.joinOrgPage.logInPrompt": {
        description: "Line above the log-in form on the organization invite page.",
      },
      "org.joinOrgPage.signUpPrompt": {
        description: "Line above the sign-up form on the organization invite page.",
      },
      "org.joinOrgPage.switchToSignUp": {
        description: "Text button under the log-in form that switches to the sign-up form.",
      },
      "org.joinOrgPage.switchToLogIn": {
        description: "Text button under the sign-up form that switches to the log-in form.",
      },
      "org.joinOrgPage.wrongAccount": {
        description:
          "Error after accepting an organization invite with an account that was not the one invited.",
      },
      "org.joinOrgPage.expiredOrUsed": {
        description: "Error after accepting an organization invite that is no longer usable.",
      },
      "org.joinOrgPage.invalidLink": {
        description: "Error after accepting an organization invite the server does not know.",
      },
      "org.joinOrgPage.joinFailed": {
        description: "Error after accepting an organization invite failed for another reason.",
      },
      "org.memberAccessDrillDown.projectsAccessibleCount": {
        description:
          "Count line above a member's project list on the access-breakdown panel, stating how many projects in this org the member can access.",
        placeholders: { count: "How many projects the member can access; also selects the plural form." },
      },
      "org.memberAccessDrillDown.noAccessEmptyTitle": {
        description:
          "Empty-state title on the access-breakdown panel when the member has no access " +
          "to any project in this org at all.",
        placeholders: { username: "The member's username — not translated." },
      },
      "org.memberAccessDrillDown.pathDirect": {
        description:
          "Small pill naming one contributing grant path on a project row of the access-" +
          "breakdown panel — this one for an explicit direct project grant/override. " +
          "{role} is the already-translated role name for that path; do not re-translate.",
        placeholders: { role: "Already-translated role display name for this grant path — not translated again." },
      },
      "org.memberAccessDrillDown.pathGroup": {
        description:
          "Same shape as org.memberAccessDrillDown.pathDirect, for access via a group " +
          "attached to the project. {group} is the group's name.",
        placeholders: {
          group: "The group's name — not translated.",
          role: "Already-translated role display name for this grant path — not translated again.",
        },
      },
      "org.memberAccessDrillDown.pathOrgLevel": {
        description:
          "Same shape as org.memberAccessDrillDown.pathDirect, for access via the " +
          "member's org-wide role.",
        placeholders: { role: "Already-translated role display name for this grant path — not translated again." },
      },
      "org.memberLaneScopeEditor.editScopesAriaLabel": {
        description:
          "Accessible name for the trigger button (a truncated summary of current scopes) " +
          "that opens the freeform lane/file scope editor popover for this member on this " +
          "project.",
        placeholders: { username: "The member's username — not translated." },
      },
      "org.memberLaneScopeEditor.scopesHeading": {
        description:
          "Popover heading naming whose lane/file scopes are being edited, in the matrix's freeform scope editor.",
        placeholders: { username: "The member's username — not translated." },
      },
      "org.memberLaneScopeEditor.languagesLegend": {
        description:
          "Heading over a checkbox list of a project's target languages, in the " +
          "popover that limits one member to some of them. Ticking none leaves the " +
          "member free to work in every language.",
      },
      "org.memberLaneScopeEditor.mainLanguageFallback": {
        description:
          "Name shown for a project's main target language in that checkbox list " +
          "when the project has not named its main language. The same wording " +
          "labels that language in the lane pickers of the add-people and " +
          "invite-link forms.",
      },
      "org.memberLaneScopeEditor.unknownLane": {
        description:
          "A checkbox in the same list for a language this member is limited to " +
          "that the project doesn't have (an old typo or a removed language), " +
          "shown so it can be unticked.",
        placeholders: {
          lane: "The language code as stored on the member.",
        },
      },
      "org.memberLaneScopeEditor.newLaneCodeAriaLabel": {
        description:
          "Accessible name for the text input where a new lane code is typed, in the matrix's freeform scope editor. No visible form label, only a placeholder example.",
      },
      "org.memberMultiAddRow.peopleToAddAriaLabel": {
        description:
          "Accessible name for the list of chips naming everyone currently staged to be added, in the shared multi-add row (per-project Members page and the Share modal).",
      },
      "org.membersPanel.laneCheckboxAriaLabel": {
        description:
          "Accessible name for one lane checkbox in the roster's freeform scope editor " +
          "(MembersPanel), naming which lane the box scopes access to.",
        placeholders: { lane: "The lane's display label (a language/lane code or name) — not translated." },
      },
      "org.membersMatrixCellEditor.alsoHasAccessAriaLabel": {
        description:
          "Accessible name for the small icon-only indicator on a populated matrix cell showing the member has additional, non-winning access paths beyond the one shown.",
      },
      "org.membersMatrixCellEditor.addToProjectAriaLabel": {
        description:
          "Accessible name for the empty-cell '+' button in the members × projects " +
          "matrix, which opens the add-role popover for this person on this project.",
        placeholders: { username: "The person's username — not translated." },
      },
      "org.membersMatrixCellEditor.editRoleAriaLabel": {
        description:
          "Accessible name for a populated matrix cell's button, which opens the " +
          "role-edit popover for this person's existing grant on this project.",
        placeholders: { username: "The person's username — not translated." },
      },
      "org.membersMatrixCellEditor.editPopoverTitle": {
        description:
          "Heading inside the popover opened by org.membersMatrixCellEditor." +
          "editRoleAriaLabel, above the role picker / remove action.",
        placeholders: { username: "The person's username — not translated." },
      },
      "org.membersMatrixView.howAccessResolvedAriaLabel": {
        description:
          "Accessible name for the small help-circle button beside the Member column heading on the members × projects matrix, which opens a tooltip explaining the max-wins access model.",
      },
      "org.multiProjectInviteDialog.selectProjectAriaLabel": {
        description:
          "Accessible name for one project's checkbox in the multi-project invite " +
          "dialog's project checklist.",
        placeholders: { name: "The project's name — not translated." },
      },
      "org.multiProjectInviteDialog.searchPlaceholder": {
        description:
          "Placeholder in the filter box above the multi-project invite dialog's " +
          "project checklist. Typing narrows the visible rows to projects whose " +
          "name contains what was typed; it never changes what is already checked.",
        maxLength: 24,
      },
      "org.multiProjectInviteDialog.searchProjectsAriaLabel": {
        description:
          "Accessible name for that same filter box. The input has no visible " +
          "label, only the placeholder, so this is what a screen reader announces. " +
          "No trailing ellipsis — punctuation is read aloud.",
      },
      "org.multiProjectInviteDialog.projectsSelectedCount": {
        description:
          "Status line under the project checklist in the multi-project invite dialog, counting how many projects are currently checked.",
        placeholders: { count: "How many projects are checked; also selects the plural form." },
      },
      "org.multiProjectInviteDialog.rolesSuffix": {
        description:
          "Trailing clause appended after org.multiProjectInviteDialog.projectsSelectedCount, only when more than one project is checked, listing the distinct roles chosen across them. Leading space is deliberate — it continues the preceding sentence rather than starting a new one.",
        placeholders: { roles: "Comma-joined list of the distinct, already-localized role names chosen across the checked projects." },
      },
      "org.multiProjectInviteDialog.addedToast": {
        description:
          "Success toast shown after the multi-project invite dialog grants an existing user membership, naming who was added and to how many projects. Counts only the projects that succeeded — when some fail, the failures stay as inline errors in the dialog and are not named here.",
        placeholders: {
          username: "The added person's username — not translated.",
          count: "How many projects the grant succeeded on; also selects the plural form.",
        },
      },
      "org.multiProjectInviteDialog.invitedToast": {
        description:
          "Success toast shown after the multi-project invite dialog sends email invites, naming the recipient address and how many project invites went out. Counts only the invites that were sent — failures stay as inline errors in the dialog.",
        placeholders: {
          email: "The recipient's email address — not translated.",
          count: "How many project invites were sent; also selects the plural form.",
        },
      },
      "org.removeOrgMemberDialog.title": {
        description: "Confirmation-dialog title naming who is being removed from which organization.",
        placeholders: {
          username: "The member's username — not translated.",
          orgName: "The organization's display name — not translated.",
        },
      },
      "org.removeOrgMemberDialog.warningBody": {
        description:
          "Explanatory paragraph under the remove-member dialog title, naming who is affected and what removal does and doesn't touch.",
        placeholders: { username: "The member's username — not translated." },
      },
      "org.staffLanePopover.staffLaneHeading": {
        description:
          "Heading text used both as the popover trigger's fallback content (beside a person-plus icon) and as the popover body's own heading, naming which lane is being staffed.",
        placeholders: { lane: "The target language lane's display label — not translated." },
      },
      "org.staffLanePopover.addOrgMemberDescription": {
        description:
          "Subheading under org.staffLanePopover.staffLaneHeading. Names who can be added to this lane: an organization member, or someone already invited to this project. Rendered via RichMessage with {member} substituted as a bold span whose text is the translated org.staffLanePopover.orgMemberPhrase — supplied as a node (not raw data) so its emphasis and word position both survive translation. Do not narrow this to organization members only, and do not say the search finds people who are neither.",
        placeholders: { member: "The already-translated, bold-styled phrase (org.staffLanePopover.orgMemberPhrase) naming both groups — an organization member, or someone already invited to the project. Do not interpolate it as plain data." },
      },
      "org.staffLanePopover.searchPlaceholder": {
        description:
          "Placeholder on the Staff popover search field. The field searches organization members and people already invited to the project (direct invitees who are not org members). Do not say it searches the organization only, and do not say it finds people outside both groups. Also the field's accessible name, so it must not end in an ellipsis.",
      },
      "org.staffLanePopover.searchScopeNote": {
        description:
          "Footer under the Staff popover search. States that the search covers organization members and people already invited to this project, then asks about someone who is neither. The sentence runs on into a link labelled org.staffLanePopover.inviteToProjectLink, which is how that person is added, so do not end this as a standalone sentence. Do not say the search finds people outside both groups.",
      },
      "org.staffLanePopover.rosterNoMatch": {
        description:
          "Shown in the Staff popover list when the typed search matches nobody. The search covers organization members and people already invited to the project, so this must not say that only organization members were searched.",
      },
      "org.staffLanePopover.rosterNoAccess": {
        description:
          "Shown in place of the list when the roster fetch was refused because the operator is not a member of the org (403 without the roster-hidden policy flag) and nobody already on the project can be picked. They can still staff the lane — this search can't help them, and the project-invite link below can. When people already on the project are listed, org.staffLanePopover.rosterNoAccessWithInvitees is shown instead. Do not translate as a permission error about staffing itself.",
      },
      "org.staffLanePopover.rosterHidden": {
        description:
          "Shown in place of the list when org policy hides the roster and nobody already on the project can be picked. Distinct from rosterNoAccess (no membership) and from rosterEmpty (the org really has no members). When people already on the project are listed, org.staffLanePopover.rosterHiddenWithInvitees is shown instead.",
      },
      "org.staffLanePopover.rosterNoAccessWithInvitees": {
        description:
          "Note above the Staff popover list when the operator cannot see the org member list but people already on the project are listed below. Do not say a project invite is the only way to add someone — those people can be picked here. The footer link covers anyone who is neither an organization member nor already on the project. Do not translate as a permission error about staffing itself.",
      },
      "org.staffLanePopover.rosterHiddenWithInvitees": {
        description:
          "Note above the Staff popover list when org policy hides the member list but people already on the project are listed below. Do not say a project invite is the only way to add someone — those people can be picked here. Distinct from rosterHidden, which replaces the list when there is nobody to show.",
      },
      "org.staffLanePopover.rosterNoOrg": {
        description:
          "Shown in place of the org member list when no organization is in context at all, so no roster fetch was ever made.",
      },
      "org.staffLanePopover.rosterEmpty": {
        description:
          "Shown when the roster loaded successfully and the organization genuinely has no other members. Reserved for that one case — the unavailable-roster cases have their own keys.",
      },
      "org.overviewLaneTable.peopleCellAriaLabel": {
        description:
          "Accessible name for the People cell of a lane row on the project overview's Languages table, which is a button opening that lane's Staff popover (where people are added to and removed from the lane). Only rendered for an operator who can staff the lane; for everyone else the cell is plain avatars with no name of its own.",
        placeholders: { lane: "The target language lane's display label — not translated." },
      },
      "org.staffLanePopover.removeFromLaneAriaLabel": {
        description:
          "Accessible name for the Remove button beside a person already staffed on the lane, in the Staff popover's “On this lane” list. The visible label is just “Remove” (org.membersPage.remove); this names who and which lane for a screen reader. It takes the person off that one lane only — not off the project.",
        placeholders: {
          name: "The person's username — not translated.",
          lane: "The target language lane's display label — not translated.",
        },
      },
      "org.staffLanePopover.lastLaneNote": {
        description:
          "Note under a disabled Remove button explaining why this person cannot be taken off the lane: it is their only one, and a member with no lane limits can write in every language, so the removal would grant access rather than revoke it. The sentence runs on into a link labelled org.staffLanePopover.teamMembersLink, so keep the trailing colon and do not end it as a standalone sentence.",
        placeholders: { name: "The person's username — not translated." },
      },
      "org.staffLanePopover.removeClosesAssignments": {
        description:
          "Confirmation shown on the person's row in the Staff popover's “On this lane” list after Remove is pressed, when they still hold open assignments in that lane. Nothing has been saved yet: it states how much work the removal will close so the lead can decide, and is followed by a confirm button (org.staffLanePopover.removeClosesAssignmentsConfirm) and Cancel. Completed and validated work is never touched, which the last sentence promises.",
        placeholders: {
          count: "How many open assignments the person holds in this lane — always one or more.",
          name: "The person's username — not translated.",
          lane: "The target language lane's display label — not translated.",
        },
      },
      "org.staffLanePopover.removeClosesAssignmentsConfirm": {
        description:
          "Button that confirms the removal described by org.staffLanePopover.removeClosesAssignments: it closes the person's open assignments in the lane and then takes them off it. Short enough to sit beside Cancel on a narrow popover row.",
      },
      "org.staffLanePopover.assignmentCheckFailed": {
        description:
          "Error on the person's row when the Staff popover could not read their open assignments for the lane, so it refused the removal rather than risk leaving assigned work in a language the person can no longer reach. Nothing was saved and the operator can press Remove again.",
        placeholders: { name: "The person's username — not translated." },
      },
      "org.staffLanePopover.addToLaneButton": {
        description: "Primary confirm button that grants the selected role scoped to the named lane.",
        placeholders: { lane: "The target language lane's display label — not translated." },
      },
      "org.staffLanePopover.alreadySeesEveryLanguage": {
        description:
          "Shown in the Staff popover in place of the grant sentence when the picked person is a Maintainer, Owner or above on the project. Those roles see every target language, so they cannot be limited to one; the Add button is disabled. Also shown if the server refuses the add for that reason. Nothing was saved.",
        placeholders: { name: "The person's username — not translated." },
      },
      "org.grantScope.sentence.person": {
        description:
          "Live sentence above an add/invite submit button, and the success toast, when one person is named. States the role and the scope the click will grant.",
        placeholders: {
          name: "The person's username or email — not translated.",
          role: "The role label already translated (singular), e.g. Contributor.",
          scope: "The scope phrase from org.grantScope.scope.*, already translated, including its leading 'on' or 'of'.",
        },
      },
      "org.grantScope.sentence.personStays": {
        description:
          "Variant of org.grantScope.sentence.person for someone who is already on the project at this role or higher and keeps it: the add only limits them to the lane in {scope}. Live sentence above the Staff popover's submit button, and its success message.",
        placeholders: {
          name: "The person's username or email — not translated.",
          role: "The role label already translated (singular) — the role they already hold, e.g. Project Lead.",
          scope: "The scope phrase from org.grantScope.scope.*, already translated, including its leading 'on' or 'of'.",
        },
      },
      "org.grantScope.sentence.people": {
        description:
          "Same live sentence and success toast when more than one person is staged. The role is the plural noun.",
        placeholders: {
          names: "The staged names joined in a list, e.g. 'Maria and Luis' — names are not translated.",
          role: "The role label already translated (plural), e.g. Contributors.",
          scope: "The scope phrase from org.grantScope.scope.*, already translated.",
        },
      },
      "org.grantScope.sentence.link": {
        description:
          "Live sentence and success toast for an invite link that is not bound to an email. The recipient is whoever opens the link.",
        placeholders: {
          role: "The role label already translated (singular).",
          scope: "The scope phrase from org.grantScope.scope.*, already translated.",
        },
      },
      "org.grantScope.sentence.unset": {
        description:
          "Live sentence before a person has been chosen, so the scope is visible as soon as the form opens.",
        placeholders: {
          role: "The role label already translated (singular).",
          scope: "The scope phrase from org.grantScope.scope.*, already translated.",
        },
      },
      "org.grantScope.scope.organization": {
        description:
          "Scope phrase for an organization grant: the person joins the whole organization and therefore every project. Begins with 'of' so it reads after 'as a {role}'.",
      },
      "org.grantScope.scope.organizationOnly": {
        description:
          "Scope phrase for an organization grant below Maintainer: the person joins the organization but sees no project until someone adds them to one (or to a team that has it). Begins with 'of' so it reads after 'as a {role}'.",
      },
      "org.grantScope.scope.projectAllLanes": {
        description:
          "Scope phrase for a project grant with no lane restriction. Begins with 'on'. The em dash clause says the grant is not limited to one lane.",
        placeholders: { project: "The project's display name — not translated." },
      },
      "org.grantScope.scope.projectNoLanes": {
        description:
          "Scope phrase for a project grant that includes no language lane at all (AQU-2358): the person can see the project and its source text, and no translation. Begins with 'on'. The em dash clause says the grant covers no lane.",
        placeholders: { project: "The project's display name — not translated." },
      },
      "org.grantScope.scope.project": {
        description:
          "Scope phrase when the grant is on one project but the lane list is not known yet, so the sentence does not claim every lane or one lane.",
        placeholders: { project: "The project's display name — not translated." },
      },
      "org.grantScope.scope.laneOnly": {
        description:
          "Scope phrase for a grant limited to one lane of one project. 'lane only' is the restriction.",
        placeholders: {
          project: "The project's display name — not translated.",
          lane: "The lane's display label — not translated.",
        },
      },
      "org.grantScope.scope.lanesOnly": {
        description:
          "Scope phrase for a grant limited to more than one named lane of one project.",
        placeholders: {
          project: "The project's display name — not translated.",
          lanes: "The lane labels already joined in a list, e.g. 'French and Spanish' — not translated.",
        },
      },
      "org.grantScope.echo.organization": {
        description: "Short scope echo appended to an organization invite or add button.",
      },
      "org.grantScope.echo.organizationOnly": {
        description:
          "Short scope echo appended to an organization add button when the role opens no project (below Maintainer): the person joins the organization only.",
      },
      "org.grantScope.echo.allLanes": {
        description: "Short scope echo appended to a button that grants a whole project, every lane.",
      },
      "org.grantScope.echo.noLanes": {
        description:
          "Short scope echo appended to a button that grants a project with no language lane at all — the person sees the project and its source, no translation.",
      },
      "org.grantScope.echo.laneOnly": {
        description: "Short scope echo appended to a button that grants one lane.",
        placeholders: { lane: "The lane's display label — not translated." },
      },
      "org.grantScope.echo.lanesOnly": {
        description: "Short scope echo appended to a button that grants several lanes.",
        placeholders: { lanes: "The lane labels already joined in a list — not translated." },
      },
      "org.grantScope.button": {
        description:
          "Submit-button label. {action} is the existing verb (Add, Send invite, Create invite link) and {scope} is the short echo, so the button repeats what the sentence above it says.",
        placeholders: {
          action: "The already-translated verb for this form, without the scope.",
          scope: "The short scope echo from org.grantScope.echo.*, already translated.",
        },
      },
      "org.archivedProjects.viewsAriaLabel": {
        description:
          "Accessible name for the Projects/Recently deleted tab list on the org Archived page.",
      },
      "org.archivedProjects.filesDescription": {
        description: "Line under the page heading on the deleted-files tab.",
      },
      "org.archivedProjects.projectsDescription": {
        description: "Line under the page heading on the archived-projects tab.",
      },
      "org.archivedProjects.restoreFileForbidden": {
        description:
          "Error when the person's role is too low to restore a deleted file. Project Lead is a role name.",
      },
      "org.archivedProjects.restoreFileFailed": {
        description: "Error when restoring a deleted file failed.",
      },
      "org.projectOverview.chapterAbbrevLabel": {
        description:
          "Compact chapter-row label in the per-file chapter/verse rollup, abbreviating 'Chapter' to fit a narrow column.",
        placeholders: { chapter: "The chapter's reference label, e.g. '3' — not translated." },
        maxLength: 10,
      },
      "org.projectOverview.translationProgress": {
        description: "Heading for the project overview card showing translation and validation progress by target language.",
      },
      "org.projectOverview.filterProgressByLanguageAriaLabel": {
        description:
          "Accessible name for the segmented All/per-lane tabs that filter the Progress card's stats by target language, shown only when the project has more than one lane.",
      },
      "org.projectOverview.audioValidatedOfRecorded": {
        description:
          "Second sentence of the Audio Validated tooltip, appended after org.projectOverview.audioValidatedTooltip. Gives the other ratio a reviewer usually wants: validated audio measured against the audio that exists rather than against every cell. A separate sentence, and a separate key, so it can be ordered independently.",
        placeholders: {
          percent: "Validated audio as a percentage of the audio actually recorded — a whole number, no % sign.",
        },
      },
      "org.projectOverview.plan.heading": {
        description: "Heading of the project dashboard's plan table. Neutral on purpose: rows are Bible books, dub episodes or documents depending on the project, so this must never say 'Books'.",
        maxLength: 16,
      },
      "org.projectOverview.plan.laneMenuAria": {
        description: "Screen-reader name for the menu beside the Plan heading that chooses which target language the plan is counting. Only shown on projects with more than one target language.",
        placeholders: {
          language: "The target language the plan is currently showing — a language name or a lane tag. Not translated.",
        },
      },
      "org.projectOverview.plan.regionAria": {
        description: "Screen-reader name for the plan list region, which arrow keys navigate.",
      },
      "org.projectOverview.plan.summaryDoneLabel": {
        description:
          "Summary pill above the plan table. The count of finished units is rendered as a bold numeral IMMEDIATELY BEFORE this text, so the phrase continues from it: \"2\" + \"of 66 done\".",
        placeholders: { total: "Units in the project — a number." },
      },
      "org.projectOverview.plan.summaryOverdueLabel": {
        description:
          "Summary pill. The count is rendered as a bold numeral immediately before this text: \"1\" + \"overdue\". The plural form is selected by that count even though it does not appear in the string.",
      },
      "org.projectOverview.plan.summaryInProgressLabel": {
        description:
          "Summary pill. The count is rendered as a bold numeral immediately before this text: \"28\" + \"in progress\". Counts units that are started or due soon but not finished.",
      },
      "org.projectOverview.plan.summaryNearlyCompleteLabel": {
        description:
          "Summary pill. The count is rendered as a bold numeral immediately before this text: \"9\" + \"nearly complete\". The plural form is selected by that count even though it does not appear in the string. Counts only the units a few cells from finished, which are NOT also counted as in progress.",
      },
      "org.projectOverview.archived.title": {
        description:
          "Heading of the panel shown in the plan's place on an archived project's overview.",
      },
      "org.projectOverview.archived.bodyCanRestore": {
        description:
          "Body of that panel for a reader who may restore the project. Reassures them that archiving is a soft delete and points at the Restore button in the header above.",
      },
      "org.projectOverview.archived.bodyAskManager": {
        description:
          "Body of that panel for a reader who may NOT restore the project, so it names who can instead of pointing at a button they do not have.",
      },
      "org.restoreProject.dialogTitle": {
        description:
          "Title of the confirmation before an archived project is restored. Shown from the project overview, the archived-project screen, and the archived-projects list. Parallel to Archive project. The confirm button is the standard primary Restore, not red.",
      },
      "org.restoreProject.dialogBody": {
        description:
          "Body of that confirmation. States that restoring gives access back to everyone who had it before the project was archived. Cancel leaves the project archived. Keep this sentence; do not soften it into a generic 'are you sure'.",
      },
      "org.projectOverview.plan.emptyTitle": {
        description: "Heading of the empty state, when a project has no plannable files yet.",
      },
      "org.projectOverview.plan.errorTitle": {
        description:
          "Heading shown when the plan read fails. Deliberately distinct from the empty state, which would tell a manager their project has no work in it.",
      },
      "org.projectOverview.plan.importSource": {
        description:
          "Button in the plan's empty state. Opens the editor, which is where importing a source happens.",
      },
      "org.projectOverview.plan.empty": {
        description: "Shown when a project has no plannable files yet.",
      },
      "org.projectOverview.plan.keyboardHint": {
        description: "Hint shown while a unit is selected, describing keyboard navigation.",
      },
      "org.projectOverview.plan.cellCount": {
        description: "Secondary line under a unit's name: how many cells it contains.",
        placeholders: { count: "Cells in the unit — a number." },
      },
      "org.projectOverview.plan.textBarsAria": {
        description: "Screen-reader label for the two stacked text-progress bars on a plan row.",
        placeholders: { translated: "Percent translated — a number.", validated: "Percent validated — a number." },
      },
      "org.projectOverview.plan.audioBarsAria": {
        description: "Screen-reader label for the two stacked audio-progress bars on a plan row.",
        placeholders: { recorded: "Percent recorded — a number.", validated: "Percent validated — a number." },
      },
      // The six status labels share ONE ceiling, raised 14 → 16 by AQU-1278 to
      // fit "Nearly complete" without shortening it (Sam's call). They are read
      // against each other in the same pill, so sizing them apart would only
      // move the truncation to whichever label a translator wrote longest.
      "org.projectOverview.plan.statusDone": {
        description: "Status of a unit a manager has explicitly marked finished. Can read Done even when its bars are below 100%.",
        maxLength: 16,
      },
      "org.projectOverview.plan.statusOverdue": {
        description: "Status of a unit past its target date with no Done mark.",
        maxLength: 16,
      },
      "org.projectOverview.plan.statusSoon": {
        description: "Status of a unit whose target date is within a week.",
        maxLength: 16,
      },
      "org.projectOverview.plan.statusNearlyComplete": {
        description:
          "Status of a started unit whose worse medium is within a few cells of finished — six percent of its cells, or seven cells, whichever is larger. Sits between Due soon and In progress on the board: a blown date still outranks 'almost there'.",
        maxLength: 16,
      },
      "org.projectOverview.plan.statusInProgress": {
        description: "Status of a unit with content that is comfortably ahead of its target.",
        maxLength: 16,
      },
      "org.projectOverview.plan.statusNotStarted": {
        description: "Status of a unit with no translated text and no recorded audio yet.",
        maxLength: 16,
      },
      "org.projectOverview.plan.groupHintOverdue": {
        description: "Right-aligned hint on the Overdue group header, explaining what puts a unit there.",
      },
      "org.projectOverview.plan.groupHintSoon": {
        description: "Hint on the Due soon group header.",
      },
      "org.projectOverview.plan.groupHintInProgress": {
        description: "Hint on the In progress group header.",
      },
      "org.projectOverview.plan.groupHintNotStarted": {
        description: "Hint on the Not started group header.",
      },
      "org.projectOverview.plan.groupHintDone": {
        description: "Hint on the Done group header, stressing that the mark is a human judgment.",
      },
      "org.projectOverview.plan.inspectorAria": {
        description: "Screen-reader name for the detail panel docked beside the plan.",
        placeholders: { unit: "The unit's name — a book name, episode or document title. Not translated." },
      },
      "org.projectOverview.plan.openFile": {
        description: "Link from the selected plan unit to its file in the translation editor.",
        placeholders: { fileName: "The file's name. Not translated." },
      },
      "org.projectOverview.plan.previousUnit": {
        description: "Tooltip on the up arrow that steps to the previous unit.",
        maxLength: 20,
      },
      "org.projectOverview.plan.nextUnit": {
        description: "Tooltip on the down arrow that steps to the next unit.",
        maxLength: 20,
      },
      "org.projectOverview.plan.targetDate": {
        description: "Label for the date a manager plans this unit to be finished by.",
        maxLength: 18,
      },
      "org.projectOverview.plan.noTarget": {
        description: "Placeholder in the target-date picker when none is set.",
        maxLength: 16,
      },
      "org.projectOverview.plan.noTargetSet": {
        description: "Shown instead of a date picker to someone who cannot set dates.",
        maxLength: 28,
      },
      "org.projectOverview.plan.targetMaintainerOnly": {
        description: "Explains to a non-maintainer why no date control is offered.",
      },
      "org.projectOverview.plan.completion": {
        description: "Section label above the Mark done control.",
        maxLength: 16,
      },
      "org.projectOverview.plan.markDone": {
        description: "Button marking a unit finished. An explicit human judgment, not derived from percentages.",
        maxLength: 14,
      },
      "org.projectOverview.plan.markDoneTooltip": {
        description: "Hover tooltip on Mark done: reassurance that the mark can be removed again afterwards. Must read as reversible, never as \"cannot be undone\".",
        maxLength: 60,
      },
      "org.projectOverview.plan.markDoneAnyway": {
        description: "Confirms marking a unit done although its validated percentage is below 100.",
        maxLength: 22,
      },
      "org.projectOverview.plan.unmarkDone": {
        description: "Button reversing a Done mark.",
        maxLength: 14,
      },
      "org.projectOverview.plan.notMarkedDone": {
        description: "Shown to a non-maintainer when a unit has no Done mark.",
        maxLength: 24,
      },
      "org.projectOverview.plan.aMaintainer": {
        description: "Fallback for who marked a unit done when the username is unknown.",
        maxLength: 18,
      },
      "org.projectOverview.plan.markedDoneBy": {
        description: "Provenance line: when a unit was marked done and by whom.",
        placeholders: { date: "ISO date, e.g. 2026-09-02.", user: "Username — not translated." },
      },
      "org.projectOverview.plan.markedDoneWithWork": {
        description:
          "Amber note on a plan row, and in the side panel beside 'Unmark', for a unit someone marked done that has outstanding cells again (a setting change, an added line, or an edit since). The unit stays in the Done group; this says that it was marked done AND what is left. Joined the way the board joins two fragments (see shortfallPair).",
        placeholders: {
          work: "What is left, already translated: one or two shortfall terms, e.g. '6 cells to translate' or '2 to translate \u00b7 3 to validate'.",
        },
      },
      "org.projectOverview.plan.doneShortText": {
        description:
          "Shown on the plan's details panel when someone presses Mark done on a unit whose TEXT is not all validated, in a language where text counts toward done. Informative, not blocking — the mark is a judgment the numbers cannot make. 'The bars' are the TXT and AUD progress bars above it.",
        placeholders: { validated: "Percent of the unit's lines whose text is validated — a number." },
      },
      "org.projectOverview.plan.doneShortAudio": {
        description:
          "The same note as doneShortText, for a unit whose RECORDINGS are not all validated (approved), in a language where audio counts toward done.",
        placeholders: { validated: "Percent of the unit's lines whose recording is validated — a number." },
      },
      "org.projectOverview.plan.doneShortBoth": {
        description:
          "The same note as doneShortText, for a unit in a Text and audio language where both its text and its recordings are short.",
        placeholders: {
          text: "Percent of the unit's lines whose text is validated — a number.",
          audio: "Percent of the unit's lines whose recording is validated — a number.",
        },
      },
      "org.projectOverview.plan.progress": {
        description: "Section label above the four progress bars.",
        maxLength: 16,
      },
      "org.projectOverview.plan.lastActivity": {
        description: "When this unit was last edited.",
        placeholders: { when: "How long ago the unit was last edited — already-formatted relative time." },
      },
      "org.projectOverview.plan.resizeInspector": {
        description:
          "Accessible name for the drag handle on the left edge of the docked details panel.",
      },
      "org.projectOverview.plan.noActivity": {
        description: "Shown when a unit has never been edited.",
        maxLength: 24,
      },
      "org.projectOverview.plan.textBarLabel": {
        description:
          "Three-letter label beside a plan row's text-progress bars. Abbreviated because it " +
          "repeats on every row; keep it very short.",
        maxLength: 4,
      },
      "org.projectOverview.plan.audioBarLabel": {
        description:
          "Three-letter label beside a plan row's audio-progress bars. Abbreviated because it " +
          "repeats on every row; keep it very short.",
        maxLength: 4,
      },
      "org.projectOverview.plan.noTargetShort": {
        description:
          "Placeholder in a plan row's date column when the unit has no target date. An em " +
          "dash; translate only if the language uses a different absent-value mark.",
        maxLength: 3,
      },
      "org.projectOverview.plan.daysLate": {
        description:
          "Under an overdue unit's target date: how far past it the unit is, counted from the " +
          "end of the target day everywhere on Earth.",
        placeholders: { count: "Whole days late — a number." },
      },
      "org.projectOverview.plan.markedOn": {
        description: "Under a finished unit's date: when a manager marked it done.",
        placeholders: { date: "A short calendar date, already formatted." },
      },
      "org.projectOverview.plan.daysUntil": {
        description: "Note beside a Due soon unit: how long until its target date.",
        placeholders: { count: "Days remaining — a number." },
      },
      "org.projectOverview.plan.noTargetDate": {
        description: "Note beside a started unit that nobody has given a target date.",
      },
      "org.projectOverview.plan.shortfallTranslate": {
        description:
          "One term of the shortfall line — the plan row's second line, and the line beside the inspector's status pill. Says how many cells in this unit still have no target text. Read as a fragment, never as a sentence: at most two terms appear, joined by org.projectOverview.plan.shortfallPair.",
        placeholders: { count: "Cells with no target text yet — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.shortfallValidate": {
        description:
          "One term of the shortfall line (see shortfallTranslate): how many cells have target text that nobody has validated yet. Always listed after the translate term, because a cell nobody has written cannot be validated.",
        placeholders: { count: "Translated cells still awaiting validation — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.shortfallRecord": {
        description:
          "One term of the shortfall line (see shortfallTranslate), for a file that carries recordings: how many cells have no take recorded against them. A 'take' is one recorded clip for one cell.",
        placeholders: { count: "Cells with no recording yet — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.shortfallAudioValidate": {
        description:
          "One term of the shortfall line (see shortfallTranslate): recorded takes nobody has validated yet. Not rendered anywhere today — audio is judged on what has been recorded until the recording-review UI exists (AQU-490), so this count is zero on every project. Translate it anyway; it appears the day that lands.",
        placeholders: { count: "Recorded takes still awaiting validation — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.shortfallTranslateBrief": {
        description:
          "The short form of shortfallTranslate, used when TWO shortfall terms share one line on a plan row — \"6 to translate · 8 to validate\". The noun is dropped because the full pair wraps in the narrowest column on the board, and because both terms count the same thing, so saying it twice buys nothing. Keep it as short as the language allows.",
        placeholders: { count: "Cells with no target text yet — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.shortfallValidateBrief": {
        description:
          "The short form of shortfallValidate (see shortfallTranslateBrief): translated cells nobody has validated yet, worded for a line that already carries another term.",
        placeholders: { count: "Translated cells still awaiting validation — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.shortfallRecordBrief": {
        description:
          "The short form of shortfallRecord (see shortfallTranslateBrief): cells with no take recorded against them, worded for a line that already carries another term.",
        placeholders: { count: "Cells with no recording yet — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.shortfallAudioValidateBrief": {
        description:
          "The short form of shortfallAudioValidate (see shortfallTranslateBrief): recorded takes nobody has validated yet. Unlike the other brief forms it KEEPS its noun, because beside shortfallValidateBrief with both nouns dropped it would read as the same thing said twice. Not rendered today — audio is judged on what has been recorded until AQU-490 ships.",
        placeholders: { count: "Recorded takes still awaiting validation — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.shortfallPair": {
        description:
          "Joins the two terms of a shortfall line — \"6 cells to translate · 34 cells to validate\". A key of its own so a language that separates clauses with a different mark, or without spaces around it, can say so. Do not reorder the two: the first is deliberately the worse of the pair.",
        placeholders: {
          first: "The worse shortfall term, already translated and formatted — e.g. '6 cells to translate'.",
          second: "The second shortfall term, already translated and formatted.",
        },
      },
      "org.projectOverview.plan.nothingLeft": {
        description:
          "Replaces the shortfall line on a unit with no outstanding work in it. Such a unit can still sit under Overdue — a blown target date outranks a finished one — and this is how its row admits the work itself is done.",
      },
      "org.projectOverview.plan.nothingLeftUndone": {
        description:
          "Second line of a plan row whose first line reads 'Nothing left' and which has no target date: every cell is done but no manager has marked the unit complete. A lower-case fragment sitting under the line above, not a sentence.",
        maxLength: 20,
      },
      "org.projectOverview.plan.unassignedRow": {
        description:
          "Prefixes a plan row's second line when nobody holds an assignment covering that unit — \"unassigned · 3 hours ago\". A lower-case fragment before a separator, never a standalone label.",
        maxLength: 14,
      },
      "org.projectOverview.plan.shortfallWhere": {
        description:
          "Tail of the inspector's shortfall line, naming which chapters the outstanding cells are in: \"chapters 3, 4 and 9\". The number of chapters in the list selects the plural form and is passed alongside; like the summary pills, it never appears in the string itself.",
        placeholders: { list: "The chapter numbers, already joined into one list by the caller — e.g. '3, 4 and 9'. Not translated." },
      },
      "org.projectOverview.plan.shortfallWhereMore": {
        description:
          "Replaces the bare chapter list on a plan row when the outstanding work is spread over more chapters than the row has room to name. The first few are named and the rest are counted, because a row that listed forty numbers would push everything else off the line.",
        placeholders: {
          list: "The first few chapter numbers, already joined for this locale.",
          count: "How many further chapters are short — a number. The plural form is selected by it.",
        },
      },
      "org.projectOverview.plan.shortfallWhereWithFrontMatter": {
        description:
          "Replaces the chapter list on a plan row when the book's front matter (its title, introduction, or a line added above the first verse) is short as well as some chapters: \"front matter and chapters 2 and 3\". Lower case: a fragment after a separator. Use the same words for 'front matter' as the tile label frontMatter.",
        placeholders: {
          chapters: "The chapter part, already translated: shortfallWhere or shortfallWhereMore, e.g. 'chapters 2 and 3'.",
        },
      },
      "org.projectOverview.plan.goToFirstUntranslated": {
        description:
          "Link in the inspector that opens the editor on this unit, scrolled to the first cell with no target text. Separate from its unvalidated sibling rather than built from a shared phrase, because 'first untranslated' inflects as a whole in most languages.",
      },
      "org.projectOverview.plan.goToFirstUnvalidated": {
        description:
          "Link in the inspector that opens the editor on this unit, scrolled to the first translated cell nobody has validated. Offered where the outstanding work is validation rather than translation.",
      },
      "org.projectOverview.plan.goToFirstUnrecorded": {
        description:
          "Link in the inspector and on a board row that opens the editor on this unit, scrolled to the first cell with no recorded take. Offered once the unit's text is finished and the outstanding work is recording. On a dubbing project it lands on the subtitle cell whose linked cue has no take.",
      },
      "org.projectOverview.plan.goToFirstUnsigned": {
        description:
          "Link that opens the editor at the first recorded take nobody has validated (selected and approved). 'Take' is what keeps it apart from goToFirstUnvalidated, which is about text. Not offered today — audio is judged on what has been recorded until AQU-490 ships.",
      },
      "org.projectOverview.plan.readoutTranslated": {
        description:
          "Hover tip, and accessible name, of the first percentage beside a text bar on the plan board and in its inspector: what that percentage stands for, as cells. \"1,530 of 1,533 translated\". Both numbers arrive already formatted for the reader's locale.",
        placeholders: { done: "Cells with target text, formatted — e.g. '1,530'.", total: "The unit's cells, formatted — e.g. '1,533'." },
      },
      "org.projectOverview.plan.readoutValidated": {
        description:
          "Hover tip, and accessible name, of the second percentage beside a text bar: how many cells are validated, out of the unit's cells. See readoutTranslated.",
        placeholders: { done: "Validated cells, formatted.", total: "The unit's cells, formatted." },
      },
      "org.projectOverview.plan.readoutRecorded": {
        description:
          "Hover tip, and accessible name, of the first percentage beside an audio bar: cells with a recorded take, out of the bar's own total — which on a dubbing project is the cue sheet's count, not the file's. See readoutTranslated.",
        placeholders: { done: "Cells with a take, formatted.", total: "Cells the audio is measured against, formatted." },
      },
      "org.projectOverview.plan.readoutAudioValidated": {
        description:
          "Hover tip, and accessible name, of the second percentage beside an audio bar: takes that have been validated, out of the bar's own total. Same English as readoutValidated on purpose — Sam's word for audio validation is 'validated' (2026-09-17); a language that distinguishes the two may.",
        placeholders: { done: "Validated takes, formatted.", total: "Cells the audio is measured against, formatted." },
      },
      "org.projectOverview.plan.filterPlaceholder": {
        description:
          "Placeholder in the plan's filter box. Ends in an ellipsis; the matching aria-label does not. Matches a unit's displayed name and its book code.",
        maxLength: 24,
      },
      "org.projectOverview.plan.filterAria": {
        description:
          "Accessible name for the plan's filter box. Says what typing here does; unlike the visible placeholder it must NOT end in an ellipsis.",
      },
      "org.projectOverview.plan.showingCount": {
        description:
          "Footer line under a filtered plan, saying how much of it is on screen. The summary pills above always count the WHOLE project, so this is the only place the filtered figure appears.",
        placeholders: {
          shown: "Units passing the filter — a number.",
          total: "Units in the project — a number.",
        },
      },
      "org.projectOverview.plan.viewStatus": {
        description:
          "Button that arranges the plan grouped by status (the default). Paired with 'In order'.",
        maxLength: 14,
      },
      "org.projectOverview.plan.viewOrder": {
        description:
          "Button that arranges the plan as one flat list in canonical order — Bible book order, or file order. Paired with 'By status'.",
        maxLength: 14,
      },
      "org.projectOverview.plan.needsDate": {
        description:
          "Toggle that narrows the plan to units with no target date and no Done mark — a planner's to-do list.",
        maxLength: 16,
      },
      "org.projectOverview.plan.collapseAll": {
        description:
          "Button in the plan board's toolbar, after the By status / In order toggle, that folds every status group down to its header and count in one click. Shown while at least one group is open; its twin expandAll takes over once all are folded. Disabled in the In order arrangement, which has no groups.",
        maxLength: 16,
      },
      "org.projectOverview.plan.expandAll": {
        description:
          "The same button as collapseAll once every group on the board is folded: one click opens them all. Keep it the same length as collapseAll so the toolbar does not shift between the two.",
        maxLength: 16,
      },
      "org.projectOverview.plan.collapseAllTooltip": {
        description: "Hover text of the collapseAll button. A short sentence saying what one click does.",
      },
      "org.projectOverview.plan.expandAllTooltip": {
        description: "Hover text of the expandAll button. A short sentence saying what one click does.",
      },
      "org.projectOverview.plan.folderAll": {
        description:
          "Header of the single group the plan board's in-order arrangement draws when a project keeps none of its files in folders — every row sits under it, so it can be folded like any folder. Beside the count of rows.",
        maxLength: 16,
      },
      "org.projectOverview.plan.folderTallyOverdue": {
        description:
          "One term of a folder header's tally on the plan board's in-order arrangement: how many rows inside the folder are overdue. Terms are joined with shortfallPair — \"3 done · 1 nearly complete\" — and only the non-zero ones appear. Same vocabulary as the group headings, lower case.",
        placeholders: { count: "Rows in the folder with this status — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.folderTallySoon": {
        description:
          "One term of a folder header's tally on the plan board's in-order arrangement: how many rows inside the folder are due soon. Terms are joined with shortfallPair — \"3 done · 1 nearly complete\" — and only the non-zero ones appear. Same vocabulary as the group headings, lower case.",
        placeholders: { count: "Rows in the folder with this status — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.folderTallyNearlyComplete": {
        description:
          "One term of a folder header's tally on the plan board's in-order arrangement: how many rows inside the folder are nearly complete. Terms are joined with shortfallPair — \"3 done · 1 nearly complete\" — and only the non-zero ones appear. Same vocabulary as the group headings, lower case.",
        placeholders: { count: "Rows in the folder with this status — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.folderTallyInProgress": {
        description:
          "One term of a folder header's tally on the plan board's in-order arrangement: how many rows inside the folder are in progress. Terms are joined with shortfallPair — \"3 done · 1 nearly complete\" — and only the non-zero ones appear. Same vocabulary as the group headings, lower case.",
        placeholders: { count: "Rows in the folder with this status — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.folderTallyNotStarted": {
        description:
          "One term of a folder header's tally on the plan board's in-order arrangement: how many rows inside the folder are not started. Terms are joined with shortfallPair — \"3 done · 1 nearly complete\" — and only the non-zero ones appear. Same vocabulary as the group headings, lower case.",
        placeholders: { count: "Rows in the folder with this status — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.folderTallyDone": {
        description:
          "One term of a folder header's tally on the plan board's in-order arrangement: how many rows inside the folder are done. Terms are joined with shortfallPair — \"3 done · 1 nearly complete\" — and only the non-zero ones appear. Same vocabulary as the group headings, lower case.",
        placeholders: { count: "Rows in the folder with this status — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.chapters": {
        description: "Inspector heading over the grid of chapter tiles for a Bible book. A plural noun naming what is below it, not a sentence — the colour legend shares this line and the grid says how it measures.",
        maxLength: 16,
      },
      "org.projectOverview.plan.sections": {
        description: "Inspector heading over the grid of section tiles for a non-Scripture unit — an episode's scenes, a document's headings. The counterpart of the chapters heading; see it.",
        maxLength: 16,
      },
      "org.projectOverview.plan.chapterCount": {
        description: "Part of the inspector subtitle, e.g. \"1,007 cells \u00b7 21 chapters \u00b7 Tok Pisin\".",
        placeholders: { count: "Chapters in the unit — a number." },
      },
      "org.projectOverview.plan.sectionCount": {
        description: "Part of the inspector subtitle for a non-Scripture unit.",
        placeholders: { count: "Sections in the unit — a number." },
      },
      "org.projectOverview.plan.unnumberedLine": {
        description:
          "Chip in the plan inspector's chapter card for a line that has no verse reference — usually one added by hand in the editor — where a numbered verse's chip would print '12:4'. The line counts with the chapter of the line above it. It may already hold text, so do not call it empty.",
        maxLength: 20,
      },
      "org.projectOverview.plan.headingLine": {
        description:
          "Chip in the plan inspector's chapter card for a section heading, such as 'The Creation', where a numbered verse's chip would print '12:4'. Opens that line in the editor. A heading with a verse below it shows headingChipAt instead; this bare word is for one at the end of a chapter.",
        maxLength: 20,
      },
      "org.projectOverview.plan.headingChipAt": {
        description:
          "Chip in the plan inspector's chapter card for a section heading that has a verse below it: the word 'Heading' and the verse the heading introduces, joined the way the board joins two fragments (see shortfallPair). Use the same word as headingLine. Its tooltip is headingBefore.",
        placeholders: { verse: "The verse just below the heading, as its chip prints it, e.g. '1:6'. Not translated." },
        maxLength: 28,
      },
      "org.projectOverview.plan.titleLine": {
        description:
          "Chip on the plan inspector's front-matter card (the part of a book before chapter 1) for a book's title, running header, table-of-contents line or introduction paragraph. Opens that line in the editor.",
        maxLength: 20,
      },
      "org.projectOverview.plan.headingBefore": {
        description:
          "Tooltip and screen-reader name of a 'Heading' chip in the plan inspector's chapter card, saying which line it opens: the heading printed just before that verse.",
        placeholders: { verse: "The verse below the heading, as its chip prints it, e.g. '3:1'." },
      },
      "org.projectOverview.plan.headingAfter": {
        description:
          "Tooltip and screen-reader name of a 'Heading' chip in the plan inspector's chapter card for a heading at the end of a chapter with no verse below it: the heading printed just after that verse.",
        placeholders: { verse: "The verse above the heading, as its chip prints it, e.g. '3:24'." },
      },
      "org.projectOverview.plan.unnumberedBefore": {
        description:
          "Tooltip and screen-reader name of an 'Unnumbered line' chip in the plan inspector's chapter card (a line with no verse reference), saying which line it opens: the one just before that verse.",
        placeholders: { verse: "The verse below the line, as its chip prints it, e.g. '2:1'." },
      },
      "org.projectOverview.plan.unnumberedAfter": {
        description:
          "Tooltip and screen-reader name of an 'Unnumbered line' chip in the plan inspector's chapter card (a line with no verse reference), saying which line it opens: the one just after that verse.",
        placeholders: { verse: "The verse above the line, as its chip prints it, e.g. '2:5'." },
      },
      "org.projectOverview.plan.wordChipOrdinal": {
        description:
          "Tooltip and screen-reader name of a chip that prints a word instead of a verse number, when several such chips on the card would otherwise have the same name (two headings stacked before one verse, or several title lines on a book's front matter). Says which of them this is, in file order, e.g. 'Heading before 3:1 (2 of 2)'.",
        placeholders: {
          line: "The chip's name without the count, already translated: e.g. 'Heading before 3:1' or 'Title or intro'.",
          index: "Its position among the chips with that word — a number.",
          count: "How many chips on the card print that word — a number.",
        },
      },
      "org.projectOverview.plan.unnumberedInChapter": {
        description:
          "Note in the plan inspector's chapter card, shown only when the selected chapter holds lines with no verse reference. Explains that they count toward this chapter's progress because the line above them is in it.",
        placeholders: { count: "Lines with no verse reference in this chapter — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.unnumberedInFrontMatter": {
        description:
          "The same note as unnumberedInChapter, on the card for a book's front matter (the part before chapter 1: its title, introduction, and any line someone added above the first verse). Front matter is not a chapter, so it names the book's front matter instead. Use the same words for 'front matter' as the tile label frontMatter.",
        placeholders: { count: "Lines with no verse reference in the front matter — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.chaptersShort": {
        description:
          "Summary line above the inspector's chapter grid: how many of this unit's chapters still have outstanding cells in them. Counts chapters, not cells — the cell figure is the shortfall line above.",
        placeholders: { count: "Chapters with outstanding cells — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.frontMatterShort": {
        description:
          "Summary line above the inspector's chapter grid when the only outstanding cells sit in the book's front matter (its title, introduction, or a line added above the first verse), which is not a chapter. Same position and tone as chaptersShort. Use the same words for 'front matter' as the tile label frontMatter.",
      },
      "org.projectOverview.plan.frontMatterAndChaptersShort": {
        description:
          "Summary line above the inspector's chapter grid when the book's front matter AND some chapters still have outstanding cells: \"Front matter and 2 chapters short\". Same position and tone as chaptersShort. Use the same words for 'front matter' as the tile label frontMatter.",
        placeholders: { count: "Chapters with outstanding cells, not counting the front matter — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.chaptersComplete": {
        description:
          "Second summary line above the inspector's chapter grid, counting the chapters with nothing outstanding left in them against the unit's total.",
        placeholders: {
          done: "Chapters with nothing outstanding — a number.",
          total: "Chapters in the unit — a number.",
        },
      },
      "org.projectOverview.plan.gridLegendComplete": {
        description:
          "Legend label under the chapter grid, beside the swatch for a chapter with nothing outstanding in either medium. Read as one of three fragments in a row — 'all complete · text short · audio short' — so keep it a phrase, not a sentence.",
      },
      "org.projectOverview.plan.gridLegendTextShort": {
        description:
          "Legend label under the chapter grid, beside the swatch for a chapter still missing translated or validated text. Read as one of three fragments in a row.",
      },
      "org.projectOverview.plan.gridLegendAudioShort": {
        description:
          "Legend label under the chapter grid, beside the swatch for a chapter whose text is done but whose recordings are not. Read as one of three fragments in a row.",
      },
      "org.projectOverview.plan.chapterTitle": {
        description:
          "Heading of the chapter card that opens under the inspector's grid when a reader clicks a tile. A section with no chapter number of its own — a document's \"Scene 4\" — uses its own name instead and never reaches this string.",
        placeholders: { chapter: "The chapter number — a number, not translated." },
        maxLength: 18,
      },
      "org.projectOverview.plan.queueTranslateValidate": {
        description:
          "Label above a row of verse buttons on the plan board's chapter card: the lines nobody has " +
          "translated yet, which then also need validating. {count} is how many lines are in the row.",
        placeholders: { count: "How many lines (a number)." },
      },
      "org.projectOverview.plan.queueValidate": {
        description:
          "Label above the chapter card's row of lines that are translated but not validated yet.",
        placeholders: { count: "How many lines (a number)." },
      },
      "org.projectOverview.plan.queueRecordValidate": {
        description:
          "Label above the chapter card's row of lines with no recording yet (which then also need " +
          "the recording validated).",
        placeholders: { count: "How many lines (a number)." },
      },
      "org.projectOverview.plan.queueValidateRecording": {
        description: "Label above the chapter card's row of lines whose recording nobody has validated yet.",
        placeholders: { count: "How many lines (a number)." },
      },
      "org.projectOverview.plan.frontMatter": {
        description:
          "A Bible book's USFM front matter — a book title, running headers, an introduction: cells that belong to the book but to no chapter. Written in lower case, because on a plan row it is read as a fragment in the slot where 'chapters 2 and 3' would sit: where the outstanding cells are when only the front matter is short. The tile beneath the inspector's chapter grid and the title of that tile's card show it with its first letter capitalised, as labels standing alone.",
        maxLength: 14,
      },
      "org.projectOverview.plan.tileAria": {
        description:
          "Accessible name of one chapter tile in the inspector's grid. A sighted reader gets the colour and the number; a screen-reader user gets this instead, so it must carry both facts on its own.",
        placeholders: {
          chapter: "The chapter number — a number, not translated.",
          count: "Outstanding cells in that chapter — a number, and the one the plural agrees with.",
        },
      },
      "org.projectOverview.plan.tileAriaSection": {
        description:
          "Accessible name of a tile that is NOT a numbered chapter — USFM front matter, a one-chapter book, or a document's own section name. Those cannot sit on the numbered grid and must not be announced as \"Chapter Scene 4\", so they name themselves instead.",
        placeholders: {
          section: "The section's own key, e.g. a book code or a scene name. Not translated.",
          count: "Outstanding cells in that section — a number, and the one the plural agrees with.",
        },
      },
      "org.projectOverview.plan.assignedTo": {
        description:
          "Label above the inspector's list of the people given part of this unit to work on.",
      },
      "org.projectOverview.plan.assign": {
        description:
          "Button beside an unassigned slice of a unit that opens the assignee picker — the imperative verb. dialog.assign.submit is the confirm button inside that dialog and reads the same in English by coincidence; a language that splits 'open the picker' from 'commit the choice' needs both.",
      },
      "org.projectOverview.plan.assignmentScope": {
        description:
          "One row of the inspector's assignment list: what a person has been given and how big it is — \"Chapters 3–9 · 412 cells\". Plural-governed by {count}: a one-cell assignment reads \"· 1 cell\".",
        placeholders: {
          scope: "The assigned slice, already formatted by the caller — e.g. 'Chapters 3–9' or a file name. Not translated.",
          count: "Cells in that slice — a number.",
        },
      },
      "org.projectOverview.plan.assignmentDue": {
        description:
          "Tail of an assignment row, saying when that person's slice is due. Lower case: it follows the scope on the same line. org.orgHome.dueDate is the capitalised, standalone version on a project row.",
        placeholders: { date: "A short calendar date, already formatted." },
      },
      "org.projectOverview.plan.assignmentNoDeadline": {
        description:
          "Fills the same slot as the due date on an assignment nobody has dated, so the row keeps its shape. Lower case for the same reason.",
      },
      "org.projectOverview.plan.shortfallInChapters": {
        description:
          "Tail of one person's line in the inspector's Assigned to section, naming which chapters their outstanding work is in — \"2 to validate \u00b7 ch. 12\". Abbreviate 'chapter' the way a reader of this language would in a list: the panel is narrow and the count in front of it has already been shortened for the same reason.",
        placeholders: {
          list: "The chapter numbers, already joined into one list by the caller — e.g. '12 and 40'. Not translated.",
        },
        maxLength: 12,
      },
      "org.projectOverview.plan.unassignedChapters": {
        description:
          "Warning under the inspector's assignment list: chapters of this unit nobody has been made responsible for. The count is what makes it actionable, so it stays in the sentence.",
        placeholders: { count: "Chapters with no assignee — a number; it also selects the plural form." },
      },
      "org.projectOverview.plan.everyChapterAssigned": {
        description:
          "The reassuring counterpart of the unassigned-chapters warning, shown when nothing in the unit is left over. A full sentence, because it is the end of the story rather than a label.",
      },
      "org.projectOverview.plan.moreAssignees": {
        description:
          "Overflow chip closing a truncated row of assignee avatars: how many people the row could not fit.",
        placeholders: { count: "Assignees not shown — a number." },
      },
      "org.validationProgress.validated": {
        description:
          "Head of a validator's progress line (AQU-1969): how many of the lines this person was asked to validate carry THEIR OWN approval of the current wording — not whether someone else approved them. 'Ana · Deuteronomy 1–10 · Validated 34 of 40 · 6 left'. Shown when there are no recordings to judge.",
        placeholders: {
          validated: "Lines this person has approved as they read now — a number, already formatted.",
          total: "Lines theirs to approve — a number, already formatted.",
        },
      },
      "org.validationProgress.textValidated": {
        description:
          "The same head as org.validationProgress.validated, used when the line beneath it reports recordings too, so the written text names itself.",
        placeholders: {
          validated: "Lines whose text this person has approved as it reads now — a number, already formatted.",
          total: "Lines theirs to approve — a number, already formatted.",
        },
      },
      "org.validationProgress.audioValidated": {
        description:
          "Head of a validator's recordings line: how many lines' recordings carry this person's own approval.",
        placeholders: {
          validated: "Lines whose recording this person has approved — a number, already formatted.",
          total: "Lines theirs to approve — a number, already formatted.",
        },
      },
      "org.validationProgress.left": {
        description:
          "Middle term of a validator's progress line: lines ready for them to approve that they have not approved yet. Follows the head after a middle dot.",
        placeholders: { count: "Lines still to approve — a number; it also selects the plural form." },
      },
      "org.validationProgress.changedSince": {
        description:
          "Term of a validator's progress line: lines this person HAD approved whose wording (or recording) changed afterwards, so their approval no longer counts. Short for 'changed since they approved'; part of the 'left' count before it.",
        placeholders: { count: "Lines changed since this person approved them — a number; it also selects the plural form." },
      },
      "org.validationProgress.waitingOnTranslation": {
        description:
          "Last term of a validator's text line: lines with no translation yet, so nothing to approve — the translator's backlog, not the validator's. Lower case: it follows the other terms on the same line.",
        placeholders: { count: "Lines not translated yet — a number; it also selects the plural form." },
      },
      "org.validationProgress.waitingOnRecording": {
        description:
          "Last term of a validator's recordings line: lines nobody has recorded yet, so there is nothing to approve. Lower case: it follows the other terms on the same line.",
        placeholders: { count: "Lines not recorded yet — a number; it also selects the plural form." },
      },
      "org.validationProgress.kindChip": {
        description:
          "Small chip beside a person's name in the plan inspector's 'Assigned to' list: this person was given only the validating of these lines, not the translating.",
        maxLength: 16,
      },
      "org.validationProgress.heading": {
        description:
          "Small heading over the list of validate-only assignments on the project Team card and the org's Team workload, each line showing how much of their own approving a person has done.",
      },
      "org.memberActivityPanel.fileRollupSummary": {
        description:
          "Compact numeric summary beside a file's name in the per-member file-worked-on rollup: how many cells and words this member touched in the file, and when they last touched it. Not pluralized on purpose — English always reads 'cells'/'words' here regardless of count, matching the source's existing behavior.",
        placeholders: {
          cells: "Number of cells this member touched in the file.",
          words: "Number of words this member touched in the file.",
          timestamp: "Already locale-formatted date/time of the member's last activity in this file, or an em dash when unknown.",
        },
      },
      "org.teamDetail.changeRoleTitleFor": {
        description:
          "Change-role dialog title on TeamDetail, used for both the member org-role dialog and the project team-grant-role dialog, once a target is known. Falls back to org.membersPage.changeRoleAria ('Change role' alone) before a target is picked.",
        placeholders: { name: "The member's username, or the project's name — not translated." },
      },
      "org.teamDetail.attachProjectDialogTitle": {
        description: "Title of the attach-project dialog on TeamDetail, naming the team a project is being attached to.",
        placeholders: { name: "The team's name — not translated." },
      },
      "org.teamDetail.teamSettingsAriaLabel": {
        description:
          "Accessible name for the icon-only gear button on TeamDetail's header that links to this team's settings page.",
      },
      "org.teamDetail.sectionsAriaLabel": {
        description: "Accessible name for the Projects/Members/Overview tab list on TeamDetail.",
      },
      "org.teamDetail.addedColumn": {
        description:
          "Sortable column heading on TeamDetail's projects and members tables for when the project or person was added to the team. Also the DateTooltip hover prefix on that cell (short calendar date visible, labeled datetime on hover).",
        maxLength: 16,
      },
      "org.offlineProjects.syncedAt": {
        description:
          "Desktop app, offline: trailing note on each row of the downloaded-projects list (OfflineProjectsPage), saying when that project's offline copy last caught up with the server.",
        placeholders: {
          when: "A relative time from the app's formatter, e.g. \"3 hours ago\" or \"yesterday\".",
        },
      },
      "org.offlineProjects.storeErrorTitle": {
        description:
          "Desktop app, offline: heading on the downloaded-projects page (OfflineProjectsPage) when the on-device offline storage failed to open, so the list can't be read. Distinct from the empty state — projects may still be on disk.",
      },
      "org.offlineProjects.storeErrorDescription": {
        description:
          "Desktop app, offline: body under org.offlineProjects.storeErrorTitle. Tells the user to restart the app and reassures them nothing downloaded or unsynced was lost.",
      },
      "org.projectOverview.offlineDownloadingProgress": {
        description:
          "Overflow-menu label on ProjectOverview's offline download item (Tauri desktop app, Phase 5), shown while 'Make available offline' is downloading and file-count progress is known. Falls back to org.projectOverview.offlineDownloading before the first file completes.",
        placeholders: {
          done: "Files downloaded so far — a number.",
          total: "Total files in the project being downloaded — a number.",
        },
      },
      "org.projectOverview.saveMediaOffline": {
        description: "Overflow-menu item on ProjectOverview (Tauri desktop) for a project already available offline: copies its recorded and generated audio onto this device so it plays without a connection.",
      },
      "org.projectOverview.offlineMediaSaving": {
        description: "Badge next to the project title while 'Save audio for offline' runs.",
        placeholders: { done: "Audio clips processed so far — a number.", total: "Total audio clips in the project — a number." },
      },
      "org.projectOverview.offlineMediaSaved": {
        description: "Badge after 'Save audio for offline' finishes.",
        placeholders: { count: "Audio clips now on this device — a number.", failed: "Clips that could not be downloaded (deleted or failed) — a number." },
      },
      "org.projectOverview.offlineMediaBudget": {
        description: "Badge when 'Save audio for offline' stopped because the on-device audio storage limit was reached.",
        placeholders: { count: "Audio clips on this device — a number.", total: "Total audio clips in the project — a number." },
      },
      "org.projectOverview.offlineMediaUnavailable": {
        description: "Badge when this device has no persistent storage for audio, so 'Save audio for offline' could not run.",
      },
      "org.projectOverview.offlineRemoveBlocked": {
        description:
          "Inline error shown on ProjectOverview (Tauri desktop app, Phase 5) when 'Remove offline copy' is blocked because locally queued writes haven't reached the server yet. Full sentence, two sentences, second is an instruction.",
        placeholders: {
          count: "How many locally queued writes haven't synced yet.",
        },
      },
      "org.projectOverview.archiveConfirmBody": {
        description:
          "Body of the archive-project confirmation. 'Archived projects' is the page of that name (editor.navTitle.archivedProjects).",
        placeholders: {
          name: "The project's name, not translated.",
        },
      },
      "org.projectOverview.archiveConfirmBodyNoName": {
        description: "The same confirmation body when the project's name is not known.",
      },
      "org.access.person.title": {
        description: "AQU-2323: page title of the person inspector, which lists every place one person can open.",
        placeholders: { name: "The person's name or username; never translated." },
      },
      "org.access.person.back": { description: "AQU-2323: link from the person inspector back to the People & access page." },
      "org.access.person.lastActive": {
        description: "AQU-2323: header line in the person inspector.",
        placeholders: { time: "Relative time, already localized, e.g. \"3 days ago\"." },
      },
      "org.access.person.grantCount": {
        description: "AQU-2323: header count of the person's direct grants the viewer can see.",
        placeholders: { count: "A number." },
      },
      "org.access.person.reachesProjects": {
        description: "AQU-2323: header count of the projects the person can open, among those the viewer can see.",
        placeholders: { count: "A number." },
      },
      "org.access.person.removeAll": { description: "AQU-2323: button in the person inspector header. Opens a confirmation listing every grant to remove." },
      "org.access.person.whereHeading": {
        description: "AQU-2323: heading of the tree of places the person can open.",
        placeholders: { name: "The person's name or username; never translated." },
      },
      "org.access.person.nowhere": {
        description: "AQU-2323: empty state of the tree when the person opens no place the viewer can see.",
        placeholders: { name: "The person's name or username; never translated." },
      },
      "org.access.person.reasonDirect": { description: "AQU-2323: one-line reason under a place: the person's role is granted at this place itself." },
      "org.access.person.reasonCreator": { description: "AQU-2323: one-line reason under a project: the person has its role because they created the project." },
      "org.access.person.reasonVia": {
        description: "AQU-2323: one-line reason under a place: the role comes from a grant at another place.",
        placeholders: { place: "Name of the team, organization or project the role is set at; never translated." },
      },
      "org.access.person.reasonViaHidden": { description: "AQU-2323: one-line reason when the place the role comes from is hidden from the viewer." },
      "org.access.person.reasonAlso": {
        description: "AQU-2323: second line under a place where two grants give the same role.",
        placeholders: { list: "Names of the other places that give the same role, comma separated; never translated." },
      },
      "org.access.person.reasonRedundant": {
        description: "AQU-2323: second line under a place where the grant set here is not needed, because other places already give the same role.",
        placeholders: { list: "Names of the places that already give the role; never translated." },
      },
      "org.access.person.hiddenPlace": { description: "AQU-2323: stands in for the name of a team or organization the viewer cannot see, inside a list of places." },
      "org.access.person.orgCount": {
        description: "AQU-2323: part of the No access summary, e.g. \"1 organization · 2 projects\".",
        placeholders: { count: "A number." },
      },
      "org.access.person.noAccessTitle": { description: "AQU-2323: title of the collapsed row that holds every place the person cannot open." },
      "org.access.person.noAccessHint": { description: "AQU-2323: hint on the No access row: choosing a place opens Give access for it." },
      "org.access.person.giveHere": { description: "AQU-2323: button on a row of the No access list. Opens Give access with this person and place filled in." },
      "org.access.person.giveHereAriaLabel": {
        description: "AQU-2323: accessible name of a No access row.",
        placeholders: {
          name: "The person's name or username; never translated.",
          path: "Scope breadcrumb of the place, e.g. \"Biblica › Pattani\"; never translated.",
        },
      },
      "org.access.person.grantsHeading": { description: "AQU-2323: heading of the list of the person's direct grants." },
      "org.access.person.noGrants": { description: "AQU-2323: empty state of the grants list." },
      "org.access.person.grantedBy": {
        description: "AQU-2323: line on a grant card.",
        placeholders: { name: "Username of the person who gave the grant.", date: "Localized date." },
      },
      "org.access.person.grantedOn": {
        description: "AQU-2323: line on a grant card when who gave it is not recorded.",
        placeholders: { date: "Localized date." },
      },
      "org.access.person.grantedUnknown": { description: "AQU-2323: line on a grant card when neither who nor when is recorded." },
      "org.access.person.gives": {
        description: "AQU-2323: line on a grant card: the places that depend on this grant.",
        placeholders: { list: "Counts joined with \" · \", e.g. \"1 team · 3 projects\"." },
      },
      "org.access.person.redundant": { description: "AQU-2323: amber note on a grant card: other grants already give everything this one gives." },
      "org.access.person.creatorCard": { description: "AQU-2323: note on the card for a project the person created; that role cannot be removed." },
      "org.access.person.removeGrant": {
        description: "AQU-2323: accessible name of the Remove button on a grant card.",
        placeholders: {
          role: "Localized role label.",
          path: "Scope breadcrumb of the place; never translated.",
        },
      },
      "org.access.person.historyHeading": { description: "AQU-2323: heading of the person's access history." },
      "org.access.person.historyEmpty": { description: "AQU-2323: empty state of the history list." },
      "org.access.person.historyNote": { description: "AQU-2323: note under the history: says which changes are recorded and that others are not." },
      "org.access.person.history.granted": {
        description: "AQU-2323: history entry.",
        placeholders: { by: "Username of the person who gave the grant.", role: "Localized role label.", path: "Scope breadcrumb; never translated." },
      },
      "org.access.person.history.grantedNoActor": {
        description: "AQU-2323: history entry when who gave the grant is not recorded.",
        placeholders: { role: "Localized role label.", path: "Scope breadcrumb; never translated." },
      },
      "org.access.person.history.changed": {
        description: "AQU-2323: history entry for a role change.",
        placeholders: { by: "Username of who changed it.", path: "Scope breadcrumb; never translated.", before: "Localized role label before.", after: "Localized role label after." },
      },
      "org.access.person.history.changedNoActor": {
        description: "AQU-2323: history entry for a role change when who changed it is not recorded.",
        placeholders: { path: "Scope breadcrumb; never translated.", before: "Localized role label before.", after: "Localized role label after." },
      },
      "org.access.person.history.removed": {
        description: "AQU-2323: history entry for a removed grant.",
        placeholders: { by: "Username of who removed it.", role: "Localized role label.", path: "Scope breadcrumb; never translated." },
      },
      "org.access.person.history.removedNoActor": {
        description: "AQU-2323: history entry for a removed grant when who removed it is not recorded.",
        placeholders: { role: "Localized role label.", path: "Scope breadcrumb; never translated." },
      },
      "org.files.connectFolder": { description: "Add-menu item and empty-state button on the organization Files page to connect an external folder." },
      "org.files.searchPlaceholder": { description: "Search input placeholder and aria-label on the organization Files tree." },
      "org.files.noMatches": { description: "Shown inside the organization Files tree when search matches nothing." },
      "org.files.loadError": { description: "Error heading shown when organization files fail to load." },
      "org.files.forbidden": { description: "Permission-denied message shown when the viewer cannot access organization files." },
      "org.files.emptyTitle": { description: "Empty-state card heading on the organization Files page." },
      "org.files.emptyBody": { description: "Empty-state explanation under No files yet on the organization Files page." },
      "org.files.adminsOnly": { description: "Tooltip and aria-label on the padlock icon beside an admins-only organization folder." },
      "org.files.folderSettings": { description: "Accessible label on the settings button next to a connected organization folder." },
      "org.files.lostConnection": { description: "Inline status label beside a connected folder that lost access." },
      "org.files.reconnected": {
        description: "Toast shown after reconnecting a connected folder.",
        placeholders: { name: "Folder name." },
      },
      "org.files.moveLabel": {
        description: "Accessible label on the drag grip and Move menu trigger of a file or folder row.",
        placeholders: { name: "File or folder name." },
      },
      "org.files.moveTo": { description: "Heading inside the keyboard/click Move-to menu on an organization file or folder." },
      "org.files.noOtherFolders": { description: "Disabled menu item shown when no other folder destinations exist for moving an item." },
      "org.files.folderFailed": { description: "Error message shown when creating a new folder in organization Files fails." },
      "org.files.uploadSuccess": {
        description: "Toast shown after uploading a file to organization Files.",
        placeholders: { name: "Uploaded file name." },
      },
      "org.files.uploadFailed": {
        description: "Error toast shown when uploading a file to organization Files fails.",
        placeholders: { name: "Uploaded file name." },
      },
      "org.files.provider.dropbox": { description: "Provider name shown beside a connected Dropbox folder." },
      "org.files.provider.box": { description: "Provider name shown beside a connected Box folder." },
      "org.files.provider.local_folder": { description: "Provider label shown beside a connected local folder on this computer." },
      "org.files.drag.dropOnFolder": { description: "Drag ghost hint while dragging outside a valid drop target." },
      "org.files.drag.alreadyHere": { description: "Drag ghost hint when hovering the item's current parent folder." },
      "org.files.drag.moveTo": {
        description: "Drag ghost hint while hovering a valid destination folder.",
        placeholders: { name: "Destination folder name or Files." },
      },
      "org.files.refuse.connectedChild": {
        description: "Refusal hint/toast when trying to move an item organized inside a connected source folder.",
        placeholders: { source: "Connected source name (e.g. Google Drive)." },
      },
      "org.files.refuse.cycle": { description: "Refusal hint when trying to drop a folder into itself or a subfolder." },
      "org.files.refuse.connectedTarget": {
        description: "Refusal hint/toast when trying to drop an item into a connected external folder.",
        placeholders: { source: "Connected source name (e.g. Google Drive)." },
      },
      "org.files.moved": {
        description: "Toast shown after moving an item when no project assignments changed.",
        placeholders: { place: "Destination folder name or Files." },
      },
      "org.files.movedNowUsed": {
        description: "Toast shown after moving an item into a folder that gives new project assignments.",
        placeholders: { place: "Destination folder name or Files.", projects: "Comma-separated project names." },
      },
      "org.files.movedNoLongerUsed": {
        description: "Toast shown after moving an item out of a folder that removes project assignments.",
        placeholders: { place: "Destination folder name or Files.", projects: "Comma-separated project names." },
      },
      "org.files.movedBoth": {
        description: "Toast shown after moving an item between folders when some projects are gained and others are lost.",
        placeholders: {
          place: "Destination folder name or Files.",
          added: "Comma-separated gained project names.",
          lost: "Comma-separated lost project names.",
        },
      },
      "org.files.moveFailed": {
        description: "Error toast shown when moving an organization file or folder fails.",
        placeholders: { name: "File or folder name." },
      },
      "org.files.useInProjects": { description: "Heading of the popover where a file or folder is attached to projects." },
      "org.files.projectsUsing": {
        description: "Accessible label on the row button that opens project assignments.",
        placeholders: { name: "File or folder name.", projects: "Project names or none-added message." },
      },
      "org.files.noneAddedHere": { description: "Accessible fallback snippet when no projects are attached directly at this row." },
      "org.files.folderIncludesFuture": { description: "Helper note under the project checklist when editing a folder." },
      "org.files.noProjects": { description: "Shown inside the Use-in-projects popover when the organization has no active projects." },
      "org.files.projectToggleFailed": { description: "Error toast shown when attaching or detaching a project fails." },
      "org.files.settings.connectedTo": { description: "Field label above the connected provider name in Folder settings." },
      "org.files.settings.sourceAquilla": { description: "Provider fallback label when a folder lives directly in Aquilla." },
      "org.files.settings.saveBack": { description: "Checkbox label in Folder settings to export translations back into the connected folder." },
      "org.files.settings.pathPreview": {
        description: "Example output path shown below the save-back checkbox in Folder settings.",
        placeholders: { language: "Example language/project name.", file: "Example file name inside the folder." },
      },
      "org.files.settings.languageExample": { description: "Example language name used in the Folder settings output path preview." },
      "org.files.settings.fileNameFallback": { description: "Fallback placeholder filename shown when the folder has no files yet." },
      "org.files.settings.adminsOnly": { description: "Checkbox label in Folder settings restricting folder visibility to org admins." },
      "org.files.settings.saveFailed": { description: "Error toast shown when saving folder settings fails." },
      "org.files.connectDialog.body": { description: "Body text in the Connect-a-folder dialog explaining live folder support and current options." },
      "org.files.showArchived": {
        description: "Toolbar toggle button showing how many archived files can be revealed.",
        placeholders: { count: "Number of archived files." },
      },
      "org.files.archivedBadge": { description: "Badge shown on archived file rows when Show archived is active." },
      "org.files.archivedToast": {
        description: "Toast confirmation after archiving a file.",
        placeholders: { name: "The file name." },
      },
      "org.files.restoredToast": {
        description: "Toast confirmation after restoring an archived file.",
        placeholders: { name: "The file name." },
      },
      "org.files.archiveFailed": {
        description: "Error toast when archiving or restoring a file fails.",
        placeholders: { name: "The file name." },
      },
      "org.files.replaceSuccess": {
        description: "Toast confirmation after uploading a replacement version of a file.",
        placeholders: { version: "Version number.", name: "File name." },
      },
      "org.files.replaceSuccessSummary": {
        description: "Toast confirmation after uploading a replacement version, including diff summary counts.",
        placeholders: { version: "Version number.", name: "File name.", added: "Added units.", updated: "Changed units.", removed: "Removed units." },
      },
      "org.files.replaceFailed": {
        description: "Error toast when uploading a replacement version fails.",
        placeholders: { name: "File name." },
      },
      "org.files.versionOption": {
        description: "Select option formatting for a historical file version.",
        placeholders: { version: "Version number.", user: "Uploader name.", when: "Relative upload time." },
      },
      "org.files.download": { description: "Button to download the previewed file or exported document." },
      "org.files.details.uploadedByWhen": {
        description: "Metadata line inside an expanded file row showing who uploaded the latest version and when.",
        placeholders: { user: "Uploader name.", when: "Relative upload time." },
      },
      "org.files.details.previewSource": { description: "Button inside an expanded file row to preview the source file." },
      "org.files.details.replaceFile": { description: "Button inside an expanded file row to upload a new version replacing the file." },
      "org.files.details.archive": { description: "Button inside an expanded file row to archive the file." },
      "org.files.details.projectExportsHeading": { description: "Section heading inside an expanded file row listing per-project primary export previews." },
      "org.files.details.noProjectExports": { description: "Empty state text when no projects currently use this file." },
      "org.files.details.previewExport": { description: "Action button beside a project chip to preview its Lane 0 export." },
      "org.files.details.versionHistoryHeading": { description: "Section heading inside an expanded file row above the version history list." },
      "org.files.details.versionsError": { description: "Error text when loading version history fails." },
      "org.files.details.noVersions": { description: "Empty state text when a file has no version history entries yet." },
      "org.files.details.currentVersion": { description: "Label marking the active head version in the version history list." },
      "org.files.details.initialVersion": { description: "Label shown beside v1 in the version history list." },
      "org.files.details.viewDiff": { description: "Button on a version history row to open the diff dialog for that version." },
      "org.files.diff.title": {
        description: "Dialog title when inspecting differences between versions of a file.",
        placeholders: { name: "File name." },
      },
      "org.files.diff.fromVersion": { description: "Accessible label for the base version selector in the diff dialog." },
      "org.files.diff.toVersion": { description: "Accessible label for the target version selector in the diff dialog." },
      "org.files.diff.loading": { description: "Loading state message while computing a version diff." },
      "org.files.diff.error": { description: "Error state message when version diff loading or parsing fails." },
      "org.files.diff.changedCount": {
        description: "Badge and filter tab showing how many units were changed.",
        placeholders: { count: "Count of changed units." },
      },
      "org.files.diff.addedCount": {
        description: "Badge and filter tab showing how many units were added.",
        placeholders: { count: "Count of added units." },
      },
      "org.files.diff.removedCount": {
        description: "Badge and filter tab showing how many units were removed.",
        placeholders: { count: "Count of removed units." },
      },
      "org.files.diff.sizeDelta": {
        description: "Badge showing the byte size difference between two file versions.",
        placeholders: { delta: "Formatted byte delta such as +4.0 KB." },
      },
      "org.files.diff.binaryUnavailable": { description: "Notice shown in the diff dialog for binary formats that do not support unit-level text diffs." },
      "org.files.diff.noChanges": { description: "Message when two versions are byte-for-byte identical." },
      "org.files.diff.noTextChanges": { description: "Message when file bytes changed without changing extracted text units." },
      "org.files.diff.unchangedShort": { description: "Short badge label in version history when two versions are identical." },
      "org.files.diff.noTextChangesShort": { description: "Short badge label in version history when extracted text did not change." },
      "org.files.preview.targetLabel": { description: "Accessible label for the source/project switcher in the preview dialog." },
      "org.files.preview.sourceVersion": {
        description: "Option label in the preview switcher representing the source upload at a specific version.",
        placeholders: { version: "Version number." },
      },
      "org.files.preview.projectExport": {
        description: "Option label in the preview switcher representing a project's primary target export.",
        placeholders: { project: "Project name." },
      },
      "org.files.preview.modeLabel": { description: "Accessible label for toggling between Round-trip preview and Plain preview." },
      "org.files.preview.roundTrip": { description: "Tab label for round-trip layout/format preview." },
      "org.files.preview.plain": { description: "Tab label for plain HTML reading preview." },
      "org.files.preview.translatedProgress": {
        description: "Progress badge showing translated cell count in the primary target language for a project export preview.",
        placeholders: { translated: "Number of translated cells.", total: "Total active cells." },
      },
      "org.files.preview.notLinkedYet": {
        description: "Badge shown when a file is assigned to a project in org files but has not yet been imported/translated in that project.",
        placeholders: { project: "Project name." },
      },
      "org.files.preview.error": { description: "Error text when loading the file preview fails." },
      "org.files.preview.unsupported": { description: "Message shown when a file type has no inline preview." },
      "org.files.searchProjects": { description: "Placeholder inside the searchable Use in projects combobox." },
      "org.files.linkedToProject": {
        description: "Toast confirmation after adding and importing one org file into a project.",
        placeholders: { file: "The file name.", project: "The project name." },
      },
      "org.files.linkedManyToProject": {
        description: "Toast confirmation after adding and importing multiple org files from a folder into a project.",
        placeholders: { count: "Number of imported files.", project: "The project name." },
      },
      "org.files.linkToProjectFailed": {
        description: "Error toast when linking succeeded in settings but importing one or more org files into the project failed.",
        placeholders: { files: "Comma-separated list of file names that failed to import." },
      },
    },
  },
  surfaces: [],
})
