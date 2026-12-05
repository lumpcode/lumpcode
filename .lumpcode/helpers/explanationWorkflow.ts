import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { LumpVariables, StepVariables, WorkflowFn } from '@lumpcode/core';
import { mustSucceed, requireArtifact, retryUntilGreen } from '@lumpcode/recipes';

export function explanationWorkflow<
    V extends LumpVariables = LumpVariables,
    SV extends StepVariables = StepVariables,
>(input: {
    skill: string;
    path: string;
    task: string;
    extraReading?: string[];
    check?: string;
    maxAttempts?: number;
}): WorkflowFn<V, SV> {
    const {
        skill,
        path: notePath,
        task,
        extraReading,
        check,
        maxAttempts = 2,
    } = input;

    return async ({ agent, shell, workspacePath }) => {
        const session = await agent.session();
        mustSucceed(await session.prompt(skillPrompt({
            skill,
            path: notePath,
            task,
            extraReading,
        })));

        const artifact = await requireArtifact({
            session,
            workspacePath,
            path: notePath,
        });
        if (!artifact.succeeded) {
            return { succeeded: false, message: `Missing ${notePath}.` };
        }

        let succeeded = true;
        if (check !== undefined) {
            const result = await retryUntilGreen({
                session,
                shell,
                check,
                maxAttempts,
                fixPrompt(failed) {
                    return fixPromptText({ skill, output: failed.output });
                },
            });
            succeeded = result.succeeded;
        }

        return {
            succeeded,
            message: await noteMessage({ workspacePath, notePath }),
        };
    };
}

function skillPrompt(input: {
    skill: string;
    path: string;
    task: string;
    extraReading?: string[];
}): string {
    const lines = [`Follow @${input.skill}`];
    const reading = readingLine(input.extraReading);
    if (reading !== undefined) {
        lines.push(reading);
    }
    lines.push(`Write the review note to @${input.path} and ${input.task}.`);
    return lines.join('\n');
}

function readingLine(files: string[] | undefined): string | undefined {
    if (files === undefined || files.length === 0) {
        return undefined;
    }
    const refs = files.map((file) => `@${file}`);
    if (refs.length === 1) {
        return `Read ${refs[0]} before you edit.`;
    }
    const last = refs[refs.length - 1];
    const rest = refs.slice(0, -1);
    const joined = rest.length === 1 ? rest[0] : rest.join(', ');
    return `Read ${joined} and ${last} before you edit.`;
}

function fixPromptText(input: { skill: string; output: string }): string {
    const shown = input.output.length === 0 ? '(no output)' : input.output;
    return [
        `The verification step failed. Stay inside @${input.skill} and fix the failure without widening the change.`,
        '',
        'Verification output:',
        '',
        shown,
    ].join('\n');
}

async function noteMessage(input: { workspacePath: string; notePath: string }): Promise<string> {
    const { workspacePath, notePath } = input;
    try {
        const text = (await readFile(path.join(workspacePath, notePath), 'utf8')).trim();
        if (text.length > 0) {
            return text;
        }
    } catch {
        // A missing or unreadable note still uses the fallback line.
    }
    return `See \`${notePath}\`.`;
}
