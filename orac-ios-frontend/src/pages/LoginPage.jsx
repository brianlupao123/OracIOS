import React, { useEffect, useState } from "react";
import DemoRoles from "../components/DemoRoles.jsx";
import { demoAvailable, practiceChoice, demoSession } from "../stagingDemo.js";
import PasswordInput from "../components/ui/PasswordInput.jsx";
import ErrorSummary from "../components/ui/ErrorSummary.jsx";
import { problemFor, validateLogin, withoutProblems } from "../authFormModel.js";
import { Link, useNavigate } from "react-router-dom";
import { auth } from "../api/client.js";
import { signInErrorText } from "../plainErrors.js";
import { totpEnrollmentUiEnabled } from "../totpFlags.js";
import SessionExpiredBanner from "../components/SessionExpiredBanner.jsx";
import AuthShell from "../components/ui/AuthShell.jsx";
import Button from "../components/ui/Button.jsx";
import Field from "../components/ui/Field.jsx";
import Input from "../components/ui/Input.jsx";

export default function LoginPage({ onLogin, sessionExpired = false }) {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [passwordKey, resetMask] = useState(0);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [problems, setProblems] = useState([]); // Batch 5.3: field problems in a linked summary
  const [busy, setBusy] = useState(false);
  const [pendingDemo, setPendingDemo] = useState(null);
  const [retryRole, setRetryRole] = useState("");

  function resetDemoForm() {
    setPendingDemo(null);
    setRetryRole("");
    setPassword("");
    setError("");
    resetMask(k => k + 1);
  }
  const [challenge, setChallenge] = useState(null);
  const [factorValue, setFactorValue] = useState("");
  const [recoveryMode, setRecoveryMode] = useState(false);

  function chooseRole(address) {
    const account = practiceChoice(address, "", "");
    if (!account || busy) return;
    const saved = demoSession.password(address);
    if (!saved) { setRetryRole(address); return; }
    setRetryRole("");
    resetMask(k => k + 1);
    setEmail(account.email);
    setPassword(saved);
    setError("");
    setProblems([]);
    setPendingDemo({ email: account.email, password: saved });
  }

  // Commit the populated form to the screen before starting demo sign-in.
  useEffect(() => {
    if (!pendingDemo) return;
    const timer = window.setTimeout(() => {
      setPendingDemo(null);
      handleSubmit(null, pendingDemo.email, pendingDemo.password);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [pendingDemo]);

  async function handleSubmit(e, directEmail = null, directPassword = null) {
    if (e) { e.preventDefault(); setPendingDemo(null); }
    const targetEmail = directEmail || email;
    const targetPassword = directPassword || password;
    // An empty submit used to do nothing; now it says what is missing. Password is not required here
    // because local development allows email-only sign-in; the server decides (see below).
    const found = validateLogin({ email: targetEmail });
    setProblems(found);
    if (found.length) return;

    setError("");
    setBusy(true);
    try {
      // An empty password is omitted, not sent as "": the server allows email-only sign-in in local
      // development and answers "Password is required." where config.requirePassword is on.
      const user = await auth.login(targetEmail, targetPassword || undefined);
      if (user?.status === "verification_required") {
        setChallenge(user);
        setPassword("");
        setBusy(false);
        return;
      }
      onLogin(user);
      navigate("/", { replace: true });
    } catch (err) {
      if (demoAvailable(window.location.origin) && err?.status === 401 &&
          (directEmail || pendingDemo || demoSession.matches(targetEmail, targetPassword))) {
        demoSession.clear();
        setPassword("");
        setRetryRole(targetEmail);
        setError("Demo sign-in was rejected. Enter the current demo code to retry this role.");
      } else {
        setError(signInErrorText(err));
      }
      setBusy(false);
    }
  }

  async function handleFactorSubmit(e) {
    e.preventDefault();
    const value = factorValue.trim();
    if (!challenge?.challenge_id || (!recoveryMode && !/^\d{6}$/.test(value)) || (recoveryMode && !value)) return;
    setError("");
    setBusy(true);
    try {
      const user = await auth.verifyLoginCode(email, challenge.challenge_id, value, recoveryMode);
      onLogin(user);
      navigate("/", { replace: true });
    } catch (err) {
      setError(err.message);
      setFactorValue("");
      setBusy(false);
    }
  }

  function startOver() {
    setChallenge(null);
    setFactorValue("");
    setRecoveryMode(false);
    setError("");
  }

  return (
    <AuthShell tag="Industrial Service Management" maxWidth="max-w-[420px]">
            <div className="mb-8">
              <h1 className="text-2xl font-bold tracking-tight text-orac-text-primary sm:text-3xl">
                {challenge ? "Verify your sign-in" : "Sign in to your account"}
              </h1>
              <p className="mt-2 text-ux-secondary text-orac-text-secondary sm:text-base">
                {challenge
                  ? "Enter the 6-digit code from your authenticator app or use a recovery code."
                  : "Use your ORAC email address and password."}
              </p>
            </div>

            {sessionExpired && (
              <div data-evidence="session-expired-state" className="mb-6">
                <SessionExpiredBanner />
              </div>
            )}

            {challenge ? (
              <form onSubmit={handleFactorSubmit} className="space-y-5">
                <p className="rounded-lg bg-orac-surface-muted px-3.5 py-2 text-ux-secondary font-medium text-orac-text-secondary">
                  Signing in as: <strong className="text-orac-text-primary">{email}</strong>
                </p>

                <Field id="login-factor" label={recoveryMode ? "Emergency Recovery Code" : "6-Digit Authenticator Code"}>
                  <Input
                    id="login-factor"
                    name={recoveryMode ? "recovery_code" : "one-time-code"}
                    type="text"
                    inputMode={recoveryMode ? "text" : "numeric"}
                    autoComplete={recoveryMode ? "off" : "one-time-code"}
                    pattern={recoveryMode ? undefined : "[0-9]{6}"}
                    maxLength={recoveryMode ? 64 : 6}
                    value={factorValue}
                    onChange={(e) => setFactorValue(e.target.value)}
                    placeholder={recoveryMode ? "Enter 16-character recovery code" : "000000"}
                    required
                    autoFocus
                    disabled={busy}
                  />
                </Field>

                {error && (
                  <div role="alert" className="rounded-lg border border-orac-danger-border bg-orac-danger-bg px-4 py-3 text-ux-secondary text-orac-danger-text">
                    {error}
                  </div>
                )}

                <Button
                  type="submit"
                  disabled={busy}
                  variant="primary"
                  className="w-full py-3 flex justify-center text-base font-semibold"
                >
                  {busy ? "Verifying…" : "Verify Code"}
                </Button>

                <div className="flex flex-col gap-2 pt-2">
                  <Button
                    type="button"
                    variant="link"
                    onClick={() => {
                      setRecoveryMode(!recoveryMode);
                      setFactorValue("");
                      setError("");
                    }}
                    className="text-ux-secondary font-medium"
                  >
                    {recoveryMode ? "Use authenticator code instead" : "Use a recovery code instead"}
                  </Button>

                  <Button
                    type="button"
                    variant="link"
                    onClick={startOver}
                    className="text-ux-caption text-orac-text-muted"
                  >
                    Start sign-in again
                  </Button>
                </div>

                <p className="border-t border-orac-border pt-4 text-center text-ux-caption text-orac-text-muted">
                  Lost access to both code and recovery keys? Contact your system administrator.
                </p>
              </form>
            ) : (
              <form noValidate onSubmit={handleSubmit} className="space-y-5">
                <ErrorSummary problems={problems} fieldIds={{ email: "login-email" }} serverError={error} />
                <div>
                  <label htmlFor="login-email" className="mb-2 block text-ux-label font-semibold text-orac-text-primary">
                    Email address
                  </label>
                  <input
                    id="login-email"
                    name="email"
                    type="email"
                    autoComplete="username"
                    inputMode="email"
                    value={email}
                    onChange={(e) => { setPendingDemo(null); setEmail(e.target.value); setProblems((p) => withoutProblems(p, "email")); }}
                    placeholder="you@company.com"
                    aria-invalid={problemFor(problems, "email") ? true : undefined}
                    aria-describedby={problemFor(problems, "email") ? "login-email-error" : undefined}
                    className="w-full min-h-[44px] rounded-lg border border-orac-border-strong bg-orac-canvas px-3.5 py-3 text-base text-orac-text-primary placeholder:text-orac-text-muted focus:border-orac-accent focus:outline-none focus:ring-4 focus:ring-orac-focus-ring/10 transition-all"
                    autoFocus
                    disabled={busy}
                  />
                  {problemFor(problems, "email") && <p id="login-email-error" className="mt-1.5 text-ux-secondary font-semibold text-orac-danger-text">{problemFor(problems, "email")}</p>}
                </div>

                <div>
                  <label htmlFor="login-password" className="mb-2 block text-ux-label font-semibold text-orac-text-primary">
                    Password
                  </label>
                  <PasswordInput
                    id="login-password"
                    key={passwordKey}
                    name="password"
                    value={password}
                    onChange={(e) => { setPendingDemo(null); setPassword(e.target.value); }}
                    placeholder="Enter your password"
                    showCapsLockHint
                    autoComplete="current-password"
                    disabled={busy}
                  />
                </div>


                <div className="text-right text-ux-secondary">
                  {demoAvailable(window.location.origin) && (
                    <DemoRoles key={retryRole || "roles"} busy={busy} select={chooseRole}
                      retryRole={retryRole} resetForm={resetDemoForm} />
                  )}
                  <Link to="/forgot-password" className="font-semibold text-orac-accent hover:underline transition-colors">
                    Forgot password?
                  </Link>
                </div>

                <Button
                  type="submit"
                  disabled={busy}
                  variant="primary"
                  className="w-full py-3 flex justify-center text-base font-semibold"
                >
                  {busy ? (
                    <span className="flex items-center justify-center gap-2">
                      <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                      </svg>
                      Signing in...
                    </span>
                  ) : (
                    "Sign in"
                  )}
                </Button>

                <div className="border-t border-orac-border pt-4 text-center space-y-1 text-ux-secondary text-orac-text-muted">
                  <p>
                    Need an account?{" "}
                    <Link to="/request-access" className="font-semibold text-orac-accent hover:underline">
                      Request access
                    </Link>
                  </p>
                  {totpEnrollmentUiEnabled() && (
                    <p>
                      Have a setup ticket?{" "}
                      <Link to="/enroll" className="font-semibold text-orac-accent hover:underline">
                        Set up authenticator
                      </Link>
                    </p>
                  )}
                </div>
              </form>
            )}

            <p className="mt-8 text-center text-ux-caption text-orac-text-muted">
              Orac-IOS &copy; {new Date().getFullYear()} &bull; Orac Systems
            </p>
    </AuthShell>
  );
}
