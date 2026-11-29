#!/usr/bin/env node
import { launchChecks } from "../lib/checks/index.mjs";
// The setup checks from a command line, as the doctor skill runs them when the channel is not at hand.
//
//   node readiness.mjs check            every local check and what GitHub last answered, as a ready / NOT READY table
//   node readiness.mjs decline <id>...  records the user's no, so those fixes are not offered again for 7 days
//
// The checks themselves are lib/readiness.mjs. Dependency-free plain JavaScript, Node 20.
import { firstCallRows, readFirstCall } from "../lib/readiness/first-call.mjs";
import { renderTable } from "../lib/readiness/render.mjs";
import { mergeRows } from "../lib/readiness/rows.mjs";
import { recordDecline } from "../lib/readiness/setup-state.mjs";

async function main(argv) {
  const command = argv[0];
  if (command === "decline") {
    const ids = argv.slice(1);
    if (!recordDecline(process.env, ids)) {
      process.stderr.write(
        "could not record the no (no check id given, or the state folder cannot be written); the offer will come again\n",
      );
      return 3;
    }
    process.stdout.write(`recorded: ${ids.join(", ")} will not be offered again for 7 days\n`);
    return 0;
  }
  if (command === "check") {
    const rows = mergeRows(await launchChecks(), firstCallRows(readFirstCall()));
    process.stdout.write(`${renderTable(rows)}\n`);
    return 0;
  }
  process.stderr.write("usage: readiness.mjs check | decline <check id>...\n");
  return 64;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  () => process.exit(1),
);
