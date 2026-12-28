import { describe, expect, it } from 'vitest';

import type { LumpJsConfig } from '../../types';
import * as validateModule from './main';
import { MIGRATE_0_12_DOCS_URL, validateLumpJsConfigFields, WORKFLOW_REQUIRED } from './main';

type RemovedLumpField = { field: string; replacement: string };
const {
  REMOVED_IN_0_12,
  removedFieldsMessage,
  MODULE_PATH_FIELDS,
} = validateModule as unknown as {
  REMOVED_IN_0_12: readonly RemovedLumpField[];
  removedFieldsMessage: (found: readonly RemovedLumpField[]) => string;
  MODULE_PATH_FIELDS: readonly string[];
};

const workflow = async () => ({ message: 'ok' });
/** Minimal valid `contexts` value for test configs. */
const contexts: unknown[] = [];

function validate(config: Record<string, unknown>) {
  return validateLumpJsConfigFields({
    config: config as LumpJsConfig,
    lumpName: 'my-lump',
    localConfigFolderPath: '/tmp/project/.lumpcode',
  });
}

function removed(...fields: string[]): RemovedLumpField[] {
  return fields.map((field) => {
    const entry = REMOVED_IN_0_12.find((candidate) => candidate.field === field);
    if (!entry) throw new Error(`${field} is not in REMOVED_IN_0_12`);
    return entry;
  });
}

describe('validateLumpJsConfigFields', () => {
  it('passes a workflow config through unchanged', () => {
    expect(validate({ agent: { command: 'claude' }, workflow, contexts })).toEqual({
      success: true,
      data: { agent: { command: 'claude' }, workflow, contexts },
    });
  });

  it('keeps the docs link and the required-workflow message', () => {
    expect(MIGRATE_0_12_DOCS_URL).toBe('https://www.lumpcode.com/docs/reference/migrate-0-12');
    expect(WORKFLOW_REQUIRED).toBe('workflow is required.');
  });

  it('fails with no workflow', () => {
    expect(validate({ agent: { command: 'claude' } })).toEqual({ success: false, data: WORKFLOW_REQUIRED });
  });

  it('never checks unknown keys or lumpVariables keys', () => {
    const config = { workflow, contexts, toto: 1, lumpVariables: { model: 'x', steps: 1 } };
    expect(validate(config)).toEqual({ success: true, data: config });
  });

  it('accepts a string baseBranch, an agent tag and a function or boolean disabled', () => {
    for (const config of [
      { workflow, contexts, baseBranch: 'main' },
      { workflow, contexts, agent: { command: 'claude' } },
      { workflow, contexts, disabled: () => true },
      { workflow, contexts, disabled: false },
    ]) {
      expect(validate(config)).toEqual({ success: true, data: config });
    }
  });

  describe('REMOVED_IN_0_12', () => {
    it('lists this ticket\'s fields in order with their replacements', () => {
      expect(REMOVED_IN_0_12.slice(0, 4)).toEqual([
        { field: 'steps', replacement: "write the lump's work as workflow" },
        { field: 'prompt', replacement: 'call agent.prompt() inside workflow' },
        { field: 'registerCommands', replacement: 'delete it: presets and command modules load on first use' },
        { field: 'skipCommitAndPush', replacement: 'return { push: false } from the workflow; mode: "shared" to try a lump' },
      ]);
      for (const { replacement } of REMOVED_IN_0_12) {
        // Lower case except field names it quotes (envFiles, refreshCommand).
        expect(replacement[0]).toBe(replacement[0]?.toLowerCase());
        expect(replacement).not.toMatch(/\.$|`|\*\*/);
      }
    });

    it('builds one line in the given order, with the migration link', () => {
      expect(removedFieldsMessage(removed('steps', 'skipCommitAndPush'))).toBe(
        'Lump fields removed in 0.12.0: steps (write the lump\'s work as workflow), skipCommitAndPush (return { push: false } from the workflow; mode: "shared" to try a lump). See https://www.lumpcode.com/docs/reference/migrate-0-12',
      );
    });

    for (const [field, value] of [
      ['steps', ['do it']],
      ['prompt', 'hello'],
      ['registerCommands', ['claude']],
      ['skipCommitAndPush', true],
    ] as const) {
      it(`fails a config with ${field}, naming it`, () => {
        expect(validate({ workflow, [field]: value })).toEqual({
          success: false,
          data: removedFieldsMessage(removed(field)),
        });
      });
    }

    it('names every removed field found in list order, whatever the key order', () => {
      const result = validate({ skipCommitAndPush: false, workflow, steps: [] });
      expect(result).toEqual({
        success: false,
        data: 'Lump fields removed in 0.12.0: steps (write the lump\'s work as workflow), skipCommitAndPush (return { push: false } from the workflow; mode: "shared" to try a lump). See https://www.lumpcode.com/docs/reference/migrate-0-12',
      });
      if (result.success) throw new Error('unreachable');
      expect(result.data).not.toContain('\n');
    });

    describe('setupFn and teardownFn', () => {
      const setupFnText = 'setupFn (run that code at the start of workflow and return what it records as variables)';
      const teardownFnText = 'teardownFn (run it in a finally block in workflow)';

      for (const [field, text] of [['setupFn', setupFnText], ['teardownFn', teardownFnText]] as const) {
        it(`fails a config with ${field}, a function or a module path, naming its replacement`, () => {
          for (const value of [() => undefined, `./${field}.ts`]) {
            expect(validate({ workflow, [field]: value })).toEqual({
              success: false,
              data: `Lump fields removed in 0.12.0: ${text}. See ${MIGRATE_0_12_DOCS_URL}`,
            });
          }
        });
      }

      it('names both with another removed field in one line, in list order', () => {
        expect(validate({ teardownFn: () => undefined, workflow, setupFn: () => ({}), steps: [] })).toEqual({
          success: false,
          data: `Lump fields removed in 0.12.0: steps (write the lump's work as workflow), ${setupFnText}, ${teardownFnText}. See ${MIGRATE_0_12_DOCS_URL}`,
        });
      });
    });

    describe('postSetupWorkspaceFn and postSetupWorkspaceCommand', () => {
      const replacement = 'use prepare() in config.ts; envFiles and refreshCommand prepare every worktree';

      for (const [field, value] of [
        ['postSetupWorkspaceFn', () => undefined],
        ['postSetupWorkspaceFn', './hooks/postSetupWorkspace.ts'],
        ['postSetupWorkspaceCommand', 'npm ci'],
      ] as const) {
        it(`fails a config with ${field} (${typeof value}), naming it and prepare`, () => {
          expect(validate({ workflow, [field]: value })).toEqual({
            success: false,
            data: `Lump fields removed in 0.12.0: ${field} (${replacement}). See ${MIGRATE_0_12_DOCS_URL}`,
          });
        });
      }

      it('names both in one line, in list order', () => {
        expect(validate({ postSetupWorkspaceCommand: 'npm ci', workflow, postSetupWorkspaceFn: () => undefined })).toEqual({
          success: false,
          data: `Lump fields removed in 0.12.0: postSetupWorkspaceFn (${replacement}), postSetupWorkspaceCommand (${replacement}). See ${MIGRATE_0_12_DOCS_URL}`,
        });
      });

      it('leaves postSetupWorkspaceFn out of the module path fields', () => {
        expect(MODULE_PATH_FIELDS).not.toContain('postSetupWorkspaceFn');
      });
    });

    describe('postTeardownWorkspaceFn and postTeardownWorkspaceCommand', () => {
      const replacement = 'use finish() in config.ts (or followup() for long-lived listeners)';

      for (const [field, value] of [
        ['postTeardownWorkspaceFn', () => undefined],
        ['postTeardownWorkspaceFn', './hooks/postTeardownWorkspace.ts'],
        ['postTeardownWorkspaceCommand', 'echo done'],
      ] as const) {
        it(`fails a config with ${field} (${typeof value}), naming it and finish`, () => {
          expect(validate({ workflow, contexts, [field]: value })).toEqual({
            success: false,
            data: `Lump fields removed in 0.12.0: ${field} (${replacement}). See ${MIGRATE_0_12_DOCS_URL}`,
          });
        });
      }

      it('names both in one line, in list order', () => {
        expect(validate({ postTeardownWorkspaceCommand: 'echo', workflow, postTeardownWorkspaceFn: () => undefined })).toEqual({
          success: false,
          data: `Lump fields removed in 0.12.0: postTeardownWorkspaceFn (${replacement}), postTeardownWorkspaceCommand (${replacement}). See ${MIGRATE_0_12_DOCS_URL}`,
        });
      });

      it('leaves postTeardownWorkspaceFn out of the module path fields', () => {
        expect(MODULE_PATH_FIELDS).not.toContain('postTeardownWorkspaceFn');
      });
    });

    it('does not count a key set to undefined', () => {
      expect(validate({ workflow, contexts, steps: undefined, skipCommitAndPush: undefined }).success).toBe(true);
    });
  });

  describe('module paths', () => {
    it('lists the function fields', () => {
      expect(MODULE_PATH_FIELDS).toEqual(expect.arrayContaining([
        'prepare',
        'workflow',
        'finish',
        'disabled',
      ]));
      expect(MODULE_PATH_FIELDS).not.toContain('baseBranch');
      expect(MODULE_PATH_FIELDS).not.toContain('command');
    });

    it('fails a string workflow with the import hint', () => {
      const expected = 'Function fields take a function since 0.12.0, not a module path: workflow (\'./workflow.ts\'). Import the module in config.ts and pass the function, for example: import workflow from \'./workflow.ts\'. See https://www.lumpcode.com/docs/reference/migrate-0-12';
      expect(validate({ workflow: './workflow.ts' })).toEqual({ success: false, data: expected });
    });

    it('names two string fields in one line, the first in the import example', () => {
      const result = validate({ workflow: './workflow.ts', disabled: './off.ts' });
      expect(result.success).toBe(false);
      if (result.success) throw new Error('unreachable');
      expect(result.data).toBe(
        'Function fields take a function since 0.12.0, not a module path: workflow (\'./workflow.ts\'), disabled (\'./off.ts\'). Import the module in config.ts and pass the function, for example: import workflow from \'./workflow.ts\'. See https://www.lumpcode.com/docs/reference/migrate-0-12',
      );
    });

    it('fails a string disabled with no workflow at the module-path check', () => {
      const result = validate({ disabled: './off.ts' });
      expect(result.success).toBe(false);
      if (result.success) throw new Error('unreachable');
      expect(result.data).toMatch(/^Function fields take a function since 0\.12\.0, not a module path: disabled \('\.\/off\.ts'\)\./);
    });
  });

  describe('check order', () => {
    it('a removed field wins over a module path', () => {
      expect(validate({ workflow: './workflow.ts', steps: ['a'] })).toEqual({
        success: false,
        data: removedFieldsMessage(removed('steps')),
      });
    });

    it('a removed field wins over a missing workflow', () => {
      expect(validate({ steps: ['do it'] })).toEqual({
        success: false,
        data: removedFieldsMessage(removed('steps')),
      });
    });
  });

  describe('contexts', () => {
    const list = [{ name: 'a', variables: {} }];

    it('reports a missing workflow first', () => {
      expect(validate({})).toEqual({ success: false, data: WORKFLOW_REQUIRED });
    });

    it('passes contexts as a list or a function', () => {
      for (const config of [
        { workflow, contexts: list },
        { workflow, contexts: async () => list },
      ]) {
        expect(validate(config)).toEqual({ success: true, data: config });
      }
    });

    it('lists contexts with the function fields: a string is a module path', () => {
      expect(MODULE_PATH_FIELDS).toContain('contexts');
      expect(validate({ workflow, contexts: './list.ts' })).toEqual({
        success: false,
        data: 'Function fields take a function since 0.12.0, not a module path: contexts (\'./list.ts\'). Import the module in config.ts and pass the function, for example: import contexts from \'./list.ts\'. See https://www.lumpcode.com/docs/reference/migrate-0-12',
      });
    });

    it('fails contexts that is neither a list nor a function', () => {
      for (const [value, kind] of [[{}, 'object'], [1, 'number'], [true, 'boolean']] as const) {
        expect(validate({ workflow, contexts: value })).toEqual({
          success: false,
          data: `contexts must be a list of contexts or a function (got ${kind}).`,
        });
      }
    });
  });

  describe('maxParallelRuns', () => {
    it('accepts a positive integer', () => {
      for (const maxParallelRuns of [1, 2, 10]) {
        const config = { workflow, contexts, maxParallelRuns };
        expect(validate(config)).toEqual({ success: true, data: config });
      }
    });

    it('rejects 0, negatives, floats and non-numbers, naming maxParallelRuns', () => {
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      const cases = [
        [0, '0'],
        [-1, '-1'],
        [1.5, '1.5'],
        [Number.NaN, 'NaN'],
        [Number.POSITIVE_INFINITY, 'Infinity'],
        ['2', '"2"'],
        [null, 'null'],
        [1n, '1'],
        [circular, '[object Object]'],
      ] as const;
      for (const [maxParallelRuns, shown] of cases) {
        expect(validate({ workflow, contexts, maxParallelRuns })).toEqual({
          success: false,
          data: `maxParallelRuns must be a positive integer (got ${shown}).`,
        });
      }
    });
  });

  describe('contexts required, the old sourcing fields removed', () => {
    const { CONTEXTS_REQUIRED } = validateModule as unknown as { CONTEXTS_REQUIRED: string };
    const list = [{ name: 'a', variables: {} }];
    const sourcingText = 'getContextListFn (contexts (the same function; call files() instead of reading codeBasePaths)), '
      + 'contextMatchFn (contexts: matchFiles(...) from lumpcode), '
      + 'contextListJson (contexts: a list of contexts, fromPathTemplate(...) from lumpcode, or a function that reads the file), '
      + 'contextOptionsFn (fromPathTemplate(template, { options }) from lumpcode, or options on each context)';

    it('lists the four sourcing fields in order with their replacements, after the earlier entries', () => {
      const fields = REMOVED_IN_0_12.map(({ field }) => field);
      const first = fields.indexOf('getContextListFn');
      expect(first).toBeGreaterThan(fields.indexOf('postSetupWorkspaceCommand'));
      expect(REMOVED_IN_0_12.slice(first, first + 4)).toEqual([
        { field: 'getContextListFn', replacement: 'contexts (the same function; call files() instead of reading codeBasePaths)' },
        { field: 'contextMatchFn', replacement: 'contexts: matchFiles(...) from lumpcode' },
        { field: 'contextListJson', replacement: 'contexts: a list of contexts, fromPathTemplate(...) from lumpcode, or a function that reads the file' },
        { field: 'contextOptionsFn', replacement: 'fromPathTemplate(template, { options }) from lumpcode, or options on each context' },
      ]);
    });

    it('names all four in one line, in list order, whatever the key order', () => {
      expect(validate({
        contextOptionsFn: () => ({ priority: 1 }),
        contextListJson: { FILE: 'src/{NAME}.ts' },
        workflow,
        contextMatchFn: () => null,
        getContextListFn: () => list,
      })).toEqual({
        success: false,
        data: `Lump fields removed in 0.12.0: ${sourcingText}. See ${MIGRATE_0_12_DOCS_URL}`,
      });
    });

    it('fails contexts missing with CONTEXTS_REQUIRED', () => {
      expect(CONTEXTS_REQUIRED).toBe('contexts is required: a list of contexts or a function returning one.');
      expect(validate({ workflow })).toEqual({ success: false, data: CONTEXTS_REQUIRED });
      expect(validate({ workflow, agent: { command: 'claude' } })).toEqual({ success: false, data: CONTEXTS_REQUIRED });
    });

    it('fails an old field without contexts at the removed-field check, naming it and contexts', () => {
      for (const [field, value] of [
        ['getContextListFn', () => list],
        ['getContextListFn', './getContextList.ts'],
        ['contextMatchFn', () => null],
        ['contextListJson', './contexts.json'],
        ['contextListJson', list],
        ['contextOptionsFn', () => ({ priority: 1 })],
      ] as const) {
        const result = validate({ workflow, [field]: value });
        expect(result).toEqual({ success: false, data: removedFieldsMessage(removed(field)) });
        if (result.success) throw new Error('unreachable');
        expect(result.data).not.toBe(CONTEXTS_REQUIRED);
        expect(result.data).toContain(`${field} (`);
      }
      expect(removedFieldsMessage(removed('getContextListFn'))).toContain('contexts (the same function');
    });

    it('fails an old field set beside contexts at the removed-field check', () => {
      expect(validate({ workflow, contexts: list, contextMatchFn: () => null })).toEqual({
        success: false,
        data: removedFieldsMessage(removed('contextMatchFn')),
      });
    });

    it('names an old field with an earlier removed field in one line', () => {
      expect(validate({ getContextListFn: () => list, workflow, steps: [] })).toEqual({
        success: false,
        data: removedFieldsMessage(removed('steps', 'getContextListFn')),
      });
    });

    it('leaves the old function fields out of the module path fields', () => {
      expect(MODULE_PATH_FIELDS).not.toContain('getContextListFn');
      expect(MODULE_PATH_FIELDS).not.toContain('contextMatchFn');
      expect(MODULE_PATH_FIELDS).not.toContain('contextOptionsFn');
      expect(MODULE_PATH_FIELDS).toContain('contexts');
    });
  });

  describe('agent', () => {
    const {
      AGENT_COMMAND_FILE_PATH,
      invalidAgentMessage,
    } = validateModule as unknown as {
      AGENT_COMMAND_FILE_PATH: string;
      invalidAgentMessage: (key: string) => string;
    };
    const mod = { command: () => null, createSession: async () => 'chat-1' };

    it('passes an agent with a tag, a module object or no command, and lumpVariables preset keys', () => {
      for (const config of [
        { workflow, contexts, agent: { command: 'claude-code', model: 'm', extraArgs: ['--a'], options: { permissions: {} } } },
        { workflow, contexts, agent: { command: mod } },
        { workflow, contexts, agent: { model: 'm' } },
        { workflow, contexts, agent: {} },
        { workflow, contexts, lumpVariables: { model: 'x', agentPermissions: { mode: 'plan' }, extraArgs: '--a', outputDetail: 1 } },
      ]) {
        expect(validate(config)).toEqual({ success: true, data: config });
      }
    });

    it('runs the agent checks after the removed-field check', () => {
      expect(validate({ workflow, contexts, steps: [], agent: { command: './agents/x.js' } })).toEqual({
        success: false,
        data: removedFieldsMessage(removed('steps')),
      });
    });

    describe('load checks (agent-config)', () => {
      it('lists command after the sourcing fields, replaced by agent: { command }', () => {
        const fields = REMOVED_IN_0_12.map(({ field }) => field);
        expect(fields.indexOf('command')).toBeGreaterThan(fields.indexOf('contextOptionsFn'));
        expect(removed('command')).toEqual([{ field: 'command', replacement: 'agent: { command }' }]);
      });

      it('fails a top-level command, a tag or a module, with the removed-fields line', () => {
        for (const command of ['claude', 'grok', mod]) {
          const result = validate({ workflow, contexts, command });
          expect(result).toEqual({ success: false, data: removedFieldsMessage(removed('command')) });
          if (result.success) throw new Error('unreachable');
          expect(result.data).toContain('command (agent: { command })');
        }
      });

      it('names command with another removed field in one line, even beside an agent', () => {
        expect(validate({ command: 'claude', agent: { command: 'claude' }, workflow, contexts, steps: [] })).toEqual({
          success: false,
          data: removedFieldsMessage(removed('steps', 'command')),
        });
      });

      it('fails a file path agent.command with AGENT_COMMAND_FILE_PATH', () => {
        expect(AGENT_COMMAND_FILE_PATH).toBe(
          'agent.command takes a preset tag or an imported command module, not a file path: '
          + 'import the module in config.ts and pass it, for example: '
          + "import * as myAgent from './agents/my-agent.ts'",
        );
        for (const command of ['./agents/x.js', './agents/x.ts', 'agents/x.js']) {
          expect(validate({ workflow, contexts, agent: { command } })).toEqual({
            success: false,
            data: AGENT_COMMAND_FILE_PATH,
          });
        }
      });

      it('words invalidAgentMessage with the key', () => {
        expect(invalidAgentMessage('model')).toBe('agent must be { command, model, extraArgs, options }: model is invalid');
      });

      it('fails any other bad agent shape with invalidAgentMessage naming the key', () => {
        for (const [agent, key] of [
          ['x', 'agent'],
          [null, 'agent'],
          [['claude'], 'agent'],
          [{ command: 3 }, 'command'],
          [{ command: '' }, 'command'],
          [{ command: () => null }, 'command'],
          [{ command: { createSession: async () => 'chat-1' } }, 'command'],
          [{ command: 'claude', model: 1 }, 'model'],
          [{ command: 'claude', extraArgs: '--a' }, 'extraArgs'],
          [{ command: 'claude', extraArgs: ['--a', 1] }, 'extraArgs'],
          [{ command: 'claude', options: [] }, 'options'],
          [{ command: 'claude', options: 'plan' }, 'options'],
        ] as const) {
          expect(validate({ workflow, contexts, agent }), JSON.stringify(agent) ?? String(agent)).toEqual({
            success: false,
            data: invalidAgentMessage(key),
          });
        }
      });
    });
  });

  describe('commitMessage', () => {
    it.skip('accepts a function commitMessage', () => {
      const commitMessage = () => 'feat: x';
      expect(validate({ workflow, contexts, commitMessage })).toEqual({
        success: true,
        data: { workflow, contexts, commitMessage },
      });
    });

    it.skip('rejects a string with the function message, not a 0.12 module-path error', () => {
      expect(MODULE_PATH_FIELDS).not.toContain('commitMessage');
      expect(validate({ workflow, contexts, commitMessage: 'feat: x' })).toEqual({
        success: false,
        data: 'commitMessage must be a function.',
      });
    });

    it.skip('rejects any other non-function value', () => {
      for (const commitMessage of [1, null, true, {}, ['feat: x']]) {
        expect(validate({ workflow, contexts, commitMessage }), JSON.stringify(commitMessage)).toEqual({
          success: false,
          data: 'commitMessage must be a function.',
        });
      }
    });
  });
});
