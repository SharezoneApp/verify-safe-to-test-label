const CONFIG = {
    pullRequestEvents: ['pull_request', 'pull_request_target'],
    approvalModes: ['label', 'comment', 'both'],
    defaultLabel: 'safe to test',
};

async function run(modules = {}) {
    const { core, github } = await resolveModules(modules);

    try {
        const mode = core.getInput('approval-mode') || 'label';
        if (!CONFIG.approvalModes.includes(mode)) {
            throw new Error('approval-mode must be label, comment, or both.');
        }

        if (github.context?.eventName === 'issue_comment') {
            if (mode === 'label') throw new Error('Comment approval is disabled.');
            const sha = await verifyComment(core, github);
            core.setOutput('head-sha', sha);
            return;
        }

        const context = resolvePullRequestContext(core, github, mode);
        if (!context) return;

        const isFork = isForkPullRequest(context);
        const sha = context.payload.pull_request.head.sha;
        if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/i.test(sha)) {
            throw new Error('Missing or invalid pull_request.head.sha.');
        }

        if (!isFork) {
            core.info('Pull request is not from a fork. Assuming the code is safe.');
        } else {
            if (mode === 'comment') throw new Error('This fork PR requires a /safe-to-test comment.');
            const { labelName, isLabelPresent } = failIfLabelIsNotPresent(core, context);
            if (!isLabelPresent) return;

            core.info(`Pull request has the "${labelName}" label, changes are approved.`);
            await removeLabelWhenRequired(core, github, context, labelName);
        }
        core.setOutput('head-sha', sha);
    } catch (error) {
        core.setFailed(error instanceof Error ? error.message : String(error));
    }
}

async function verifyComment(core, github) {
    const context = github.context;
    const { action, issue, comment } = context.payload || {};
    if (action !== 'created' || !issue?.pull_request || !Number.isSafeInteger(issue.number) || issue.number < 1) {
        throw new Error('Approval requires a new pull request conversation comment.');
    }

    const body = typeof comment?.body === 'string' ? comment.body.trim() : '';
    const match = /^\/safe-to-test[ \t]+([a-fA-F0-9]{40})$/.exec(body);
    if (!match) throw new Error('Expected /safe-to-test followed by the full 40-character commit SHA.');

    const author = comment.user;
    if (!author?.login || !Number.isSafeInteger(author.id)) {
        throw new Error('Missing comment author identity.');
    }
    const repository = getOwnerAndRepo(context, context.payload);
    const api = github.getOctokit(core.getInput('repo-token')).rest;
    const { data: access } = await api.repos.getCollaboratorPermissionLevel({
        ...repository, username: author.login,
    });
    // Bind the live permission check to the original account, even on a rerun.
    if (access.user?.id !== author.id || !['write', 'maintain', 'admin'].includes(access.permission)) {
        throw new Error('The comment author needs write access to the base repository.');
    }

    const { data: pr } = await api.pulls.get({ ...repository, pull_number: issue.number });
    if (pr.state !== 'open') throw new Error('The pull request is not open.');
    const sha = match[1].toLowerCase();
    if (pr.head?.sha !== sha) {
        throw new Error('The specified SHA does not match the current PR head. Review the current commit.');
    }
    return sha;
}

async function resolveModules(modules) {
    const core = modules.core || await import('@actions/core');
    const github = modules.github || await import('@actions/github');
    return { core, github };
}

function resolvePullRequestContext(core, github, mode) {
    const context = github.context || {};
    if (!CONFIG.pullRequestEvents.includes(context.eventName)) {
        // Preserve the legacy skip for unrelated events in label-only workflows.
        if (mode !== 'label') throw new Error('Expected a pull request or issue_comment event.');
        core.info(`Event "${context.eventName}", skipping. This action only supports: ${CONFIG.pullRequestEvents.join(', ')}.`);
        return null;
    }

    const payload = context.payload;
    if (!isObject(payload) || !isObject(payload.pull_request)) {
        throw new Error('Event payload does not include a pull_request object.');
    }

    return context;
}

function isForkPullRequest(context) {
    const { headRepoFullName, baseRepoFullName } = getRepositoryNames(context);
    return headRepoFullName !== baseRepoFullName;
}

function failIfLabelIsNotPresent(core, context) {
    const labelName = normalizeLabel(core.getInput('label'));
    const reapproval = requiresReapproval(core);
    const labels = context.payload.pull_request.labels;
    const isLabelPresent = reapproval
        ? checkLabel(context, labelName)
        : Array.isArray(labels) && labels.some(label => label?.name === labelName);
    if (!isLabelPresent) {
        core.setFailed(
            (reapproval ? `This event did not add the "${labelName}" label. ` : `Pull request does not have the "${labelName}" label. `) +
            `Code owners must add the "${labelName}" label to the pull request before the workflow can run.`
        );
        return { labelName: undefined, isLabelPresent: false };
    }
    return { labelName, isLabelPresent: true };
}

async function removeLabelWhenRequired(core, github, context, labelName) {
    if (requiresReapproval(core)) {
        const token = core.getInput('repo-token');
        try {
            await removeLabel({
                context,
                github,
                token,
                labelName,
            });
            core.info(`Removed the "${labelName}" label from pull request. Every change must be re-approved. Next workflow run requires the "${labelName}" label again.`);
        } catch (error) {
            if (isLabelAlreadyGoneError(error)) {
                core.info('Label was removed during action execution, continuing.');
            } else if (isMissingIntegrationPermissionError(error)) {
                throw new Error('Failed to remove label because the workflow token lacks required permissions. Ensure your workflow grants `contents: read` and `pull-requests: write`.');
            } else {
                throw error;
            }
        }
    }
}

function normalizeLabel(inputLabel) {
    if (typeof inputLabel !== 'string') {
        return CONFIG.defaultLabel;
    }

    const trimmed = inputLabel.trim();
    return trimmed.length > 0 ? trimmed : CONFIG.defaultLabel;
}

function requiresReapproval(core) {
    const value = core.getInput('require-reapproval');
    return typeof value !== 'string' || value.trim().toLowerCase() !== 'false';
}

function isLabelAlreadyGoneError(error) {
    return error?.message === 'Label does not exist' || error?.status === 404;
}

function isMissingIntegrationPermissionError(error) {
    return error?.status === 403
        && typeof error?.message === 'string'
        && error.message.includes('Resource not accessible by integration');
}

function getRepositoryNames(context) {
    const payload = context.payload;
    const pullRequest = payload.pull_request;
    const headRepoFullName = pullRequest?.head?.repo?.full_name;
    const baseRepoFullName = payload?.repository?.full_name ?? pullRequest?.base?.repo?.full_name;

    if (!headRepoFullName || !baseRepoFullName) {
        throw new Error('Unable to determine head/base repository names from the event payload.');
    }

    return { headRepoFullName, baseRepoFullName };
}

function checkLabel(context, labelName) {
    // A synchronize event can still list the label while removal is pending.
    const { action, label } = context.payload;
    return action === 'labeled' && label?.name === labelName;
}

async function removeLabel({ context, github, token, labelName }) {
    const { payload } = context;
    const pullRequest = payload.pull_request;
    const octokit = github.getOctokit(token);
    const { owner, repo } = getOwnerAndRepo(context, payload);
    const issueNumber = pullRequest?.number;

    if (!issueNumber) {
        throw new Error('Unable to determine pull request number from the event payload.');
    }

    await octokit.rest.issues.removeLabel({
        owner,
        repo,
        issue_number: issueNumber,
        name: labelName,
    });
}

function getOwnerAndRepo(context, payload) {
    if (context?.repo?.owner && context?.repo?.repo) {
        return { owner: context.repo.owner, repo: context.repo.repo };
    }

    const fullName = payload?.repository?.full_name;
    if (typeof fullName !== 'string' || !fullName.includes('/')) {
        throw new Error('Unable to determine base repository owner/name from the event payload.');
    }

    const [owner, repo] = fullName.split('/', 2);
    if (!owner || !repo) {
        throw new Error('Unable to determine base repository owner/name from the event payload.');
    }

    return { owner, repo };
}

function isObject(value) {
    return value !== null && typeof value === 'object';
}

// Export is only used for testing
module.exports = run;

/* istanbul ignore next -- direct CLI invocation is not exercised in Jest */
if (require.main === module) {
    run();
}
