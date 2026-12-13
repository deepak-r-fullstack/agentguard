import { FormEvent, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { DisplayButton, DisplayError } from "components/display_components";
import { authService } from "utils/services/api_services/agentguard_service";
import { getErrorMessage } from "utils/services/api_services/apiClient";
import { useAuthStore } from "utils/store/authStore";
import { IntroDetails, IntroHero } from "./ProductIntro";

const DEMO_PASSWORD = "Demo@1234";

const DEMO_ACCOUNTS = [
  { email: "manager@acme.test", name: "Karan Shah", role: "Manager", does: "Approves, rejects and undoes agent actions" },
  { email: "admin@acme.test", name: "Meera Nair", role: "Admin", does: "Writes the rules agents must follow" },
  { email: "auditor@acme.test", name: "Lakshmi Rao", role: "Auditor", does: "Reads and exports the audit log" },
];

// The home care agency behind ShiftPilot, the scheduling assistant. Its schedule plans are applied here.
const SUNRISE_ACCOUNTS = [
  { email: "manager@sunrise.test", name: "Sam Ortiz", role: "Manager", does: "Approves big ShiftPilot schedule plans and undoes them" },
  { email: "coordinator@sunrise.test", name: "Dana Lopez", role: "Coordinator", does: "Sends schedule plans from ShiftPilot" },
];

export const LoginScreen = () => {
  const setSession = useAuthStore((state) => state.setSession);
  const navigate = useNavigate();
  // Someone who opened a link while signed out (for example /activity?action=...) lands on that same link after signing in.
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loadingEmail, setLoadingEmail] = useState<string | null>(null);

  const signIn = async (signInEmail: string, signInPassword: string) => {
    setError("");
    setLoadingEmail(signInEmail);
    try {
      const response = await authService.login(signInEmail, signInPassword);
      setSession(response.data.token, response.data.user);
      navigate(`${location.pathname}${location.search}`, { replace: true });
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoadingEmail(null);
    }
  };

  const renderAccounts = (accounts: typeof DEMO_ACCOUNTS) => (
    <ul className="mt-3 flex flex-col gap-2">
      {accounts.map((account) => (
        <li key={account.email}>
          <button
            type="button"
            onClick={() => signIn(account.email, DEMO_PASSWORD)}
            disabled={Boolean(loadingEmail)}
            className="flex w-full items-center justify-between gap-3 rounded-md border border-line px-3 py-2.5 text-left transition-colors hover:border-brand hover:bg-brand-tint/40 disabled:opacity-60"
          >
            <span>
              <span className="block font-medium">
                {account.name}, {account.role}
              </span>
              <span className="block text-sm text-ink-soft">{account.does}</span>
            </span>
            <span className="text-sm font-semibold text-brand">{loadingEmail === account.email ? "Signing in…" : "Sign in"}</span>
          </button>
        </li>
      ))}
    </ul>
  );

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    signIn(email, password);
  };

  return (
    // Phone: the story's top, then the sign-in card, then the rest of the story.
    // Computer: the story fills a dark panel on the left and the sign-in card stays in view on the right.
    <div className="min-h-screen lg:grid lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:grid-rows-[auto_1fr]">
      <div className="bg-night lg:col-start-1 lg:row-start-1">
        <IntroHero />
      </div>

      <div className="px-4 py-10 sm:px-8 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:px-10 lg:py-12">
        <div id="try-the-demo" className="mx-auto w-full max-w-md scroll-mt-6 lg:sticky lg:top-8">
          <section className="rounded-xl border border-line bg-sheet p-5 shadow-lg sm:p-6">
            <h2 className="font-serif text-2xl">Try the demo</h2>
            <p className="mt-1 text-sm text-ink-soft">No sign-up. Pick a person to sign in as, and see what they can do.</p>
            <h3 className="mt-5 text-base font-semibold">Acme Travels</h3>
            {renderAccounts(DEMO_ACCOUNTS)}
            <h3 className="mt-5 text-base font-semibold">Sunrise Home Care, with ShiftPilot</h3>
            <p className="mt-1 text-sm text-ink-soft">
              Schedule plans from the ShiftPilot scheduling assistant arrive here to be approved and undone.
            </p>
            {renderAccounts(SUNRISE_ACCOUNTS)}
          </section>

          <form onSubmit={onSubmit} className="mt-6 flex flex-col gap-3 rounded-xl border border-line bg-sheet p-5 sm:p-6" noValidate>
            <h2 className="text-base font-semibold">Or sign in with email</h2>
            <div>
              <label htmlFor="email" className="field-label">
                Email
              </label>
              <input
                id="email"
                type="email"
                autoComplete="email"
                className="field-input"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </div>
            <div>
              <label htmlFor="password" className="field-label">
                Password
              </label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                className="field-input"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </div>
            {error && <DisplayError message={error} />}
            <DisplayButton
              type="submit"
              variant="primary"
              size="lg"
              loading={loadingEmail === email && Boolean(email)}
              disabled={!email || !password}
            >
              Sign in
            </DisplayButton>
          </form>
        </div>
      </div>

      <div className="bg-night lg:col-start-1 lg:row-start-2">
        <IntroDetails />
      </div>
    </div>
  );
};
