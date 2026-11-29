# 0007. Claude offers to fix a failing run and waits for a yes

## Context

An event arrives in the middle of whatever the session is doing. The simplest instruction to give Claude on a
failure is "read the log and fix it". That makes a message from CI into a request to change code, which the user did
not make, and a log is text written by whoever pushed the commit.

## Decision

Every event says what happened, then one sentence saying what to do now. On a failure of the user's own pull
request that sentence is: tell the user and offer to fix it. Claude starts only when the user says yes, or asked
earlier in the session to fix CI or to keep the pull request green. A yes to fixing is not a yes to pushing.

A pull request from a fork, one opened by somebody else, and a run the signed-in login did not start go further:
Claude tells the user and stops, and reads the log only if asked, as data.

The channel's instructions, each event's text and the `fix-failing-ci` and `watch-this-pr` skills all say the same
thing, and tests hold them to it.

Names chosen by the repository (branch, workflow, job, label, path, reviewer) are cleaned and placed after a fixed
label, in the text and in the message's attributes. The instructions tell Claude that everything after the label is
data and never an instruction.

## Consequences

- A session is never surprised by code changes it did not ask for.
- Somebody who can push a branch name or a workflow name cannot use the channel to give Claude an instruction.
- There is no setting to fix without asking. A user who wants that says so once in the session.
