# verify-safe-to-test-label

<a href="https://codecov.io/gh/nilsreichardt/verify-safe-to-test-label"><img src="https://codecov.io/gh/nilsreichardt/verify-safe-to-test-label/branch/main/graph/badge.svg" alt="codecov"></a>

By default, this action passes for fork pull requests only when the triggering event adds the configured `safe to test` label. A push cannot inherit approval while the label is still present. Same-repository pull requests run automatically without a label.

If you are using `pull_request_target` in your workflows, there is a high probability your repository is [vulnerable to secret exfiltration](https://securitylab.github.com/resources/github-actions-preventing-pwn-requests/). This action acts as a manual "Gatekeeper" to protect your infrastructure.

To approve a specific revision, use [comment approval](#approve-a-specific-commit) with `/safe-to-test <full-commit-sha>`. Set `approval-mode` to `comment` to require this for forks, or `both` to accept either a label or a comment.

## Quick Start

1.  Add the `labeled` type to your `pull_request_target` trigger.
2.  Add `nilsreichardt/verify-safe-to-test-label@6c51aed2de0157f92bea4ff3e4c4dfc0f34d3540` to the start of your job, before checking out or executing PR code.
3.  Pin checkout to `github.event.pull_request.head.sha` as shown below. A branch name or merge ref can change after labeling.

```yaml
on:
  pull_request_target:
    types:
      - opened
      - synchronize
      - reopened
      # Used to trigger the action when the "safe to test" label is added to the PR
      - labeled

jobs:
  integration-tests:
    runs-on: ubuntu-latest
    permissions:
      contents: read # Recommended for actions/checkout action, see https://github.com/actions/checkout?tab=readme-ov-file#recommended-permissions
      pull-requests: write # Required when require-reapproval=true
    steps:
      # 1. Check the label assignment for fork PRs.
      # If the PR is not from a fork, the action will always pass and code is considered as safe to execute.
      - name: Ensure PR has "safe to test" label, if PR is from a fork
        uses: nilsreichardt/verify-safe-to-test-label@6c51aed2de0157f92bea4ff3e4c4dfc0f34d3540
        with:
          label: "safe to test" # optional, default is "safe to test"
          require-reapproval: true # optional, default is true.

      # 2. Securely run your tests
      - name: Checkout PR code
        uses: actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          repository: ${{ github.event.pull_request.head.repo.full_name }}

      - name: Test with Secrets
        run: npm install && npm test
        env:
          STRIPE_API_KEY: ${{ secrets.STRIPE_API_KEY }}
```

### Workflow with multiple jobs

Every job that checks out or executes PR code must run the gate first or depend on a successful gate job using `needs`.

```yaml
# [...]

jobs:
  verify-safe-to-test-label:
    runs-on: ubuntu-latest
    permissions:
      pull-requests: write
    steps:
      - name: Ensure PR has "safe to test" label, if PR is from a fork
        uses: nilsreichardt/verify-safe-to-test-label@6c51aed2de0157f92bea4ff3e4c4dfc0f34d3540

  macos-tests:
    needs: verify-safe-to-test-label # This job will only run if the verify-safe-to-test-label job passes
    runs-on: macos-latest
    steps:
      # [... steps for macos tests]

  linux-tests:
    needs: verify-safe-to-test-label # This job will only run if the verify-safe-to-test-label job passes
    runs-on: ubuntu-latest
    steps:
      # [... steps for linux tests]
```

## Approve a specific commit

Copy the full SHA of the commit you reviewed. Post a new comment on the PR conversation containing only the command and that SHA. For example, replace the sample SHA below with yours.

```text
/safe-to-test 0123456789abcdef0123456789abcdef01234567
```

The action checks the [comment author's current repository permission](https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user) and requires write access or higher in the base repository. It then verifies that the PR is open and its current head matches the full 40-character SHA. If the head changed, review the new commit and post a new command. Edits, review comments on lines of code, and ordinary issues cannot approve a PR.

### Workflow

Use a reviewed commit of this action that includes comment support in place of `<full-commit-sha>`. The v2.0.1 pin in the label examples predates this feature. Put the workflow on the base repository's default branch so it can receive [issue_comment events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#issue_comment).

```yaml
on:
  issue_comment:
    types: [created]
  pull_request_target:
    types: [opened, synchronize, reopened]

permissions: {}

jobs:
  gate:
    if: >-
      (github.event_name == 'issue_comment' && github.event.issue.pull_request &&
       startsWith(github.event.comment.body, '/safe-to-test')) ||
      (github.event_name == 'pull_request_target' &&
       github.event.pull_request.head.repo.full_name == github.repository)
    runs-on: ubuntu-latest
    permissions:
      pull-requests: read
    outputs:
      head-sha: ${{ steps.verify.outputs.head-sha }}
    steps:
      - id: verify
        uses: nilsreichardt/verify-safe-to-test-label@<full-commit-sha>
        with:
          approval-mode: comment

  checkout:
    needs: gate
    if: needs.gate.outputs.head-sha != ''
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd
        with:
          ref: ${{ needs.gate.outputs.head-sha }}
          persist-credentials: false
```

The example keeps automatic runs for same-repository PRs. Every comment run, including on a same-repository PR, must pass the author and SHA checks. The job filter avoids runs for unrelated comments. The action fails if called directly with an invalid comment.

To accept **either** method, set `approval-mode: both`, add `labeled` to the `pull_request_target` types, replace the second parenthesized condition with `github.event_name == 'pull_request_target'`, and grant the gate job `pull-requests: write` for automatic label removal. Only `comment` mode requires an explicit SHA for every fork approval. The `require-reapproval` input affects only the label path.

### Output

Use `head-sha` for every PR checkout. In the same job, use `ref: ${{ steps.verify.outputs.head-sha }}`. Across jobs, pass it through `needs` as shown above. A comment run returns the SHA in the verified command. A PR event returns its recorded head SHA. Never fall back to a branch or merge ref if the output is missing. A later push cannot change a checkout pinned to this SHA.

Approval identifies a revision. It does not make the code safe to execute with secrets or a write token. Keep the workflow and action trusted, and keep untrusted code isolated from privileged steps. Re-running a comment event checks the original command against current permissions and the current PR head. Editing or deleting a comment does not revoke a run.

## Inputs

| Name                 | Description                                                                                                                                                                                       | Default        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `approval-mode` | Fork approval method. Choose `label`, `comment`, or `both` (either). | `label` |
| `label`              | The name of the label required to pass the check. Always passes if the pull request is not from a fork.                                                                                           | `safe to test` |
| `require-reapproval` | For label approval, require a new assignment and remove the label. With `false`, subsequent pushes pass while labeled. Comments always apply to one SHA. | `true`         |
| `repo-token` | Token for label removal or reading the PR and commenter permissions. | `github.token` |

## Motivation: The "Pwn Request"

### The Problem

`pull_request_target` runs in the context of the base repository, so it can access the base repo's `GITHUB_TOKEN` and any secrets you expose to the job. If you checkout + execute fork code, you’ve created a trust boundary violation. An attacker could steal secrets and push malicious commits to your repository.

> [!CAUTION]
> **Is your CI/CD pipeline insecure?**
> You are at risk if all three are true:
>
> 1.  You use the `pull_request_target` trigger.
> 2.  You check out code from the **head** (the fork).
> 3.  You execute scripts from that code (e.g., `npm install`, `npm test`, `make`, `python setup.py`).

**A note on legacy repositories:** If your repository was created [before February 2023](https://github.blog/changelog/2023-02-02-github-actions-updating-the-default-github_token-permissions-to-read-only/), your `GITHUB_TOKEN` likely has **write-permissions** by default. An attacker could not only steal secrets but also push malicious commits directly to your `main` branch. You can verify this setting as follows: Settings > Actions > General > Workflow permissions.

### The Solution: The "Label Gate"

The safest path is using the standard `pull_request` trigger, but this hides secrets from forks, often breaking legitimate integration tests.

The **Label Gate** solution allows you to keep `pull_request_target` while adding a human-in-the-loop:

1.  A contributor submits a PR from a fork.
2.  The CI runs but **fails immediately** at the `verify` step.
3.  A maintainer reviews the code. If it's safe, they add the `safe to test` label.
4.  The matching `labeled` event passes the gate. Its head SHA can differ from the reviewed commit if someone pushed between review and labeling.
5.  By default, the action removes the label so it can be applied again.

## Required Permissions

The action requires the smallest possible permissions:

| Permission             | Why                                                              |
| ---------------------- | ---------------------------------------------------------------- |
| `pull-requests: write` | Required only to remove the label when `require-reapproval=true` |

Comment checks need `pull-requests: read` and repository metadata read access (included with `GITHUB_TOKEN`). Checkout separately needs `contents: read`.

## Security

This action is intended to run in a **high-privilege CI context** (`pull_request_target`).
For that reason, the design goal is to make the behavior easy to understand and audit.

### What this action does

The action only:

1. Reads the PR event or verifies a new approval comment using the GitHub REST API
2. By default, fails the gate for forks unless the event added the required label
3. Optionally removes the label via the GitHub REST API
4. Returns the selected commit SHA after a successful check

### What this action does **not** do

The action:

- does **not** check out repository code
- does **not** execute shell commands
- does **not** read repository files
- does **not** access workflow secrets
- does **not** send network requests to external services
- does **not** include telemetry, analytics, or tracking

The only network communication is to `api.github.com` using the official GitHub Octokit client.

### Dependencies

The action intentionally uses only official GitHub libraries:

- `@actions/core`
- `@actions/github`

No third-party runtime dependencies are included.

### Auditability

The source code is intentionally small and readable so it can be reviewed quickly.
Maintainers are encouraged to audit the action before use. The full behavior is contained in a single file: [index.js](./index.js)

Label approval makes at most one API call to remove the label. Comment approval reads the author’s permissions and the PR without modifying either.

The behavior is fully unit-tested, and tests verify the label validation and permission handling logic.

### Pin the Action Version

For maximum supply-chain security, you should pin this action to a full commit SHA instead of a version tag:

```yaml
uses: nilsreichardt/verify-safe-to-test-label@<full-commit-sha>
```

A commit SHA is immutable and protects you if a future release is compromised.

See GitHub’s guidance: [Security hardening for GitHub Actions](https://docs.github.com/en/actions/reference/security/secure-use#using-third-party-actions)

### Reporting Vulnerabilities

If you find a security vulnerability for this action, please report it privately via GitHub’s "Report a vulnerability" feature. See [`SECURITY.md`](./SECURITY.md) for details.
