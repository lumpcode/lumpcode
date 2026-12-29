import { ephemeralContextListFn } from 'lumpcode';

import { reportWorkflow } from '../../helpers/reportWorkflow';
import { ALL_UNITS_VALIDATE_COMMAND } from '../../helpers/validateCommands';
import { defineLump } from '../../templates/main';

function polisherReviewPrompt({ reportPath, skill }: { reportPath: string; skill: string }): string {
    return `You review a structural polish another agent just made, before the checks run. You did not write it: read it with fresh eyes.

1. Read @${skill}, AGENTS.md (and any memory files for the touched area), and the draft PR report at @${reportPath}.
2. Inspect the full working-tree change (\`git status\`, \`git diff HEAD\`, and every new file) and compare total production LOC and file count before vs after.
3. Look for concrete simplifications and regressions:
   - **Accidental state**: flags, timer sets, or coordination methods copied from the old code that can be deleted by simplifying the representation.
   - **Unnecessary files and boundary ceremony**: micro-files, single-caller exported types/factories, timing/guard wrappers split from their single caller, or files whose helpers are imported into \`main.ts\` only to be wired back into the same file. Prefer module-private helpers in the original file when it stays under ESLint's 300 effective-line cap.
   - **LOC bloat**: if production LOC grew significantly without adding behavior, collapse repeated parameter types, redundant JSDoc/comments, and pass-through wrappers.
   - **Behavior and health**: check for subtle behavioral changes or leaked resources/timers, and verify with \`npx fallow health\` and \`npx fallow dead-code\` that complexity did not regress and no unused exports or new cycles were introduced.
4. Apply every worthwhile simplification and fix in the working tree (do not rewrite what is already lean and clear, and do not commit). Run the touched package's tests and \`npm run lint\`.
5. Update @${reportPath} so its file list, before/after LOC, file count, complexity numbers, and checks match your final working tree.`;
}

export default defineLump({
    discoveryBranch: 'dev',
    maximumNumberOfConcurrentBranches: 2,
    verbose: true,
    keepHistory: true,
    agent: { extraArgs: ['--effort', 'high'] },
    contexts: ephemeralContextListFn(),
    workflow: reportWorkflow({
        lumpName: 'polisher',
        skill: '.agents/skills/polisher/SKILL.md',
        task: 'land the one cohesive structural polish it describes',
        commitType: 'refactor',
        reviewPrompt: polisherReviewPrompt,
        check: ALL_UNITS_VALIDATE_COMMAND,
        allowNoChange: true,
    }),
});
