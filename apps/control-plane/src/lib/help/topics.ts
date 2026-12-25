/** Help for one page, shown in the panel that the header's help icon opens. */
export type HelpTopic = {
  title: string;
  /** What the page is for, in a sentence or two. */
  purpose: string;
  sections: HelpSection[];
};

export type HelpSection = {
  title: string;
  /** Things to do in order, shown numbered. */
  steps?: string[];
  /** `term` is the label as the page shows it. */
  items?: { term?: string; text: string }[];
  links?: { label: string; href: string }[];
};

const topics = {
  dashboard: {
    title: "Dashboard",
    purpose: "See how many people came and went, next to the footage that shows it.",
    sections: [
      {
        title: "Choose what to see",
        items: [
          { term: "Dates", text: "days start and end at midnight in the location’s time zone. Last 7 days and Last 30 days end yesterday." },
          { text: "With more than one location or camera, you can choose one. The address keeps your choice, so you can bookmark it." },
        ],
      },
      {
        title: "The footage",
        items: [
          { term: "▲ and ▼", text: "an entry and an exit. Select one to jump to that moment." },
          { term: "Outline people", text: "shows who was seen in the picture. It does not say who they are." },
          { text: "This is recorded footage, not a live picture. The recordings of the dates you choose play one after another." },
        ],
      },
      {
        title: "The numbers",
        items: [
          { text: "A dash means the number is unknown, and the line below says why. It never means nobody came." },
          { term: "People inside", text: "an estimate: entries minus exits since opening, up to the last time every door has footage. “At least” means some people were already inside. With a capacity set for the location, it also says how full it is." },
          { term: "Estimated average stay", text: "the average for everyone, never one person’s stay. It needs opening hours, footage from every door for the whole day, and about as many exits as entries." },
          { text: "The line below a number compares it with the same length of time before. A percentage appears only when no footage is missing from either." },
        ],
      },
      {
        title: "The chart",
        items: [
          { text: "Select an hour to see its footage, or a day to see its hours. With a keyboard, use the arrow keys." },
          { term: "Missing footage", text: "a door has no processed footage for some of that time, so the real numbers may be higher." },
        ],
      },
      { title: "Good to know", items: [{ text: "Counts are estimates of people crossing a doorway. They are not occupied rooms or unique guests." }] },
    ],
  },
  recordings: {
    title: "Recordings",
    purpose: "Upload camera footage and follow it until its entries and exits are counted.",
    sections: [
      {
        title: "Upload footage",
        steps: [
          "Select Upload recordings and choose the camera the footage came from.",
          "Choose up to eight MP4 or MOV files from that camera.",
          "Leave Recording start blank to use the time stored in each file. If exporting changed that time, upload one clip at a time and enter its start.",
          "Select Upload and count.",
        ],
      },
      {
        title: "What the status means",
        items: [
          { term: "Processing", text: "the video is being prepared." },
          { term: "Count queued, Counting", text: "the count is waiting or running. You can leave the page." },
          { term: "Ready", text: "the video can be played. Its count is shown if one has finished." },
          { term: "Count failed", text: "select Retry count. If it fails again, export the clip once more or contact us." },
          { term: "Unsupported", text: "export the clip again as an MP4 with H.264 video." },
        ],
      },
      {
        title: "Good to know",
        items: [
          { term: "Delete", text: "removes the footage, its counts and its visits for good." },
          { text: "No upload button? You need an active camera in Locations and cameras, and permission to manage cameras." },
        ],
      },
      { title: "Learn more", links: [{ label: "Export from a DVR or NVR", href: "/help#export" }, { label: "Troubleshooting", href: "/help#troubleshooting" }] },
    ],
  },
  review: {
    title: "Review recording",
    purpose: "Play a recording and compare what you see with what was counted.",
    sections: [
      {
        title: "Check a count",
        steps: [
          "In Recordings, select Review recording beside a recording. On this page you can choose another of the same day.",
          "Select an entry or exit to play the video from that moment.",
          "Compare the video with the count below it.",
        ],
      },
      {
        title: "If something looks wrong",
        items: [
          { term: "Count again", text: "runs a new count. Its result replaces this one in reports. Your role must allow it." },
          { text: "Entries and exits swapped? Check the camera’s view and direction before you upload more." },
          { term: "Visits & identity review", text: "if your role allows it, open this section to confirm or correct who a visit belongs to." },
        ],
      },
    ],
  },
  reports: {
    title: "Reports",
    purpose: "Compare your locations and dates, download the numbers, or ask a question in your own words.",
    sections: [
      {
        title: "Compare",
        items: [
          { term: "Dates", text: "each location uses its own time zone. Last 7 days and Last 30 days end yesterday." },
          { text: "The small line below a number is the same length of time before. A percentage appears only when no footage is missing from either." },
          { text: "Choose one location to see its hours or days. Select one to open that day in the Dashboard." },
        ],
      },
      {
        title: "Footage",
        items: [
          { term: "Complete", text: "footage from every door was processed for all the opening hours, or for the whole day if none are set." },
          { term: "Some missing", text: "the real numbers may be higher." },
          { term: "None processed", text: "the numbers are unknown. It does not mean nobody came." },
        ],
      },
      {
        title: "Download CSV",
        items: [
          { text: "Opens in a spreadsheet. One or two days have a row for each hour, and longer periods a row for each day." },
          { text: "An empty cell means unknown. Older counts without times have a row of their own." },
        ],
      },
      {
        title: "Ask a question",
        items: [
          { text: "Try “How many people entered or exited yesterday?” Name the dates you mean. The chat asks if something is missing." },
          { term: "Reporting timezone", text: "decides when a day starts and ends in the replies." },
          { text: "Visit lengths use completed visits that ended in the period you ask about." },
        ],
      },
      { title: "WhatsApp", items: [{ text: "If WhatsApp is shown here, you can link your number and ask the same questions there. A link code works once and lasts 10 minutes." }] },
    ],
  },
  sync: {
    title: "Folder sync",
    purpose: "Send finished recordings from a computer at your site automatically, and get an alert when they stop.",
    sections: [
      {
        title: "Connect a folder",
        steps: [
          "Set your recorder to export clips from one camera into an empty folder. Use one folder per camera.",
          "Choose that camera here and select Create connection.",
          "Save the private token now. It is shown only once, and anyone who has it can upload to this camera.",
          "Download the sync client and start it on the computer that can read the folder. It needs Node.js 22 or newer.",
          "Export a short test clip and check that Last upload changes.",
        ],
      },
      {
        title: "What the status means",
        items: [
          { term: "Connected", text: "the computer checked in during the last five minutes. Compare Last upload with your export schedule too." },
          { term: "Offline", text: "no check-in for five minutes. Check the computer, its network and the sync client." },
          { term: "Folder unavailable", text: "the client cannot read the folder. Check that it exists and its permissions." },
          { term: "Needs attention", text: "some files failed. The client’s log names them." },
        ],
      },
      {
        title: "Alerts",
        items: [
          { text: "Alerts are off until you choose a delay. Make it longer than the time between exports." },
          { text: "On-screen and desktop alerts need the workspace open. Email alerts, where offered, do not." },
        ],
      },
      { title: "Learn more", links: [{ label: "Folder sync guide", href: "/help#sync" }] },
    ],
  },
  locations: {
    title: "Locations and cameras",
    purpose: "Add your buildings or vehicles and the cameras that watch their doors. You see only the parts your role allows.",
    sections: [
      {
        title: "Get to your first count",
        steps: [
          "Add a location for each building or vehicle and check its time zone.",
          "Add a camera with a fixed, clear view of a doorway, with people visible on both sides.",
          "Upload a short recording and compare its count with the clip.",
        ],
      },
      {
        title: "About a location",
        items: [
          { term: "Type of place", text: "changes the words only. A bus shows Boarded, Got off and On board." },
          { term: "Opening hours", text: "when footage is expected. The average stay needs them." },
          { term: "Capacity", text: "how many people fit. The Dashboard then also shows how full it is." },
          { term: "Change", text: "corrects any of these later. Old numbers use the new hours and time zone too." },
        ],
      },
      {
        title: "About a camera",
        items: [
          { term: "Rename", text: "changes the camera’s name everywhere, also on past recordings. Your role must allow you to manage cameras." },
        ],
      },
      { title: "Learn more", links: [{ label: "Setup guide", href: "/help" }] },
    ],
  },
  organization: {
    title: "Organization",
    purpose: "Change your organization’s name and choose how long video is kept.",
    sections: [
      {
        title: "Video retention",
        items: [
          { term: "Keep video for", text: "older footage is deleted every day and cannot be recovered. Its counts stay in your reports. Leave it empty to keep footage until you delete it." },
          { text: "A camera can have its own limit, which comes first." },
        ],
      },
    ],
  },
  members: {
    title: "Members",
    purpose: "Choose who can use your organization’s workspace.",
    sections: [
      {
        title: "On this page",
        items: [
          { term: "Role", text: "decides what a person can see and change. A new role applies at once, and one administrator always stays." },
          { term: "Create invitation", text: "emails a link to one address. The link also appears here once, so you can send it yourself. It works for 7 days." },
          { term: "Resend email", text: "sends the same link again and starts its 7 days again. It is missing when this server does not send email." },
          { term: "Replace link", text: "makes a new link when the first is lost or about to expire. The old one stops working." },
          { term: "Deactivate", text: "stops someone’s access. You can reactivate them later." },
          { term: "Remove", text: "takes them off this list. They need a new invitation to come back." },
          { term: "Teams", text: "groups of people inside your organization. Team roles apply to a team you choose." },
        ],
      },
      { title: "Good to know", items: [{ text: "Your plan limits how many people and teams you can have. Billing shows how many seats are used." }] },
    ],
  },
  billing: {
    title: "Billing",
    purpose: "See your plan, compare the others and enter a discount code.",
    sections: [
      {
        title: "Use a discount code",
        steps: ["Enter the code and select Apply code.", "Check the new prices under Plans.", "The discount is kept for your first subscription. You do not enter it again."],
      },
      {
        title: "If a code does not work",
        items: [
          { text: "A code can be used a limited number of times and may have a last day. Ask the person who gave it to you for another." },
          { text: "Your organization can use each code once, and hold one at a time." },
          { term: "Remove code", text: "takes the code off so you can enter another. It is no longer offered once you have opened a checkout with it." },
        ],
      },
      { title: "Prices", items: [{ term: "Currency", text: "changes which prices are shown." }] },
    ],
  },
  "new-organization": {
    title: "Create an organization",
    purpose: "An organization holds your properties, cameras, recordings and the people who can see them.",
    sections: [
      {
        title: "Fill in the form",
        items: [
          { term: "Organization name", text: "your company or group name. Add each building or bus as a location afterwards." },
          { term: "Organization ID", text: "a short, unique name made of lowercase letters, numbers and hyphens." },
          { term: "Administrator email", text: "shown to platform administrators only. That person is emailed an invite link, which you can also copy." },
          { term: "Plan", text: "shown to platform administrators only. It sets how many people and teams the organization can have." },
        ],
      },
      { title: "Joining an organization that already uses Visitspan?", items: [{ text: "Don’t create another organization. Ask its administrator for an invite link. You can belong to one organization." }] },
    ],
  },
  account: {
    title: "Your account",
    purpose: "Change your password or download the data held about you.",
    sections: [
      {
        title: "On this page",
        items: [
          { term: "Change password", text: "use at least 8 characters. You are signed out on your other devices." },
          { term: "Download my data", text: "your account details, memberships, sign-ins and activity. Recordings and counts belong to the organization and are not included." },
        ],
      },
      { title: "Shared computer?", items: [{ text: "Select Sign out at the top of any page when you finish." }] },
    ],
  },
  "accept-invite": {
    title: "Accept an invite",
    purpose: "Join the organization that invited you.",
    sections: [
      {
        title: "If it does not work",
        items: [
          { text: "Sign in with the same email address the invite was sent to." },
          { text: "An invite works once and lasts 7 days. Ask the person who invited you for a new one." },
          { text: "You can belong to one organization." },
        ],
      },
    ],
  },
  "assume-role": {
    title: "Assume a role",
    purpose: "For platform administrators: open one tenant’s workspace with the access of a role you choose.",
    sections: [
      {
        title: "Open a workspace",
        steps: [
          "In Tenants, select Assume role beside the tenant.",
          "Choose the role, and say why you need access.",
          "When you are done, select Exit role in the banner at the top.",
        ],
      },
      {
        title: "Good to know",
        items: [
          { text: "You can do exactly what the role allows, and nothing more. To see what a reviewer sees, choose Reviewer." },
          { text: "It ends after one hour, when you exit, or when you sign out." },
          { text: "The visit, your reason and every change are recorded under your name." },
          { text: "You cannot create folder connections or API keys while acting, because they would keep working after you leave." },
        ],
      },
    ],
  },
  "admin-tenants": {
    title: "Tenants",
    purpose: "For platform administrators: every organization that uses Visitspan. Find one, or set up a new customer.",
    sections: [
      {
        title: "Set up a customer",
        steps: [
          "Select New tenant and enter the organization’s name.",
          "Enter the email of the person who will run it, and choose a plan.",
          "They get an email with an invite link. You can also copy the link. It is shown once and works for 7 days.",
        ],
      },
      {
        title: "In the list",
        items: [
          { term: "Seats", text: "people with access now, out of the number the plan allows." },
          { term: "Status", text: "only an active tenant can be used. Open a tenant to change it." },
          { term: "Assume role", text: "opens the tenant’s workspace as someone with that role sees it, for up to an hour." },
        ],
      },
    ],
  },
  "admin-tenant": {
    title: "Tenant",
    purpose: "For platform administrators: change one organization’s plan, access and people.",
    sections: [
      {
        title: "Access",
        items: [
          { term: "Assume role", text: "opens the tenant’s workspace as someone with that role sees it, for up to an hour." },
          { term: "Suspend", text: "stops access for a while, for example during a dispute. Nothing is deleted." },
          { term: "Deactivate", text: "stops access when a customer leaves. Nothing is deleted, and you can activate the tenant again." },
        ],
      },
      {
        title: "Plan",
        items: [
          { text: "The plan sets the seat and team limits. A smaller plan removes nobody, but no one can join until there is room." },
          { text: "You cannot change the plan here while it follows a Stripe subscription or checkout." },
        ],
      },
      {
        title: "Features",
        items: [
          { term: "Default", text: "follows the plan, then the platform. On and Off apply to this tenant only, whatever its plan." },
          { term: "Online checkout", text: "turning it off also hides the link to manage a subscription. It cancels nothing." },
        ],
      },
      {
        title: "People",
        items: [
          { term: "Role", text: "takes effect at once. A tenant always keeps at least one administrator." },
          { term: "Deactivate or Remove", text: "ends access to this tenant only. To block the whole account, use Users." },
          { term: "Invitations", text: "Resend email sends the same link again. Replace link makes a new one, and the old link stops working." },
          { text: "While you act with a role in this tenant, exit it before you change people here." },
        ],
      },
    ],
  },
  "admin-user": {
    title: "User",
    purpose: "For platform administrators: one person’s access, sign-ins and recent changes.",
    sections: [
      {
        title: "On this page",
        items: [
          { term: "Access", text: "the tenants and teams they belong to. Open the tenant to change their role." },
          { term: "Recent sign-ins", text: "when, from which browser and from which network address. Kept for 90 days." },
          { term: "Changes to this person’s access", text: "who gave, changed or ended it." },
          { term: "Changes they made", text: "their latest recorded changes in any tenant." },
        ],
      },
      { title: "Good to know", items: [{ text: "An unfamiliar sign-in? Select Sign out, then ask them to choose a new password." }] },
    ],
  },
  "admin-users": {
    title: "Users",
    purpose: "For platform administrators: find anyone with an account, and control whether they can sign in.",
    sections: [
      {
        title: "Actions",
        items: [
          { term: "Name", text: "opens the person’s access, sign-ins and recent changes." },
          { term: "Suspend", text: "signs the person out everywhere and stops them signing in. API keys and folder connections they created stop too, so check with the hotel first." },
          { term: "Reactivate", text: "lets them sign in again with the same password and role." },
          { term: "Sign out", text: "ends their sessions on every device, for example after a lost phone. They can sign in again." },
          { term: "Reset password", text: "emails them a link that works for one hour. Shown when email is on." },
          { term: "Make superadmin", text: "lets them manage every tenant and user. Give it only to people who run the platform." },
          { term: "Remove superadmin", text: "takes that away at once. One superadmin always stays." },
        ],
      },
      { title: "Good to know", items: [{ text: "A superadmin cannot be suspended. Remove superadmin first." }, { text: "Anyone can create an account unless sign-up is set to invitations only. Open a tenant to invite someone or change their role." }] },
    ],
  },
  "admin-audit": {
    title: "Audit",
    purpose: "For platform administrators: find out who changed what, and when, in any tenant.",
    sections: [
      {
        title: "Search",
        items: [
          { term: "Tenant", text: "part of a name or organization ID. A complete ID finds that tenant alone." },
          { term: "Person", text: "changes they made, and changes to their account or membership. A complete email finds that person alone." },
          { term: "Action", text: "the kind of change, such as membership.role." },
          { term: "From and To", text: "whole days in your own time zone." },
        ],
      },
      {
        title: "Read an entry",
        items: [
          { term: "Before and After", text: "only the fields that changed." },
          { term: "Values stay hidden", text: "for cameras, recordings, visits and people, which belong to the tenant’s workspace. You see which fields were recorded." },
          { term: "as Reviewer", text: "a superadmin made the change while acting with that role." },
          { term: "Platform", text: "the change belongs to no tenant, such as new prices." },
        ],
      },
      { title: "Good to know", items: [{ text: "Entries cannot be changed or deleted here." }, { text: "Logs of this request shows what the app did during that change, if the lines are still kept." }] },
    ],
  },
  "admin-logs": {
    title: "Logs",
    purpose: "For platform administrators: see what the web app and the video worker did, and why something failed.",
    sections: [
      {
        title: "Search",
        items: [
          { term: "Tenant and Person", text: "part of a name, ID or email. A complete ID or email finds that one alone." },
          { term: "Request or job", text: "a complete ID. The lines of an upload include the video jobs it started." },
          { term: "Show", text: "everything, or only what went wrong." },
          { term: "From and To", text: "whole days in your own time zone." },
        ],
      },
      {
        title: "Read a line",
        items: [
          { term: "All lines of this request", text: "everything that happened for one click or upload, in every service." },
          { term: "removed", text: "stands where an address, password or key was. They are taken out before a line is saved." },
        ],
      },
      { title: "Good to know", items: [{ text: "Each service keeps about 100 MB. After that, new lines replace the oldest." }, { text: "A long search can stop part way and says how far back it looked. Show older goes on from there. Reading logs here adds no lines for the searches themselves." }] },
    ],
  },
  "admin-jobs": {
    title: "Jobs",
    purpose: "For platform administrators: see the video work of every tenant, and start a failed job again.",
    sections: [
      {
        title: "When a job failed",
        steps: ["Set Show to Failed, and select the job to read why.", "Select Video processing to see where it stopped, and what to do.", "Fix the cause, then select Try again."],
      },
      {
        title: "Good to know",
        items: [
          { term: "Try again", text: "clears what the failed try left, so nothing is counted twice. It is recorded in Audit." },
          { text: "A job cannot be tried again when its recording was deleted, its tenant is not active, or a newer run replaced it." },
          { text: "A job whose worker stopped starts again by itself, three times at most." },
          { text: "Recordings and cameras are not named here. To see them, assume a role in the tenant." },
        ],
      },
    ],
  },
  "admin-processing": {
    title: "Video processing",
    purpose: "For platform administrators: find out what happened to one recording of any tenant.",
    sections: [
      {
        title: "Find out what went wrong",
        steps: [
          "Open a recording from Jobs, or enter the ID of a recording or job.",
          "Read the result at the top: where it stopped, and what to do.",
          "Compare Stages, Input and Checks. The log lines of the run are at the end.",
        ],
      },
      {
        title: "On this page",
        items: [
          { term: "Try again", text: "starts the failed job once more." },
          { term: "Count again", text: "adds a new run. The tenant sees its count when it finishes. Earlier runs stay, and Compare with sets two side by side." },
          { term: "Checks", text: "tell a count that finished from one that can be trusted." },
          { term: "People followed", text: "every anonymous track, also the ones that were not counted." },
        ],
      },
      {
        title: "Footage",
        items: [
          { text: "The video and the names of the recording and camera belong to the tenant. Open footage assumes the Viewer role there, with your reason, for up to an hour." },
          { term: "Boxes", text: "people found in a sample, with how sure the detector is." },
          { term: "Tracks", text: "the path of each person. Track numbers are anonymous." },
          { term: "Entry line", text: "only older runs use one." },
        ],
      },
    ],
  },
  "admin-health": {
    title: "Health",
    purpose: "For platform administrators: see whether each part of the platform is working.",
    sections: [
      {
        title: "Read a check",
        items: [
          { term: "Needs attention", text: "something is broken or close to it. The text says what." },
          { term: "Not in use", text: "this server does not use that part, or it has not run yet." },
          { term: "Video worker", text: "counts as stopped after two minutes without a sign of life." },
          { term: "Video jobs", text: "needs attention when jobs wait and none has started for an hour." },
          { term: "Recording storage", text: "needs attention when the disk is 90% full." },
          { term: "Daily clean-up", text: "deletes recordings and events that are past their retention." },
        ],
      },
      { title: "Good to know", items: [{ text: "Backups are not checked here. On the server, visitspan status checks them, and also each container." }, { text: "This page needs the app itself, so also use an outside monitor to learn when the app is down." }] },
    ],
  },
  "admin-pricing": {
    title: "Pricing",
    purpose: "For platform administrators: set what each plan costs in each currency, and what its card says.",
    sections: [
      {
        title: "Change prices",
        steps: ["Add or remove currencies. Visitors see the first one until they choose another.", "Enter a monthly price and a yearly price for every currency.", "Select Save pricing. The public page and Billing change at once."],
      },
      {
        title: "Good to know",
        items: [
          { term: "Per month, billed yearly", text: "the price for one month when someone pays for a year." },
          { term: "Show text instead of a price", text: "for a plan you quote yourself, such as Custom." },
          { text: "Seats and teams come from the plan and cannot be changed here." },
          { text: "Saving does not change what Stripe charges. Stripe checkout is in test mode, uses US dollars, and refuses a price that differs from this page." },
        ],
      },
    ],
  },
  "admin-discounts": {
    title: "Discount codes",
    purpose: "For platform administrators: create codes that lower the price, and limit how often they work.",
    sections: [
      {
        title: "How a code works",
        items: [
          { term: "Number of uses", text: "the total for all organizations. Each organization can use a code once. After the last use the code stops working." },
          { term: "Used", text: "goes up when an organization enters the code, and down if it removes the code before opening a checkout." },
          { term: "Last day", text: "the last day a code can be entered. Leave it empty for no end." },
        ],
      },
      {
        title: "Change a code",
        items: [
          { term: "Change uses", text: "raises or lowers the total. Below the number already used, the code stops working." },
          { term: "Turn off", text: "stops new uses. Organizations that already entered the code keep the discount." },
          { text: "The percentage, length and plans cannot be changed. Turn the code off and create another." },
        ],
      },
    ],
  },
  "admin-plans": {
    title: "Public site",
    purpose: "For platform administrators: check the public site’s files and what is left before launch.",
    sections: [
      {
        title: "On this page",
        items: [
          { term: "Launch readiness", text: "settings and content still to finish." },
          { term: "Files", text: "whether each file is valid. While a file has a mistake, the last good version stays online." },
          { term: "Limits differ", text: "shown when the pricing page promises something other than what the app enforces. Customers are held to the enforced numbers." },
        ],
      },
      { title: "Make a change", steps: ["Edit the JSON file on the server and save it.", "Reload this page and check that the file is valid.", "Open the public page to see the change. No restart is needed."] },
    ],
  },
} satisfies Record<string, HelpTopic>;

export type HelpTopicId = keyof typeof topics;
/** Loaded only when someone opens the panel. */
export const helpTopics: Record<HelpTopicId, HelpTopic> = topics;
