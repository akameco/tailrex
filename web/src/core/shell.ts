const SAFE_UNQUOTED = /^[\w@%+=:,./~-]+$/;

export const shellQuote = (word: string) =>
  SAFE_UNQUOTED.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

export const pastedPaths = (paths: string[]) =>
  `${paths.map(shellQuote).join(" ")} `;
