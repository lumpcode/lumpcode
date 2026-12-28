import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { type CodeBasePath, type Context, sourceContexts } from '@lumpcode/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { execGit } from '../execGit';
import { initLocalGitRepo } from '../initLocalGitRepo';
import { fromPathTemplate } from './main';

/** A `ContextsInput` whose `files()` returns the given paths. */
function contextsInput(paths: CodeBasePath[], lumpVariables: Record<string, unknown> = {}) {
  return {
    projectRoot: '/not-read',
    discoveryBranch: 'main',
    lumpVariables,
    trigger: 'run' as const,
    files: async () => paths,
  };
}

type TemplateCase = {
  template: Record<string, string>;
  paths: CodeBasePath[];
  expectedOutput: Context[];
};

const componentFolderTemplate = {
  FOLDER: 'src/components/{COMPONENT_NAME}/',
  INDEX: 'src/components/{COMPONENT_NAME}/index.ts',
};

const componentFolderPaths: CodeBasePath[] = [
  { isDir: true, path: 'src/components' },
  { isDir: true, path: 'src/components/button' },
  { isDir: false, path: 'src/components/button/index.ts' },
  { isDir: true, path: 'src/components/form' },
  { isDir: false, path: 'src/components/form/index.ts' },
  { isDir: false, path: 'src/components/form/index.ts' },
  { isDir: false, path: 'src/somethingElse/index.ts' },
  { isDir: false, path: 'src/anotherThing/index.ts' },
];

const componentFolderContexts: Context[] = [
  {
    name: 'button',
    variables: {
      FOLDER: 'src/components/button/',
      INDEX: 'src/components/button/index.ts',
    },
  },
  {
    name: 'form',
    variables: {
      FOLDER: 'src/components/form/',
      INDEX: 'src/components/form/index.ts',
    },
  },
];

const cases: TemplateCase[] = [
  {
    template: componentFolderTemplate,
    paths: componentFolderPaths,
    expectedOutput: componentFolderContexts,
  },
  {
    template: {
      FOLDER: 'src/components/{COMPONENT_NAME}/',
      INDEX: 'src/components/{COMPONENT_NAME}/index.ts',
      COMPONENT: 'src/components/{COMPONENT_NAME}/$pascalCase{COMPONENT_NAME}.tsx',
    },
    paths: [
      { isDir: true, path: 'src/components' },
      { isDir: true, path: 'src/components/button' },
      { isDir: false, path: 'src/components/button/index.ts' },
      { isDir: false, path: 'src/components/button/Button.tsx' },
      { isDir: true, path: 'src/components/importantForm' },
      { isDir: false, path: 'src/components/importantForm/index.ts' },
      { isDir: false, path: 'src/components/importantForm/ImportantForm.tsx' },
      { isDir: false, path: 'src/somethingElse/index.ts' },
      { isDir: false, path: 'src/anotherThing/index.ts' },
    ],
    expectedOutput: [
      {
        name: 'button',
        variables: {
          FOLDER: 'src/components/button/',
          INDEX: 'src/components/button/index.ts',
          COMPONENT: 'src/components/button/Button.tsx',
        },
      },
      {
        name: 'importantForm',
        variables: {
          FOLDER: 'src/components/importantForm/',
          INDEX: 'src/components/importantForm/index.ts',
          COMPONENT: 'src/components/importantForm/ImportantForm.tsx',
        },
      },
    ],
  },
  {
    template: { MAIN: '{FILE_NAME}.ts' },
    paths: [
      { isDir: true, path: 'src/components' },
      { isDir: true, path: 'src/components/button' },
      { isDir: false, path: 'src/components/button/index.ts' },
      { isDir: false, path: 'src/components/button/Button.ts' },
      { isDir: true, path: 'src/components/importantForm' },
      { isDir: false, path: 'src/components/importantForm/index.ts' },
      { isDir: false, path: 'src/components/importantForm/ImportantForm.ts' },
      { isDir: false, path: 'src/somethingElse/index.ts' },
      { isDir: false, path: 'src/anotherThing/index.ts' },
    ],
    expectedOutput: [
      { name: 'src-anotherThing-index', variables: { MAIN: 'src/anotherThing/index.ts' } },
      { name: 'src-components-button-Button', variables: { MAIN: 'src/components/button/Button.ts' } },
      { name: 'src-components-button-index', variables: { MAIN: 'src/components/button/index.ts' } },
      {
        name: 'src-components-importantForm-ImportantForm',
        variables: { MAIN: 'src/components/importantForm/ImportantForm.ts' },
      },
      { name: 'src-components-importantForm-index', variables: { MAIN: 'src/components/importantForm/index.ts' } },
      { name: 'src-somethingElse-index', variables: { MAIN: 'src/somethingElse/index.ts' } },
    ],
  },
];

const componentAndTestTemplate = {
  COMPONENT: 'src/components/{NAME}/index.tsx',
  TEST: 'src/components/{NAME}/index.test.tsx',
};

const componentAndTestPaths: CodeBasePath[] = [
  { isDir: false, path: 'src/components/UserCard/index.tsx' },
  { isDir: false, path: 'src/components/UserCard/index.test.tsx' },
  { isDir: false, path: 'src/components/DataTable/index.tsx' },
];

const userCardContext: Context = {
  name: 'UserCard',
  variables: {
    COMPONENT: 'src/components/UserCard/index.tsx',
    TEST: 'src/components/UserCard/index.test.tsx',
  },
};

describe('fromPathTemplate', () => {
  it('matches every template case, from the paths files() returns', async () => {
    for (const { template, paths, expectedOutput } of cases) {
      expect(await fromPathTemplate(template)(contextsInput(paths))).toEqual(expectedOutput);
    }
  });

  it('matches templates whose paths start with ./ against scanner paths without ./', async () => {
    const contexts = fromPathTemplate({
      FOLDER: './src/components/{COMPONENT_NAME}/',
      INDEX: './src/components/{COMPONENT_NAME}/index.ts',
    });

    const out = await contexts(
      contextsInput([
        { isDir: true, path: 'src/components' },
        { isDir: true, path: 'src/components/button' },
        { isDir: false, path: 'src/components/button/index.ts' },
        { isDir: true, path: 'src/components/form' },
        { isDir: false, path: 'src/components/form/index.ts' },
        { isDir: false, path: 'src/somethingElse/index.ts' },
      ]),
    );

    expect(out).toEqual(componentFolderContexts);
  });

  it('still expands {NAME}.md via the placeholder matcher', async () => {
    const out = await fromPathTemplate({ NAME: '{NAME}.md' })(
      contextsInput([{ isDir: false, path: 'README.md' }]),
    );

    expect(out).toEqual([{ name: 'README', variables: { NAME: 'README.md' } }]);
  });

  it('orders contexts by name, whatever order files() lists their paths in', async () => {
    const out = await fromPathTemplate({ FILE: 'src/{NAME}.ts' })(
      contextsInput([
        { isDir: false, path: 'src/Zeta.ts' },
        { isDir: false, path: 'src/gamma.ts' },
        { isDir: false, path: 'src/beta.ts' },
        { isDir: false, path: 'src/alpha.ts' },
      ]),
    );

    expect(out.map((context) => context.name)).toEqual(['alpha', 'beta', 'gamma', 'Zeta']);
  });

  it('matches a repeated placeholder only where every occurrence captures the same text', async () => {
    const out = await fromPathTemplate({ COMPONENT: 'src/app/{NAME}/{NAME}.component.ts' })(
      contextsInput([
        { isDir: false, path: 'src/app/bar/bar.component.ts' },
        { isDir: false, path: 'src/app/foo/bar.component.ts' },
        { isDir: false, path: 'src/app/foo/foo.component.ts' },
      ]),
    );

    expect(out).toEqual([
      { name: 'bar', variables: { COMPONENT: 'src/app/bar/bar.component.ts' } },
      { name: 'foo', variables: { COMPONENT: 'src/app/foo/foo.component.ts' } },
    ]);
  });

  it('joins keys whose paths list the same captures in a different order into one context', async () => {
    const out = await fromPathTemplate({
      SOURCE: 'src/{FEATURE}/{NAME}.ts',
      TEST: 'test/{NAME}.{FEATURE}.test.ts',
    })(
      contextsInput([
        { isDir: false, path: 'src/auth/login.ts' },
        { isDir: false, path: 'test/login.auth.test.ts' },
      ]),
    );

    expect(out).toEqual([
      { name: 'auth-login', variables: { SOURCE: 'src/auth/login.ts', TEST: 'test/login.auth.test.ts' } },
    ]);
  });

  it('emits no context for a no-placeholder template value', async () => {
    const out = await fromPathTemplate({ FILE: 'README.md' })(
      contextsInput([{ isDir: false, path: 'README.md' }]),
    );

    expect(out).toEqual([]);
  });

  it('emits a context only when every placeholder key matched', async () => {
    const out = await fromPathTemplate(componentAndTestTemplate)(contextsInput(componentAndTestPaths));

    expect(out).toEqual([userCardContext]);
  });

  it('sets options from options(context)', async () => {
    const contexts = fromPathTemplate(componentFolderTemplate, {
      options: ({ name }) =>
        name === 'button' ? { priority: 1 } : { priority: 0, dependsOnContexts: ['button'] },
    });

    const out = await contexts(contextsInput(componentFolderPaths));

    expect(out).toEqual([
      { ...componentFolderContexts[0], options: { priority: 1 } },
      { ...componentFolderContexts[1], options: { priority: 0, dependsOnContexts: ['button'] } },
    ]);
  });

  it('keeps no options when options(context) returns null or undefined, and awaits a promise', async () => {
    const contexts = fromPathTemplate(componentFolderTemplate, {
      options: async ({ name }) => (name === 'button' ? null : undefined),
    });

    const out = await contexts(contextsInput(componentFolderPaths));

    expect(out).toEqual(componentFolderContexts);
    expect(out.every((context) => !('options' in context))).toBe(true);
  });

  it('does not call options for a context missing a placeholder key', async () => {
    const options = vi.fn(() => undefined);
    const contexts = fromPathTemplate(componentAndTestTemplate, { options });

    const out = await contexts(contextsInput(componentAndTestPaths));

    expect(out).toEqual([userCardContext]);
    expect(options).toHaveBeenCalledTimes(1);
    expect(options).toHaveBeenCalledWith({
      name: 'UserCard',
      variables: userCardContext.variables,
    });
  });

  describe('on a real repo, through sourceContexts', () => {
    let projectRoot: string | undefined;

    afterEach(() => {
      if (projectRoot) fs.rmSync(projectRoot, { recursive: true, force: true });
      projectRoot = undefined;
    });

    it("walks the tree's files: tracked and untracked, ignored files and directories left out", async () => {
      projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'from-path-template-'));
      initLocalGitRepo({ cwd: projectRoot });
      for (const file of ['src/components/button/index.ts', 'src/components/form/index.ts', 'src/other.ts']) {
        fs.mkdirSync(path.join(projectRoot, path.dirname(file)), { recursive: true });
        fs.writeFileSync(path.join(projectRoot, file), 'export {};\n');
      }
      fs.mkdirSync(path.join(projectRoot, 'src/components/ignored'), { recursive: true });
      fs.writeFileSync(path.join(projectRoot, 'src/components/ignored/index.ts'), 'export {};\n');
      fs.writeFileSync(path.join(projectRoot, '.gitignore'), 'src/components/ignored/\n');
      execGit('add src/components/button .gitignore', projectRoot);
      execGit('commit -m "button"', projectRoot);

      const result = await sourceContexts({
        contexts: fromPathTemplate(componentFolderTemplate),
        projectRoot,
        discoveryBranch: 'main',
        lumpVariables: {},
        trigger: 'run',
      });

      expect(result).toEqual({ success: true, data: componentFolderContexts });
    });

    it('names a capture holding / or . with - instead, so src/{NAME}.ts sources a nested or dotted file', async () => {
      projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'from-path-template-'));
      initLocalGitRepo({ cwd: projectRoot });
      for (const file of ['src/api.ts', 'src/api.test.ts', 'src/utils/date.ts']) {
        fs.mkdirSync(path.join(projectRoot, path.dirname(file)), { recursive: true });
        fs.writeFileSync(path.join(projectRoot, file), 'export {};\n');
      }

      const result = await sourceContexts({
        contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' }),
        projectRoot,
        discoveryBranch: 'main',
        lumpVariables: {},
        trigger: 'run',
      });

      expect(result).toEqual({
        success: true,
        data: [
          { name: 'api', variables: { FILE: 'src/api.ts' } },
          { name: 'api-test', variables: { FILE: 'src/api.test.ts' } },
          { name: 'utils-date', variables: { FILE: 'src/utils/date.ts' } },
        ],
      });
    });
  });
});
