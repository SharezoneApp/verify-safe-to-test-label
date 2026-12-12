const run = require('./index');
const HEAD = '0123456789abcdef0123456789abcdef01234567';

describe('verify-safe-to-test-label', () => {
    afterEach(() => {
        jest.clearAllMocks();
    });

    test('fails when pull request is from a fork and required label is missing', async () => {
        const core = createCoreMock();
        const github = createGithubMock('pull_request', createForkPayload([]));
        core.getInput.mockImplementation((name) => name === 'label' ? 'safe-to-test' : '');

        await run({ core, github });

        expect(core.setFailed).toHaveBeenCalledWith(
            'This event did not add the "safe-to-test" label. ' +
            'Code owners must add the "safe-to-test" label to the pull request before the workflow can run.'
        );
    });

    test('passes when the configured label is added to a fork PR', async () => {
        const core = createCoreMock();
        const github = createGithubMock('pull_request', createForkPayload([{ name: 'safe-to-test' }], { action: 'labeled' }));
        core.getInput.mockImplementation((name) => name === 'label' ? 'safe-to-test' : '');

        await run({ core, github });

        expect(core.setFailed).not.toHaveBeenCalled();
        expect(core.info).toHaveBeenCalledWith('Pull request has the "safe-to-test" label, changes are approved.');
    });

    test.each([
        ['opened', undefined, 'true'],
        ['reopened', undefined, 'true'],
        ['synchronize', undefined, 'true'],
        ['synchronize', undefined, ''],
        ['synchronize', undefined, 'invalid'],
        ['labeled', { name: 'other' }, 'true'],
        ['labeled', undefined, 'true'],
        ['unlabeled', { name: 'safe to test' }, 'true'],
    ])('rejects %s with event label %j and require-reapproval=%s despite a stale label', async (action, label, cleanup) => {
        const core = createCoreMock();
        const payload = createForkPayload([{ name: 'safe to test' }], { action });
        payload.label = label;
        const github = createGithubMock('pull_request_target', payload);
        core.getInput.mockImplementation((name) => name === 'require-reapproval' ? cleanup : '');

        await run({ core, github });

        expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('This event did not add'));
        expect(github.getOctokit).not.toHaveBeenCalled();
    });

    test.each([
        [[{ name: 'approved' }], 0],
        [[{ name: 'other' }], 1],
        [[], 1],
        [null, 1],
    ])('persistent approval on synchronize checks current labels %j', async (labels, failures) => {
        const core = createCoreMock();
        core.getInput.mockImplementation(name => ({ label: 'approved', 'require-reapproval': 'false' })[name]);
        const payload = createForkPayload(labels, { action: 'synchronize' });
        const github = createGithubMock('pull_request_target', payload);

        await run({ core, github });

        expect(core.setFailed).toHaveBeenCalledTimes(failures);
        expect(github.getOctokit).not.toHaveBeenCalled();
    });

    test('removes label on labeled event when require-reapproval is enabled', async () => {
        const removeLabelMock = jest.fn().mockResolvedValue(undefined);
        const core = createCoreMock();
        const payload = createForkPayload([{ name: 'safe to test' }], { action: 'labeled' });
        const github = createGithubMock('pull_request_target', payload, removeLabelMock);
        core.getInput.mockImplementation((name) => {
            if (name === 'label') return 'safe to test';
            if (name === 'require-reapproval') return 'true';
            if (name === 'repo-token') return 'token-123';
            return '';
        });

        await run({ core, github });

        expect(github.getOctokit).toHaveBeenCalledWith('token-123');
        expect(removeLabelMock).toHaveBeenCalledWith({
            owner: 'base-owner',
            repo: 'repo',
            issue_number: 1,
            name: 'safe to test',
        });
        expect(core.info).toHaveBeenNthCalledWith(1, 'Pull request has the "safe to test" label, changes are approved.');
        expect(core.info).toHaveBeenNthCalledWith(2, 'Removed the "safe to test" label from pull request. Every change must be re-approved. Next workflow run requires the "safe to test" label again.');
        expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('continues when label was already removed by race condition', async () => {
        const notFoundError = new Error('Label does not exist');
        notFoundError.status = 404;
        const removeLabelMock = jest.fn().mockRejectedValue(notFoundError);
        const core = createCoreMock();
        const payload = createForkPayload([{ name: 'safe to test' }], { action: 'labeled' });
        const github = createGithubMock('pull_request', payload, removeLabelMock);
        core.getInput.mockImplementation((name) => {
            if (name === 'label') return 'safe to test';
            if (name === 'require-reapproval') return 'true';
            if (name === 'repo-token') return 'token-123';
            return '';
        });

        await run({ core, github });

        expect(core.info).toHaveBeenNthCalledWith(1, 'Pull request has the "safe to test" label, changes are approved.');
        expect(core.info).toHaveBeenNthCalledWith(2, 'Label was removed during action execution, continuing.');
        expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('uses helpful error message when workflow token permissions are missing', async () => {
        const permissionError = new Error('Resource not accessible by integration');
        permissionError.status = 403;
        const removeLabelMock = jest.fn().mockRejectedValue(permissionError);
        const core = createCoreMock();
        const payload = createForkPayload([{ name: 'safe to test' }], { action: 'labeled' });
        const github = createGithubMock('pull_request_target', payload, removeLabelMock);
        core.getInput.mockImplementation((name) => {
            if (name === 'label') return 'safe to test';
            if (name === 'require-reapproval') return 'true';
            if (name === 'repo-token') return 'token-123';
            return '';
        });

        await run({ core, github });

        expect(core.setOutput).not.toHaveBeenCalled();
        expect(core.setFailed).toHaveBeenCalledWith(
            'Failed to remove label because the workflow token lacks required permissions. Ensure your workflow grants `contents: read` and `pull-requests: write`.'
        );
    });

    test('fails with clear message when pull request number is missing for label removal', async () => {
        const core = createCoreMock();
        const payload = createForkPayload([{ name: 'safe to test' }], { action: 'labeled' });
        delete payload.pull_request.number;
        const github = createGithubMock('pull_request_target', payload);
        core.getInput.mockImplementation((name) => {
            if (name === 'label') return 'safe to test';
            if (name === 'require-reapproval') return 'true';
            if (name === 'repo-token') return 'token-123';
            return '';
        });

        await run({ core, github });

        expect(core.setFailed).toHaveBeenCalledWith('Unable to determine pull request number from the event payload.');
    });

    test('falls back to payload repository full name when context repo is unavailable', async () => {
        const removeLabelMock = jest.fn().mockResolvedValue(undefined);
        const core = createCoreMock();
        const payload = createForkPayload([{ name: 'safe to test' }], { action: 'labeled' });
        payload.repository.full_name = 'fallback-owner/fallback-repo';
        const github = createGithubMock('pull_request_target', payload, removeLabelMock, { repo: undefined });
        core.getInput.mockImplementation((name) => {
            if (name === 'label') return 'safe to test';
            if (name === 'require-reapproval') return 'true';
            if (name === 'repo-token') return 'token-123';
            return '';
        });

        await run({ core, github });

        expect(removeLabelMock).toHaveBeenCalledWith({
            owner: 'fallback-owner',
            repo: 'fallback-repo',
            issue_number: 1,
            name: 'safe to test',
        });
    });

    test('fails when payload repository full name cannot be parsed in fallback', async () => {
        const core = createCoreMock();
        const payload = createForkPayload([{ name: 'safe to test' }], { action: 'labeled' });
        payload.repository.full_name = 'not-a-full-name';
        const github = createGithubMock('pull_request_target', payload, undefined, { repo: undefined });
        core.getInput.mockImplementation((name) => {
            if (name === 'label') return 'safe to test';
            if (name === 'require-reapproval') return 'true';
            if (name === 'repo-token') return 'token-123';
            return '';
        });

        await run({ core, github });

        expect(core.setFailed).toHaveBeenCalledWith(
            'Unable to determine base repository owner/name from the event payload.'
        );
    });

    test('fails when payload repository full name contains empty owner and repo in fallback', async () => {
        const core = createCoreMock();
        const payload = createForkPayload([{ name: 'safe to test' }], { action: 'labeled' });
        payload.repository.full_name = '/';
        const github = createGithubMock('pull_request_target', payload, undefined, { repo: undefined });
        core.getInput.mockImplementation((name) => {
            if (name === 'label') return 'safe to test';
            if (name === 'require-reapproval') return 'true';
            if (name === 'repo-token') return 'token-123';
            return '';
        });

        await run({ core, github });

        expect(core.setFailed).toHaveBeenCalledWith(
            'Unable to determine base repository owner/name from the event payload.'
        );
    });

    test('normalizes an empty configured label to default', async () => {
        const core = createCoreMock();
        const github = createGithubMock('pull_request', createForkPayload([]));
        core.getInput.mockImplementation((name) => name === 'label' ? '   ' : '');

        await run({ core, github });

        expect(core.setFailed).toHaveBeenCalledWith(
            'This event did not add the "safe to test" label. ' +
            'Code owners must add the "safe to test" label to the pull request before the workflow can run.'
        );
    });

    test('uses default label and enables reapproval for non-string inputs', async () => {
        const core = createCoreMock();
        const removeLabelMock = jest.fn().mockResolvedValue(undefined);
        const github = createGithubMock(
            'pull_request_target',
            createForkPayload([{ name: 'safe to test' }], { action: 'labeled' }),
            removeLabelMock
        );
        core.getInput.mockReturnValue(undefined);

        await run({ core, github });

        expect(github.getOctokit).toHaveBeenCalled();
        expect(removeLabelMock).toHaveBeenCalled();
        expect(core.info).toHaveBeenCalledWith('Pull request has the "safe to test" label, changes are approved.');
        expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('treats non-array labels as missing', async () => {
        const core = createCoreMock();
        const payload = createForkPayload([]);
        payload.pull_request.labels = null;
        const github = createGithubMock('pull_request', payload);
        core.getInput.mockImplementation((name) => name === 'label' ? 'safe to test' : '');

        await run({ core, github });

        expect(core.setFailed).toHaveBeenCalledWith(
            'This event did not add the "safe to test" label. ' +
            'Code owners must add the "safe to test" label to the pull request before the workflow can run.'
        );
    });

    test.each(['opened', 'synchronize', 'reopened', 'labeled'])('same-repository PRs pass on %s without approval', async (action) => {
        const core = createCoreMock();
        const github = createGithubMock('pull_request_target', { ...createSameRepoPayload([]), action });
        core.getInput.mockImplementation((name) => name === 'label' ? 'safe to test' : '');

        await run({ core, github });

        expect(core.setFailed).not.toHaveBeenCalled();
        expect(core.setOutput).toHaveBeenCalledWith('head-sha', HEAD);
        expect(core.info).toHaveBeenCalledWith('Pull request is not from a fork. Assuming the code is safe.');
    });

    test('skips unsupported events', async () => {
        const core = createCoreMock();
        const github = createGithubMock('push', createForkPayload([]));
        core.getInput.mockImplementation((name) => name === 'label' ? 'safe to test' : '');

        await run({ core, github });

        expect(core.setFailed).not.toHaveBeenCalled();
        expect(core.info).toHaveBeenCalledWith(
            'Event "push", skipping. This action only supports: pull_request, pull_request_target.'
        );
    });

    test('fails with clear message when payload is missing pull_request', async () => {
        const core = createCoreMock();
        const github = createGithubMock('pull_request', { repository: { full_name: 'base-owner/repo' } });
        core.getInput.mockImplementation((name) => name === 'label' ? 'safe to test' : '');

        await run({ core, github });

        expect(core.setFailed).toHaveBeenCalledWith('Event payload does not include a pull_request object.');
    });

    test('fails with clear message when repository names are unavailable', async () => {
        const core = createCoreMock();
        const github = createGithubMock('pull_request', {
            pull_request: {
                head: { repo: {} },
                base: { repo: {} },
                labels: [],
            },
            repository: {},
        });
        core.getInput.mockImplementation((name) => name === 'label' ? 'safe to test' : '');

        await run({ core, github });

        expect(core.setFailed).toHaveBeenCalledWith(
            'Unable to determine head/base repository names from the event payload.'
        );
    });

    test('loads action modules when dependencies are not injected', async () => {
        await expect(run()).rejects.toThrow(/A dynamic import callback was invoked without --experimental-vm-modules/);
    });

    test('uses empty context when github context is missing', async () => {
        const core = createCoreMock();

        await run({ core, github: {} });

        expect(core.info).toHaveBeenCalledWith(
            'Event "undefined", skipping. This action only supports: pull_request, pull_request_target.'
        );
    });

    test('keeps labels unchanged when race-condition removal happens and labels are no longer an array', async () => {
        const notFoundError = new Error('Label does not exist');
        notFoundError.status = 404;
        const payload = createForkPayload([{ name: 'safe to test' }], { action: 'labeled' });
        const removeLabelMock = jest.fn().mockImplementation(async () => {
            payload.pull_request.labels = null;
            throw notFoundError;
        });
        const core = createCoreMock();
        const github = createGithubMock('pull_request', payload, removeLabelMock);
        core.getInput.mockImplementation((name) => {
            if (name === 'label') return 'safe to test';
            if (name === 'require-reapproval') return 'true';
            if (name === 'repo-token') return 'token-123';
            return '';
        });

        await run({ core, github });

        expect(core.info).toHaveBeenNthCalledWith(1, 'Pull request has the "safe to test" label, changes are approved.');
        expect(core.info).toHaveBeenNthCalledWith(2, 'Label was removed during action execution, continuing.');
        expect(payload.pull_request.labels).toBeNull();
    });

    test('coerces non-Error failures to strings', async () => {
        const removeLabelMock = jest.fn().mockRejectedValue('boom');
        const core = createCoreMock();
        const payload = createForkPayload([{ name: 'safe to test' }], { action: 'labeled' });
        const github = createGithubMock('pull_request_target', payload, removeLabelMock);
        core.getInput.mockImplementation((name) => {
            if (name === 'label') return 'safe to test';
            if (name === 'require-reapproval') return 'true';
            if (name === 'repo-token') return 'token-123';
            return '';
        });

        await run({ core, github });

        expect(core.setFailed).toHaveBeenCalledWith('boom');
    });
});

function createCoreMock() {
    return {
        getInput: jest.fn(),
        setOutput: jest.fn(),
        setFailed: jest.fn(),
        info: jest.fn(),
    };
}

function createGithubMock(eventName, payload, removeLabelMock = jest.fn().mockResolvedValue(undefined), contextOverrides = {}) {
    return {
        context: {
            eventName,
            payload,
            repo: { owner: 'base-owner', repo: 'repo' },
            ...contextOverrides,
        },
        getOctokit: jest.fn(() => ({
            rest: {
                issues: {
                    removeLabel: removeLabelMock,
                },
            },
        })),
    };
}

function createForkPayload(labels = [], { action = 'opened' } = {}) {
    return {
        action,
        label: action === 'labeled' ? labels[0] : undefined,
        pull_request: {
            number: 1,
            head: {
                sha: HEAD,
                repo: {
                    full_name: 'fork-owner/repo',
                },
            },
            base: {
                repo: {
                    full_name: 'base-owner/repo',
                },
            },
            labels,
        },
        repository: {
            full_name: 'base-owner/repo',
        },
    };
}

function createSameRepoPayload(labels = []) {
    return {
        action: 'opened',
        pull_request: {
            head: {
                sha: HEAD,
                repo: {
                    full_name: 'base-owner/repo',
                },
            },
            base: {
                repo: {
                    full_name: 'base-owner/repo',
                },
            },
            labels,
        },
        repository: {
            full_name: 'base-owner/repo',
        },
    };
}

describe('commit-specific approval', () => {
    function setup(mode = 'comment') {
        const core = createCoreMock();
        const inputs = { 'approval-mode': mode, 'repo-token': 'test-token', 'require-reapproval': 'false' };
        core.getInput.mockImplementation(name => inputs[name]);
        const payload = {
            action: 'created',
            issue: { number: 42, pull_request: {} },
            comment: { body: `/safe-to-test ${HEAD}`, user: { login: 'reviewer', id: 17 } },
        };
        const github = createGithubMock('issue_comment', payload);
        const permission = jest.fn().mockResolvedValue({ data: { permission: 'write', user: { id: 17 } } });
        const pull = jest.fn().mockResolvedValue({ data: { state: 'open', head: { sha: HEAD } } });
        github.getOctokit.mockReturnValue({
            rest: { repos: { getCollaboratorPermissionLevel: permission }, pulls: { get: pull } },
        });
        return { core, github, payload, permission, pull };
    }

    test.each([['comment', 'write'], ['comment', 'maintain'], ['both', 'admin']])(
        '%s accepts the full current SHA from a user with %s access', async (mode, role) => {
            const ctx = setup(mode);
            ctx.payload.comment.body = `/safe-to-test ${HEAD.toUpperCase()}\n`;
            ctx.permission.mockResolvedValue({ data: { permission: role, user: { id: 17 } } });
            await run(ctx);

            expect(ctx.github.getOctokit).toHaveBeenCalledWith('test-token');
            expect(ctx.permission).toHaveBeenCalledWith({ owner: 'base-owner', repo: 'repo', username: 'reviewer' });
            expect(ctx.pull).toHaveBeenCalledWith({ owner: 'base-owner', repo: 'repo', pull_number: 42 });
            expect(ctx.core.setFailed).not.toHaveBeenCalled();
            expect(ctx.core.setOutput).toHaveBeenCalledWith('head-sha', HEAD);
        }
    );

    test.each([
        ['edited', p => { p.action = 'edited'; }],
        ['deleted', p => { p.action = 'deleted'; }],
        ['regular issue', p => { delete p.issue.pull_request; }],
        ['no number', p => { delete p.issue.number; }],
        ['no author', p => { delete p.comment.user; }],
        ['no body', p => { delete p.comment.body; }],
        ['unrelated comment', p => { p.comment.body = 'Looks good'; }],
        ['short SHA', p => { p.comment.body = '/safe-to-test 0123456'; }],
        ['branch', p => { p.comment.body = '/safe-to-test main'; }],
        ['extra text', p => { p.comment.body += ' extra'; }],
        ['quoted command', p => { p.comment.body = '> ' + p.comment.body; }],
        ['two commands', p => { p.comment.body += '\n' + p.comment.body; }],
    ])('rejects %s before calling GitHub', async (_, mutate) => {
        const ctx = setup();
        mutate(ctx.payload);
        await run(ctx);
        expect(ctx.core.setFailed).toHaveBeenCalled();
        expect(ctx.github.getOctokit).not.toHaveBeenCalled();
        expect(ctx.core.setOutput).not.toHaveBeenCalled();
    });

    test.each([['read', 17], ['triage', 17], ['none', 17], ['admin', 99], [undefined, 17]])(
        'rejects insufficient permission or account mismatch (%s, %i)', async (permission, id) => {
            const ctx = setup('both');
            ctx.permission.mockResolvedValue({ data: { permission, user: { id } } });
            await run(ctx);
            expect(ctx.core.setFailed).toHaveBeenCalledWith(expect.stringContaining('write access'));
            expect(ctx.pull).not.toHaveBeenCalled();
            expect(ctx.core.setOutput).not.toHaveBeenCalled();
        }
    );

    test.each([['closed', HEAD], ['open', 'b'.repeat(40)], ['open', undefined]])(
        'rejects a closed or changed PR (%s, %s)', async (state, sha) => {
            const ctx = setup();
            ctx.pull.mockResolvedValue({ data: { state, head: { sha } } });
            await run(ctx);
            expect(ctx.core.setFailed).toHaveBeenCalled();
            expect(ctx.core.setOutput).not.toHaveBeenCalled();
        }
    );

    test.each(['permission', 'pull'])('fails closed on a %s API error', async endpoint => {
        const ctx = setup();
        const error = new Error('Resource not accessible by integration');
        error.status = 403;
        ctx[endpoint].mockRejectedValue(error);
        await run(ctx);
        expect(ctx.core.setFailed).toHaveBeenCalledWith(error.message);
        expect(ctx.core.setOutput).not.toHaveBeenCalled();
    });

    test.each(['label', '', 'invalid'])('rejects comments in mode "%s"', async mode => {
        const ctx = setup(mode);
        await run(ctx);
        expect(ctx.core.setFailed).toHaveBeenCalled();
        expect(ctx.core.setOutput).not.toHaveBeenCalled();
        expect(ctx.github.getOctokit).not.toHaveBeenCalled();
    });

    test('comment mode rejects label approval even with persistent labels enabled', async () => {
        const ctx = setup();
        ctx.github.context.eventName = 'pull_request_target';
        ctx.github.context.payload = createForkPayload([{ name: 'safe to test' }], { action: 'labeled' });
        await run(ctx);
        expect(ctx.core.setFailed).toHaveBeenCalledWith(expect.stringContaining('/safe-to-test'));
        expect(ctx.core.setOutput).not.toHaveBeenCalled();
    });

    test('both mode accepts label approval and outputs the event head', async () => {
        const ctx = setup('both');
        ctx.github.context.eventName = 'pull_request_target';
        ctx.github.context.payload = createForkPayload([{ name: 'safe to test' }], { action: 'labeled' });
        await run(ctx);
        expect(ctx.core.setFailed).not.toHaveBeenCalled();
        expect(ctx.core.setOutput).toHaveBeenCalledWith('head-sha', HEAD);
    });

    test('comment mode keeps same-repository push events automatic', async () => {
        const ctx = setup();
        ctx.github.context.eventName = 'pull_request_target';
        ctx.github.context.payload = { ...createSameRepoPayload(), action: 'synchronize' };
        await run(ctx);
        expect(ctx.core.setFailed).not.toHaveBeenCalled();
        expect(ctx.core.setOutput).toHaveBeenCalledWith('head-sha', HEAD);
    });

    test('no output on unsupported events in comment mode', async () => {
        const ctx = setup();
        ctx.github.context.eventName = 'push';
        await run(ctx);
        expect(ctx.core.setFailed).toHaveBeenCalled();
        expect(ctx.core.setOutput).not.toHaveBeenCalled();
    });

    test('fails before label removal if the event head is invalid', async () => {
        const core = createCoreMock();
        const payload = createForkPayload([{ name: 'safe to test' }], { action: 'labeled' });
        payload.pull_request.head.sha = 'main';
        const github = createGithubMock('pull_request_target', payload);
        await run({ core, github });
        expect(core.setFailed).toHaveBeenCalled();
        expect(github.getOctokit).not.toHaveBeenCalled();
        expect(core.setOutput).not.toHaveBeenCalled();
    });
});
