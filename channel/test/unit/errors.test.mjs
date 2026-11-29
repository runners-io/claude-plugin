// The plugin's own error and the reading of a caught value (lib/errors.mjs). That the telemetry refuses the name is
// held in single-sources.test.mjs and telemetry-scrub.test.mjs.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { errorMessage, MACHINE_ERROR_NAME, MachineError } from "../../../lib/errors.mjs";

test("MachineError: an Error with its message, its cause and a stack, named by MACHINE_ERROR_NAME", () => {
  const cause = new Error("EACCES");
  const error = new MachineError("the state folder is not yours", { cause });
  assert.ok(error instanceof Error);
  assert.ok(error instanceof MachineError);
  assert.equal(error.message, "the state folder is not yours");
  assert.equal(error.cause, cause);
  assert.equal(MACHINE_ERROR_NAME, "MachineError");
  assert.equal(error.name, MACHINE_ERROR_NAME);
  assert.equal(String(error), "MachineError: the state folder is not yours");
  assert.match(error.stack ?? "", /^MachineError: the state folder is not yours\n/);
});

test("MachineError with no cause has none, and a plain Error is not one", () => {
  assert.equal(new MachineError("refused").cause, undefined);
  assert.equal(new Error("refused") instanceof MachineError, false);
  assert.notEqual(new Error("refused").name, MACHINE_ERROR_NAME);
});

test("errorMessage: the message of an Error, or of any object that has one as text, the empty one included", () => {
  assert.equal(errorMessage(new TypeError("not a function")), "not a function");
  assert.equal(errorMessage({ message: "from a plain object" }), "from a plain object");
  assert.equal(errorMessage(new Error("with a message"), "the fallback"), "with a message");
  assert.equal(errorMessage(new Error(""), "the fallback"), "");
});

test("errorMessage: with no message in text, the fallback when one is given, else the value as text", () => {
  for (const value of [null, undefined, "thrown text", 404, {}, { message: 7 }])
    assert.equal(errorMessage(value, "the fallback"), "the fallback", String(value));
  assert.equal(errorMessage(null), "null");
  assert.equal(errorMessage(undefined), "undefined");
  assert.equal(errorMessage("thrown text"), "thrown text");
  assert.equal(errorMessage(404), "404");
  assert.equal(errorMessage({ message: 7 }), "[object Object]");
});
