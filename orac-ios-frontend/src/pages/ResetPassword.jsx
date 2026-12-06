import React, { useEffect, useState } from "react";
import { useSearchParams, useNavigate, Link } from "react-router-dom";
import { auth } from "../api/client.js";
import AuthShell from "../components/ui/AuthShell.jsx";
import Button from "../components/ui/Button.jsx";
import Field from "../components/ui/Field.jsx";
import PasswordInput from "../components/ui/PasswordInput.jsx";
import ErrorSummary from "../components/ui/ErrorSummary.jsx";
import { problemFor, withoutProblems } from "../authFormModel.js";

const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_BYTES = 72;

export default function ResetPassword() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [problems, setProblems] = useState([]); // Batch 5.3: each message sits on its field and in a linked summary
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const meetsMinimum = newPassword.length >= MIN_PASSWORD_LENGTH;
  const fitsByteLimit = new TextEncoder().encode(newPassword).length <= MAX_PASSWORD_BYTES;
  const passwordsMatch = newPassword === confirmPassword;

  // Setup links carry the token in the URL fragment (#...), which browsers never
  // send to a web server, so it stays out of host access logs. Query-string links
  // from older builds still work.
  const [link] = useState(() => {
    const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    return {
      email: fromHash.get("email") || params.get("email") || "",
      token: fromHash.get("token") || params.get("token") || ""
    };
  });
  const { email, token } = link;

  // Once read, remove the token from the address bar and history entry.
  useEffect(() => {
    if (window.location.hash || window.location.search) {
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");

    setProblems([]);
    if (!meetsMinimum) {
      setProblems([{ field: "newPassword", message: newPassword ? "Password must be at least 10 characters" : "Enter a new password" }]);
      return;
    }
    if (!fitsByteLimit) {
      setProblems([{ field: "newPassword", message: "Password must be at most 72 bytes. Some characters use more than one byte" }]);
      return;
    }
    if (!passwordsMatch) {
      setProblems([{ field: "confirmPassword", message: confirmPassword ? "Passwords do not match" : "Enter the same password again" }]);
      return;
    }
    if (!email || !token) {
      setError("This reset link is missing required information. Request a new one.");
      return;
    }

    setBusy(true);
    try {
      await auth.resetPassword(email, token, newPassword);
      setDone(true);
      setTimeout(() => navigate("/login"), 1800);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell tag="Set a new password" maxWidth="max-w-[420px]">
      {!email || !token ? (
        <p role="alert" className="rounded-lg border border-orac-danger-border bg-orac-danger-bg px-4 py-3 text-ux-body text-orac-danger-text">
          This link is missing required information.{" "}
          <Link to="/forgot-password" className="font-semibold underline">Request a new one</Link>.
        </p>
      ) : done ? (
        <p role="status" className="rounded-lg border border-orac-success-border bg-orac-success-bg px-4 py-3 text-ux-body text-orac-success-text">Password updated. Redirecting to sign in...</p>
      ) : (
        <form noValidate onSubmit={handleSubmit} className="space-y-5">
          <ErrorSummary problems={problems} fieldIds={{ newPassword: "reset-new-password", confirmPassword: "reset-confirm-password" }} serverError={error} />
          <p className="text-ux-secondary text-orac-text-secondary">Resetting password for <strong className="text-orac-text-primary">{email}</strong></p>
          <Field id="reset-new-password" label="New password" summary error={problemFor(problems, "newPassword")}>
            <PasswordInput
              id="reset-new-password"
              fieldName="new password"
              name="new-password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => { setNewPassword(e.target.value); setProblems((p) => withoutProblems(p, "newPassword")); }}
              aria-describedby="reset-password-rules"
            />
            <ul id="reset-password-rules" className="space-y-1 text-ux-secondary text-orac-text-secondary" aria-live="polite">
              <li>At least 10 characters{meetsMinimum ? " — met" : ""}</li>
              <li>Up to 72 bytes. Some characters use more than one byte.{newPassword && (fitsByteLimit ? " Limit met." : " Limit exceeded.")}</li>
            </ul>
          </Field>
          <Field id="reset-confirm-password" label="Confirm password" summary error={problemFor(problems, "confirmPassword")}>
            <PasswordInput
              id="reset-confirm-password"
              fieldName="password confirmation"
              name="confirm-password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => { setConfirmPassword(e.target.value); setProblems((p) => withoutProblems(p, "confirmPassword")); }}
              aria-describedby="reset-password-match"
            />
            <p id="reset-password-match" role="status" className="text-ux-secondary text-orac-text-secondary">
              {!confirmPassword ? "Enter the same password again." : passwordsMatch ? "Passwords match." : "Passwords do not match."}
            </p>
          </Field>
          <Button type="submit" variant="primary" loading={busy} className="w-full">{busy ? "Updating..." : "Update password"}</Button>
        </form>
      )}
    </AuthShell>
  );
}
