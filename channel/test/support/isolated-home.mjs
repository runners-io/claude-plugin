// Import this first in a test file. It points this process's home, state and cache folders at a new, empty folder,
// so that nothing a test runs can read or write the real ones, whatever environment the code under test is handed
// and however it falls back. The folder is removed and the variables put back when the process exits.
//
// `os.homedir()` reads HOME (USERPROFILE on Windows) each time it is called, so it answers the new folder too.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/** This user's real home folder, for a test that must show it was left alone. Never write under it. */
export const REAL_HOME = homedir();

/** The folder that stands in for the home folder while this test file runs. */
export const TEST_HOME = mkdtempSync(join(tmpdir(), "runners-io-test-home-"));

const replaced = {
  HOME: TEST_HOME,
  USERPROFILE: TEST_HOME,
  XDG_STATE_HOME: join(TEST_HOME, ".local", "state"),
  XDG_CACHE_HOME: join(TEST_HOME, ".cache"),
  XDG_CONFIG_HOME: join(TEST_HOME, ".config"),
};
const before = Object.fromEntries(Object.keys(replaced).map((name) => [name, process.env[name]]));
for (const [name, value] of Object.entries(replaced)) {
  if (name.startsWith("XDG_")) mkdirSync(value, { recursive: true });
  process.env[name] = value;
}

process.on("exit", () => {
  for (const [name, value] of Object.entries(before)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(TEST_HOME, { recursive: true, force: true });
});
