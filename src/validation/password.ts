import { z } from "zod";

// The words people choose most. They are refused alone and with numbers or signs
// behind them: "password", "Password123" and "farmcart2026!" are all easy to guess.
const commonWords = [
  "password", "passw0rd", "p@ssword", "p@ssw0rd", "qwerty", "qwertyuiop", "asdfgh", "asdfghjkl", "zxcvbnm",
  "1q2w3e4r", "q1w2e3r4", "abc", "abcd", "abcdef", "abcdefgh", "iloveyou", "welcome", "letmein", "changeme",
  "admin", "administrator", "login", "user", "test", "hello", "secret", "master", "computer", "sunshine",
  "princess", "football", "cricket", "superman", "monkey", "dragon", "bangladesh", "dhaka",
  "farmcart", "farmer", "customer",
];
// The word is optional, so a password of only numbers (12345678, a phone number) is refused too.
const easy = new RegExp(`^(${commonWords.join("|")})?[0-9 !@#$%&*._-]*$`, "i");

const isEasyToGuess = (password: string) => easy.test(password) || new Set(password).size < 4;

/** For a new password only. Login does not check this, so old accounts keep working. */
export const newPassword = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(72) // bcrypt only uses the first 72 characters
  .refine((password) => !isEasyToGuess(password), "This password is easy to guess. Try a few words together");
