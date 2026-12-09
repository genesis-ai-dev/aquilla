/**
 * The tutorial videos: one short how-to per thing a person does in Aquilla
 * (docs/TUTORIAL-VIDEOS.md). A video's title, who it is for and every line its
 * voice says live here, not in its spec, so the voice can be made and the
 * manifest written without a browser, and so a line can be translated by key.
 *
 * Plain TypeScript: scripts/tutorials/* (Node) and the specs (Playwright) both
 * import this file.
 */

export type Audience = "everyone" | "translators" | "reviewers" | "leads"

export interface TutorialDef {
  /** The video's slug: its file name, its URL and its key in videos.json. */
  id: string
  title: string
  audience: Audience
  /** What the voice says, in the order it is said. The first line is the
   * video's description. */
  lines: Record<string, string>
}

export const TUTORIALS = [
  {
    id: "find-your-way-around",
    title: "Find your way around a project",
    audience: "everyone",
    lines: {
      intro: "Here's how to find your way around an Aquilla project.",
      files: "Your files live in the sidebar on the left. Click any file to open it.",
      columns: "In the editor, you read the source text on the left and write your translation on the right.",
      chapter: "To jump to another chapter, open the chapter navigator at the top.",
      progress: "Along the bottom, the status bar tracks your sync status, how much is translated, and what still needs validation.",
      outro: "That's the translation workspace. Everything you do in Aquilla starts right here.",
    },
  },
  {
    id: "translate-a-verse",
    title: "Translate a verse",
    audience: "translators",
    lines: {
      intro: "Here's how to translate a verse in Aquilla.",
      find: "Find a verse that still needs a translation. This one on the right is empty.",
      click: "Click the empty box beside the source text and type your translation.",
      save: "Press Enter, or click anywhere outside the box. Aquilla saves automatically, so there is no Save button.",
      outro: "Your verse is now saved and marked validated by you, and your team can see it right away.",
    },
  },
  {
    id: "validate-a-verse",
    title: "Validate a verse",
    audience: "reviewers",
    lines: {
      intro: "Here's how to validate a verse.",
      read: "Read the source text and the translation side by side.",
      ring: "When the translation looks right, click the validation circle beside it.",
      done: "It turns into a green checkmark, recording your validation under your name.",
      count: "In the status bar at the bottom, the unvalidated count drops as your team reviews more verses.",
      outro: "Changed your mind? Click the green checkmark to open the list and choose Remove your validation.",
    },
  },
  {
    id: "comment-on-a-verse",
    title: "Comment on a verse",
    audience: "everyone",
    lines: {
      intro: "Here's how to leave a comment on a verse.",
      open: "Hover over the verse, click More actions, and select Add comment.",
      write: "Type your note or question for the team.",
      post: "Click Post, and the thread appears right beside the verse with a comment icon in the gutter.",
      outro: "Teammates can reply here, and once the question is settled, you can resolve the thread.",
    },
  },
  {
    id: "export-your-work",
    title: "Export your work",
    audience: "leads",
    lines: {
      intro: "Here's how to export your work from Aquilla.",
      menu: "Click the three-dot menu at the top right of the editor, then choose Export.",
      format: "Pick the format you need from the list.",
      download: "Click Export, and Aquilla downloads a fresh copy straight to your computer.",
      outro: "Your latest translations are inside, ready to share with your team or move into your next step.",
    },
  },
  {
    id: "find-help",
    title: "Find help when you're stuck",
    audience: "everyone",
    lines: {
      intro: "Here's how to find help whenever you get stuck.",
      menu: "Click the question mark at the bottom left to open Help and community, then choose Help.",
      opens: "The help site opens in a new tab.",
      ask: "Type your question in plain words, and the help assistant answers straight from the guides.",
      browse: "You can also open the full guides and browse by topic on the left.",
      search: "Or use Search at the top to jump straight to a page.",
      outro: "Whenever you need a hand, that menu is always right there at the bottom left.",
    },
  },
  {
    id: "living-memory",
    title: "Set up Living Memory",
    audience: "leads",
    lines: {
      intro: "Here's how to set up Living Memory, your project's guide for the AI.",
      open: "Click Living Memory in the left sidebar.",
      parts: "Everything the AI needs lives in five places: Instructions, Terminology, Examples, Checks, and Source documents.",
      instructions: "Start with Instructions. Describe who you're translating for, the tone you want, and how to handle names.",
      saves: "Your notes save automatically, and every AI draft reads them.",
      outro: "As your team translates, corrects, and validates, Living Memory keeps growing with you.",
    },
  },
  {
    id: "built-in-checks",
    title: "Catch mistakes with built-in checks",
    audience: "translators",
    lines: {
      intro: "Here's how built-in checks catch mistakes as you translate.",
      flag: "When something looks off, the line number turns amber for a minor issue or red for a major one.",
      open: "Click the line number to see what's flagged. Here, the translation is missing the period at the end.",
      file: "Want to scan the whole file at once? Open the three-dot menu at the top right and choose Check file.",
      outro: "Once you fix the translation, the warning clears right away.",
    },
  },
  {
    id: "add-a-rule",
    title: "Add a rule and fix what it flags",
    audience: "leads",
    lines: {
      intro: "Here's how to add your own check and fix any lines that break it.",
      add: "Open Living Memory in the sidebar, go to Checks, and click Add check.",
      write: "Choose Write a check, then set a word or phrase the translation must or must not use. You can add an optional autofix too.",
      flag: "Back in the editor, any line that breaks your rule is highlighted. Click the marked word to see why.",
      panel: "Click the rule name on the card to open the rule panel and see every line it flagged.",
      fix: "Click Try to fix all to preview the changes. Nothing is saved until you review and click Apply.",
    },
  },
  {
    id: "terminology",
    title: "Keep key terms consistent",
    audience: "everyone",
    lines: {
      intro: "Here's how to keep key terms consistent across your project with Terminology.",
      select: "Highlight a word in the source text and click Add to terminology.",
      render: "Type your team's preferred rendering and click Add term.",
      marked: "Now that term is marked in the source everywhere it shows up.",
      missed: "If a translation misses the agreed word, the source term is underlined in amber so you can spot and fix it.",
      page: "You can view and manage all your terms anytime on the Terminology page in the sidebar.",
    },
  },
  {
    id: "import-a-file",
    title: "Import a file",
    audience: "leads",
    lines: {
      intro: "Here's how to bring a new file into your project.",
      open: "Click Import at the top right of the editor.",
      choose: "Pick New source text, then choose Upload files.",
      formats: "Aquilla handles scripture files, documents, subtitles, and more.",
      preview: "Review the preview first. Nothing gets added to your project until you confirm.",
      confirm: "Click Confirm import, and your file opens ready to translate.",
    },
  },
  {
    id: "media-view",
    title: "Find your way around the Media view",
    audience: "everyone",
    lines: {
      intro: "Here's how to find your way around the Media view.",
      open: "Click the Media button at the top of the file to switch from Text.",
      timeline: "The timeline runs across the top, with each recording placed as a take on the Target audio track.",
      source: "Your Source text sits right above it, so you can see which line each recording matches.",
      below: "Below the timeline, the Text tab shows your lines, and the Station tab sits right beside it.",
      panels: "Open the Panels menu in the top right to show or fold the Timeline, Text, and Station anytime.",
    },
  },
  {
    id: "trim-and-cut",
    title: "Trim and cut a recording",
    audience: "translators",
    lines: {
      intro: "Here's how to trim and cut a recording in the Station.",
      open: "Right-click a take on the timeline and choose Edit in the Station.",
      trim: "Drag the Start and End flags inward to trim off extra silence.",
      cut: "To cut out a section in the middle, drag across the waveform to select it, then click Delete this.",
      wait: "Cuts wait until you save, and Undo takes them right back.",
      save: "When it sounds right, click Save. Aquilla keeps the take's history, so you can always go back.",
    },
  },
  {
    id: "volume-and-fades",
    title: "Set a recording's volume and fades",
    audience: "translators",
    lines: {
      intro: "Here's how to adjust a recording's volume and fades.",
      open: "Right-click a take on the timeline and choose Edit in the Station.",
      volume: "Hover over the waveform to show its volume line, then drag it up or down to set the level.",
      fade: "To add a fade in or fade out, drag the round knob at either top corner inward.",
      outro: "The blue shading shows where the fade softens the audio. Both the timeline and your exports use these settings automatically.",
    },
  },
  {
    id: "link-a-source",
    title: "Link a project to a source project",
    audience: "leads",
    lines: {
      intro: "Here's how to link your project to a source project.",
      when: "Use a linked source when your team is translating from another team's translation rather than the original text.",
      open: "Click Import in the top right, then choose From another project.",
      choose: "Select the source project, choose One of its targets, and confirm which translation you want to work from.",
      review: "Click Review what will be added. Nothing changes until you click Link source project.",
      linked: "Once linked, the source text flows into your workspace, ready to translate.",
      upstream: "If the upstream team later revises a verse, your source text updates automatically.",
      stale: "Aquilla flags the changed line with a warning icon so you know to review your translation.",
    },
  },
  {
    id: "create-a-project",
    title: "Create a project",
    audience: "leads",
    lines: {
      intro: "Here's how to create a new project.",
      open: "On your organization's Projects page, click New project, then choose Start from scratch.",
      name: "Give it a clear Project name your team will recognize.",
      languages: "Set the Source language you're translating from, then add your first Language lane to translate into.",
      delivers: "Beside each language, choose what it delivers: Text, Audio, or Text and audio.",
      create: "Click Create project. You can add more language lanes anytime right from this page or in Settings.",
    },
  },
  {
    id: "preferences",
    title: "Set your personal preferences",
    audience: "everyone",
    lines: {
      intro: "Here's how to set your personal preferences.",
      open: "Open the account menu at the bottom of the sidebar and choose Preferences.",
      scope: "These settings apply to you across every project, and they save as you change them.",
      look: "Pick a Theme and an App font size that feel comfortable to read.",
      language: "UI language changes Aquilla's own menus and buttons without touching your project's languages.",
      profile: "You can also fill out your Translator profile so the AI tailors its answers to your context.",
      outro: "Your preferences stay with you across every project on this device.",
    },
  },
  {
    id: "invite-people",
    title: "Add people to a project",
    audience: "leads",
    lines: {
      intro: "Here's how to add people to a project.",
      open: "Open the project's Settings, go to Members, and click Add a member.",
      add: "If they already use Aquilla, type their username or email and choose a role.",
      lanes: "Pick the Language lanes they can work in, then check the summary line to confirm their access before you click Add.",
      link: "For someone new, switch to the Invite link tab. Pick a role and expiry, click Create invite link, and share it.",
      cap: "Invite links go up to Contributor. Add Project leads and Maintainers directly.",
    },
  },
  {
    id: "change-a-role",
    title: "Change someone's role",
    audience: "leads",
    lines: {
      intro: "Here's how to change what someone can do on a project.",
      open: "In Project Settings, open Members. Click the menu at the end of their row and choose Change role.",
      roles: "Each role includes everything below it, from Viewer up to Maintainer.",
      pick: "Pick their new role. You can assign roles up to your own level, as long as their current role is below yours.",
      done: "Click Save, and the new role takes effect right away.",
    },
  },
  {
    id: "remove-someone",
    title: "Remove someone from a project",
    audience: "leads",
    lines: {
      intro: "Here's how to remove someone from a project.",
      open: "In Project Settings, open Members, then click the menu at the end of their row.",
      remove: "Choose Remove direct access.",
      confirm: "Check I understand this action, then click Remove direct access.",
      more: "Any access they have through the organization, a team, or as project creator stays. To cut off every path in, choose Revoke all access.",
    },
  },
  {
    id: "add-a-language-lane",
    title: "Add a language lane",
    audience: "leads",
    lines: {
      intro: "Here's how to add a language lane to a project.",
      open: "Open Project Settings, go to General, and scroll to Languages.",
      add: "Click Add language lane, then type and pick the language.",
      name: "Add a custom name if you have more than one team translating the same language.",
      delivers: "Pick what it delivers: Text, Audio, or Text and audio. Then click Add language lane.",
      result: "The new language lane starts empty, and your team can switch to it in the editor.",
    },
  },
  {
    id: "staff-a-lane",
    title: "Put someone on a language lane",
    audience: "leads",
    lines: {
      intro: "Here's how to put someone to work on a single language lane.",
      open: "On the project's Overview page, find the Languages table. Open a language lane's menu and choose Staff.",
      search: "Search for the person you want to add.",
      role: "Pick Reviewer or Contributor.",
      confirm: "Check the summary, then click Add. They're now set up to work in that language lane.",
    },
  },
  {
    id: "manage-a-language-lane",
    title: "Manage a language lane",
    audience: "leads",
    lines: {
      intro: "Here's how to manage a project's language lanes.",
      rename: "In Project Settings under General, find Languages and click a language lane's name to rename it, then press Enter.",
      delivers: "Use Delivers to choose what it tracks: Text, Audio, or Text and audio.",
      archive: "To set a language lane aside, open its menu, choose Archive, and click Confirm archive. Nothing is deleted.",
      restore: "You can expand Archived and click Restore to bring it back at any time.",
    },
  },
  {
    id: "who-has-access",
    title: "See who can access what",
    audience: "leads",
    lines: {
      intro: "Here's how to see everyone's access across your organization at once.",
      open: "Open your organization's Members page and switch to the Matrix tab.",
      grid: "You'll see every member and their role in each project you can access.",
      add: "Click an empty cell to add someone to a project, or click an existing role to change it.",
      legend: "Open the Access model legend to see where each person's access comes from.",
    },
  },
] as const satisfies readonly TutorialDef[]

export type TutorialId = (typeof TUTORIALS)[number]["id"]

export function tutorialById(id: string): TutorialDef {
  const found = TUTORIALS.find((tutorial) => tutorial.id === id)
  if (!found) throw new Error(`No tutorial "${id}". There are: ${TUTORIALS.map((t) => t.id).join(", ")}`)
  return found
}
