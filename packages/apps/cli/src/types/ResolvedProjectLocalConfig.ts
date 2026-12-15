/**
 * `.lumpcode/project.json` merged with `.lumpcode/local.json`. A plain type, so the published `@lumpcode/cli-types`
 * typings carry no `zod` import; `ResolvedProjectLocalConfig.types.test.ts` keeps it equal to
 * `z.infer<typeof resolvedProjectLocalConfigSchema>`.
 */
export type ResolvedProjectLocalConfig = {
    projectName: string;
    mode: 'shared' | 'dedicated';
    workspaceStrategy: 'checkout' | 'worktree';
    disabled?: boolean | undefined;
    maxParallelRun?: number | undefined;
    maxDiscoveryWorktrees?: number | undefined;
    primaryBranch?: string | undefined;
    projectBaseBranch?: string | undefined;
    primaryBranches?: string[] | undefined;
    command?: string | undefined;
    maximumNumberOfConcurrentBranches?: number | undefined;
    keepHistory?: boolean | undefined;
    writeTranscripts?: boolean | undefined;
    refreshCommand?: string | undefined;
    envFiles?: string[] | undefined;
    verbose?: boolean | undefined;
    logRetention?:
        | {
              maxAgeDays: number;
          }
        | undefined;
};
