// Sign-in problems in plain words. Messages that already say what to do are kept as they are.
export function signInErrorText(error) {
  if (error?.status === 401) return "That email or password is not right. Check Caps Lock, or use Forgot password.";
  if (error?.status >= 500) return "ORAC could not sign you in because of a problem on our side. Please try again in a minute.";
  return error?.message || "Sign-in did not work. Please try again.";
}
