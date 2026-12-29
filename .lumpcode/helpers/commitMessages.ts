import type { Context, LumpCommitMessageFnInput, LumpVariables } from 'lumpcode';

const CONVENTIONAL_PREFIX_RE = /^(feat|fix|refactor|docs|test|chore|perf|ci|build|style)(\([^)]+\))?!?: /i;
const STAGE_SUFFIX_RE = /_(req|testPlan|testImpl)$/;
const FALLBACK_REPORT_MESSAGE = 'No PR report content provided.';

function lowerLead(text: string): string {
    return text.replace(/^[A-Z](?=[a-z]| )/, (ch) => ch.toLowerCase());
}

/** Extracts the first markdown heading (or first non-empty line) from a PR report body. */
export function extractReportHeadline(report: string): string | undefined {
    const lines = report.split(/\r?\n/);
    const heading = lines.find((line) => /^#+\s+\S/.test(line));
    const raw = heading !== undefined
        ? heading.replace(/^#+\s+/, '').trim()
        : lines.find((line) => line.trim().length > 0)?.trim();
    if (!raw || raw === FALLBACK_REPORT_MESSAGE) {
        return undefined;
    }
    return raw.replace(/\.+$/, '').trim() || undefined;
}

/** Formats a Conventional Commit subject from a PR report's headline. */
export function formatReportCommitMessage(input: {
    commitType: string;
    report: string;
    fallbackSubject: string;
}): string {
    const headline = extractReportHeadline(input.report);
    if (headline === undefined) {
        return `${input.commitType}: ${input.fallbackSubject}`;
    }
    if (CONVENTIONAL_PREFIX_RE.test(headline)) {
        return headline;
    }
    return `${input.commitType}: ${lowerLead(headline)}`;
}

function backlogSubjectName(context: Context): string {
    const fromContext = context.name.replace(STAGE_SUFFIX_RE, '').trim();
    if (fromContext.length > 0) {
        return fromContext;
    }
    const fromVar = context.variables.TASK_NAME;
    return typeof fromVar === 'string' && fromVar.trim().length > 0 ? fromVar.trim() : context.name;
}

/**
 * Conventional Commit subject for backlog-style lumps (`backlog`, `bugfixes`, `qol`, `docs`,
 * `abstractionImplementer`). Uses `BACKLOG_STAGE` and the item's context name.
 */
export function backlogCommitMessage<V extends LumpVariables = LumpVariables>(
    implPrefix: string,
): (input: LumpCommitMessageFnInput<V>) => string {
    return ({ context }) => {
        const subject = backlogSubjectName(context);
        const stage = typeof context.variables.BACKLOG_STAGE === 'string'
            ? context.variables.BACKLOG_STAGE
            : '';
        switch (stage) {
            case 'req':
                return `docs(spec): specify ${subject}`;
            case 'testPlan':
                return `docs(test): plan tests for ${subject}`;
            case 'testImpl':
                return `test: add tests for ${subject}`;
            case 'completion':
                return `chore(backlog): complete ${subject}`;
            default:
                return `${implPrefix}: ${subject}`;
        }
    };
}
