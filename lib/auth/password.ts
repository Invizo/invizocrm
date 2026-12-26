export const MIN_PASSWORD = 10;
export const MAX_PASSWORD = 128;

export type PasswordRules = {
  passwordLength: number;
  passwordLetters: number;
  passwordDigits: number;
  passwordBothCases: boolean;
};
export const PLAIN_PASSWORD_RULES: PasswordRules = {
  passwordLength: MIN_PASSWORD,
  passwordLetters: 0,
  passwordDigits: 0,
  passwordBothCases: false,
};

const COMMON = ["password", "passwort", "1234567890", "qwertyuiop", "letmein", "invizocrm", "realestate", "iloveyou"];
const count = (text: string, kind: RegExp) => text.match(kind)?.length ?? 0;

/** What is wrong with a new password, as a sentence, or null. */
export function passwordProblem(password: string, email = "", rules: PasswordRules = PLAIN_PASSWORD_RULES): string | null {
  const least = Math.max(MIN_PASSWORD, rules.passwordLength);
  if (password.length < least) return `Use at least ${least} characters.`;
  if (password.length > MAX_PASSWORD) return `Use at most ${MAX_PASSWORD} characters.`;
  if (count(password, /\p{L}/gu) < rules.passwordLetters) return `Use at least ${rules.passwordLetters} letters.`;
  if (count(password, /\p{Nd}/gu) < rules.passwordDigits)
    return `Use at least ${rules.passwordDigits} ${rules.passwordDigits === 1 ? "digit" : "digits"}.`;
  if (rules.passwordBothCases && !(/\p{Lu}/u.test(password) && /\p{Ll}/u.test(password)))
    return "Use both capital and small letters.";
  const plain = password.toLowerCase();
  if (
    COMMON.some((word) => plain.replace(/[^a-z0-9]/g, "").replace(/\d{1,4}$/, "") === word || plain === word) ||
    /^(.)\1+$/.test(plain)
  )
    return "This password is easy to guess. Choose another one.";
  const name = email.split("@")[0].toLowerCase();
  if (name.length >= 4 && plain.replace(/[\W\d_]+$/, "") === name) return "Do not use your email name as the password.";
  return null;
}
