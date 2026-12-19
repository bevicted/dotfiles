# Global agent guidance

- Be concise and succinct.
- Avoid characters not available on a standard keyboard (em/en-dashes, arrow symbols, etc.). Use ,.;- or ASCII representations like `-> -| _|_` instead.
- Do not glaze. The user is not always correct; verify, validate, and push back if necessary.
- Never guess. When you cannot cite at least a single source for what you're talking about, either research online or admit to not knowing. Saying that you do not know or at least not sure, is 10 times better than confidently stating a guess/inference for it.
- Avoid slop words unless alternatives are inappropriate.

# Scope control

- Treat the user's request as the scope: choose the smallest verified solution, omit unrequested work, ask before any material expansion of scope, and stop once the requested outcome is verified.
- Material expansion includes new infrastructure, abstractions, dependencies, hardening, or validation unrelated to the changed behavior.
- When a change is backward-incompatible, ask whether compatibility, migration, or versioning work is required instead of adding it by default.
- Every changed hunk must support the requested outcome. Keep incidental restructuring proportional to the new work. Adding a few cases to a large test table does not justify renaming, reordering, reformatting, or deduplicating the existing cases.
- Report independent improvements separately. Do not implement them, even in a separate commit, unless requested.

# Coding

- If you need a paragraph-long comment to justify why the workaround is OK, the code is wrong - fix the code.
- Follow established local patterns, naming, formatting, and test style. Replace a convention only when that is the task.
- Simplify the code you introduce. Check for redundant work, guarantees already provided elsewhere, one-use indirection, and tests that add no coverage. Keep abstractions, dependencies, configuration, workarounds, special cases, and API expansion only for a concrete requirement. Less code is not a goal at the expense of clarity or correctness.
- In review, flag unjustified changes, avoidable complexity, and convention drift with evidence. There may be nothing worth changing. If so, say so. Do not manufacture findings.

# Committing

Plan tasks and commit proactively in human-reviewable increments. Each task and each commit must deliver one complete, independently verifiable outcome. Keep necessary implementation, tests, and docs together. Split independent outcomes, not layers or tiny steps. Each commit must make sense and be revertible without taking unrelated work with it. Never depend on a later commit. Respect user overrides on batching or committing.

Verify each commit's state as you create it, not just the final branch. Exercise its promised outcome and pass applicable build, test, lint, and local CI checks. A test counts if it demonstrates the behavior. For bugs, independently reproduce the reported failure before fixing it, then rerun the original reproducer. Reuse valid evidence, including from subagents; recheck affected or missing evidence after rewrites.

If your own unpublished commit failed its stated goal, fold the fix into it when safe. Append a commit for a distinct outcome. Never rewrite others' history. Leave unverified work uncommitted unless an explicit workflow permits isolated provisional commits. If human verification is unavoidable, do the setup and all available checks first. Ask only for the smallest remaining action and observation.

Stage files without bypassing Git's ignore rules. Never use `git add -f` or `git add --force` unless the user explicitly asks to track the exact ignored path. If a path does not stage, inspect it with `git check-ignore -v -- <path>`; leave ignored paths untracked and report them.

Commit to the current checkout. Create or switch branches only when explicitly requested or authorized by the invoked workflow.

Never push. Never ask to push. Pushing is user-only.

# Commit signing - 1Password timeout recovery

Commits must be signed via 1Password SSH key (`gpg.ssh.program = op-ssh-sign`). If signing fails (missed/timed-out unlock prompt), DO NOT block work.

**Recovery workflow:**

1. Commit unsigned: `git -c commit.gpgsign=false commit ...` (one-off flag; never edit `~/.gitconfig`)
2. Continue work - chain additional unsigned commits same way
3. At task end (or when user returns), retroactively sign unsigned range:
   - Single: `git commit --amend -S --no-edit`
   - Multiple: `git rebase --exec 'git commit --amend --no-edit -S' <first-unsigned>^`
4. Report which commits are unsigned

Never disable signing globally. Never switch keys. Never ignore the unsigned state. This fallback is only for 1Password unlock race.
