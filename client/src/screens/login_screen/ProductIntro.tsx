import { ReactNode } from "react";
import { ArrowRight, CircleCheck, FileCheck, Github, Plug, ScrollText, ShieldCheck, Undo2, UserCheck } from "lucide-react";

// The landing page's story, shown next to the sign-in card. Every sentence here is true of the code in this repo.

const GITHUB_URL = "https://github.com/deepak-r-fullstack/agentguard";
const AGENTREPLAY_URL = "https://agentreplay.sritaraksolutions.in";
const PORTFOLIO_URL = "https://deepak.sritaraksolutions.in";

const STEPS = [
  { icon: ShieldCheck, title: "Checked", text: "Against your rules, by plain code. AI never decides what is allowed." },
  { icon: UserCheck, title: "Approved", text: "Risky actions wait until a person says yes." },
  { icon: ScrollText, title: "Recorded", text: "Which agent, for whom, which rule decided, who approved." },
  { icon: Undo2, title: "Undone", text: "A mistake is put back with one click by a manager." },
];

const FEATURES = [
  { icon: Plug, title: "Works with any agent", text: "Agents reach it through a REST API or MCP, with their own key." },
  { icon: UserCheck, title: "Approvals in the app or Slack", text: "Requests expire, and nobody approves an action asked for on their own behalf." },
  { icon: FileCheck, title: "An audit log you can check", text: "Append-only and hash-chained, with a CSV export for auditors." },
  { icon: CircleCheck, title: "Tested where it breaks", text: "Tests cover concurrency, company boundaries, recovery and failing outside APIs." },
];

const ExternalLink = ({ href, children, className = "" }: { href: string; children: ReactNode; className?: string }) => (
  <a href={href} target="_blank" rel="noreferrer" className={className}>
    {children}
  </a>
);

// ---------- Top of the page: name, promise, two ways in ----------

export const IntroHero = () => (
  <section className="relative overflow-hidden bg-night px-6 pb-10 pt-8 text-white sm:px-10 lg:px-14 lg:pt-12">
    {/* A soft glow and a faint grid give the panel depth without competing with the words. */}
    <div aria-hidden className="pointer-events-none absolute -right-24 -top-32 h-96 w-96 rounded-full bg-glow/20 blur-3xl" />
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 opacity-[0.07]"
      style={{ backgroundImage: "radial-gradient(#ffffff 1px, transparent 1px)", backgroundSize: "22px 22px" }}
    />

    <div className="relative">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-7 w-7 text-glow" aria-hidden />
          <span className="text-xl font-semibold tracking-tight">AgentGuard</span>
        </div>
        <ExternalLink
          href={GITHUB_URL}
          className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium text-white/85 transition-colors hover:bg-white/10 hover:text-white"
        >
          <Github className="h-4 w-4" aria-hidden />
          GitHub
        </ExternalLink>
      </div>

      <p className="mt-10 inline-flex items-center gap-2 rounded-full border border-night-line bg-night-soft px-3 py-1 text-xs font-medium text-white/85">
        <span className="h-1.5 w-1.5 rounded-full bg-glow" aria-hidden />
        Open source · Approvals, audit trail and Undo for AI agents
      </p>

      <h1 className="mt-4 max-w-xl font-serif text-[34px] leading-[1.15] sm:text-[42px]">
        Let AI agents work, with <span className="text-glow">a person in charge.</span>
      </h1>
      <p className="mt-4 max-w-xl text-lg text-white/80">
        AgentGuard sits between AI agents and your company's systems. Every action is checked against your rules, approved by a person when it
        matters, recorded, and can be undone.
      </p>

      <div className="mt-7 flex flex-wrap gap-3">
        {/* On a phone the sign-in card comes next; on a computer it is already beside this panel. */}
        <a
          href="#try-the-demo"
          className="inline-flex items-center gap-2 rounded-md bg-glow px-5 py-2.5 font-semibold text-night transition-colors hover:bg-white"
        >
          Try the demo
          <ArrowRight className="h-4 w-4" aria-hidden />
        </a>
        <ExternalLink
          href={GITHUB_URL}
          className="inline-flex items-center gap-2 rounded-md border border-white/30 px-5 py-2.5 font-medium text-white transition-colors hover:border-white hover:bg-white/10"
        >
          <Github className="h-4 w-4" aria-hidden />
          Read the code
        </ExternalLink>
      </div>
    </div>
  </section>
);

// ---------- The rest of the story: how it works, an example, what is inside ----------

export const IntroDetails = () => (
  <section className="bg-night px-6 pb-12 pt-2 text-white sm:px-10 lg:px-14 lg:pb-16" aria-labelledby="how-it-works">
    <h2 id="how-it-works" className="text-sm font-semibold uppercase tracking-wider text-glow">
      How it works
    </h2>
    <ol className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {STEPS.map((step, index) => (
        <li key={step.title} className="rounded-lg border border-night-line bg-night-soft p-4">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-glow text-sm font-bold text-night">{index + 1}</span>
            <step.icon className="h-4 w-4 text-glow" aria-hidden />
            <span className="font-semibold">{step.title}</span>
          </div>
          <p className="mt-2 text-sm text-white/75">{step.text}</p>
        </li>
      ))}
    </ol>

    {/* A picture of the product: what a manager sees when a rule pauses an agent. Demo data, not a live request. */}
    <figure className="mt-8">
      <div className="rounded-xl bg-sheet p-5 text-ink shadow-2xl ring-1 ring-black/5" aria-hidden>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium text-ink-soft">Approvals</span>
          <span className="rounded-full bg-waiting-tint px-2.5 py-0.5 text-xs font-semibold text-[#8A5200]">Waiting for you</span>
        </div>
        <p className="mt-3 font-serif text-lg leading-snug">Support Copilot wants to cancel booking BK-1001, Goa beach villa, and refund ₹7,500.</p>
        <p className="mt-2 rounded-md bg-paper px-3 py-2 text-sm text-ink-soft">
          <span className="font-semibold text-ink">Why a person must decide:</span> Cancellations above ₹5,000 need a manager.
        </p>
        <div className="mt-4 flex gap-2">
          <span className="rounded-md bg-brand px-4 py-1.5 text-sm font-medium text-white">Approve</span>
          <span className="rounded-md border border-line px-4 py-1.5 text-sm font-medium text-ink">Reject</span>
          <span className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-sm font-medium text-undone">
            <Undo2 className="h-4 w-4" />
            Undo later
          </span>
        </div>
      </div>
      <figcaption className="mt-2 text-sm text-white/70">
        What a manager sees when a rule pauses an agent. Sign in as Karan Shah to approve one for real.
      </figcaption>
    </figure>

    <h2 className="mt-10 text-sm font-semibold uppercase tracking-wider text-glow">What is inside</h2>
    <ul className="mt-4 grid gap-x-6 gap-y-5 sm:grid-cols-2">
      {FEATURES.map((feature) => (
        <li key={feature.title} className="flex gap-3">
          <feature.icon className="mt-0.5 h-5 w-5 shrink-0 text-glow" aria-hidden />
          <div>
            <p className="font-semibold">{feature.title}</p>
            <p className="mt-0.5 text-sm text-white/75">{feature.text}</p>
          </div>
        </li>
      ))}
    </ul>

    <div className="mt-10 border-t border-night-line pt-6 text-sm text-white/75">
      <p>Built with MongoDB, Express, React and Node.js, TypeScript throughout.</p>
      <p className="mt-2">
        Sister project:{" "}
        <ExternalLink href={AGENTREPLAY_URL} className="font-medium text-white underline decoration-glow underline-offset-4 hover:text-glow">
          AgentReplay
        </ExternalLink>{" "}
        records every step of an AI run so you can replay it. Built by{" "}
        <ExternalLink href={PORTFOLIO_URL} className="font-medium text-white underline decoration-glow underline-offset-4 hover:text-glow">
          Deepak R
        </ExternalLink>
        .
      </p>
    </div>
  </section>
);
