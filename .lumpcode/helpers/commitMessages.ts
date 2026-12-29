import type { Context, LumpCommitMessageFnInput, LumpVariables } from 'lumpcode';

const CONVENTIONAL_PREFIX_RE = /^(feat|fix|refactor|docs|test|chore|perf|ci|build|style|sp)(\([^)]+\))?!?: /i;
const SCOPED_HEADLINE_RE = /^([^:(),;!?]{1,30}):\s+(.+)$/;
const STAGE_SUFFIX_RE = /_(req|testPlan|testImpl)$/;
const FALLBACK_REPORT_MESSAGE = 'No PR report content provided.';
const MAX_SUBJECT_LENGTH = 72;

function lowerLead(text: string): string {
    return text.replace(/^[A-Z](?=[a-z]| )/, (ch) => ch.toLowerCase());
}

function truncateSubject(subject: string, maxLength = MAX_SUBJECT_LENGTH): string {
    if (subject.length <= maxLength) {
        return subject;
    }
    const prefixEnd = subject.indexOf(': ');
    const minKeep = prefixEnd >= 0 ? prefixEnd + 2 : 0;
    const head = subject.slice(0, maxLength);

    const clauseMatches = [...head.matchAll(/,\s+|;\s+|\s+—\s+|\s+-\s+/g)];
    for (let i = clauseMatches.length - 1; i >= 0; i -= 1) {
        const idx = clauseMatches[i]!.index;
        if (idx !== undefined && idx >= minKeep + 20) {
            return head.slice(0, idx).trimEnd();
        }
    }

    const clipped = subject.slice(0, maxLength - 1);
    const lastSpace = clipped.lastIndexOf(' ');
    const cut = lastSpace > minKeep ? clipped.slice(0, lastSpace) : clipped;
    return `${cut.replace(/[,;:\s—-]+$/, '')}…`;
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

/** Formats a concise Conventional Commit subject from a PR report's headline. */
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
        return truncateSubject(headline);
    }
    const scoped = SCOPED_HEADLINE_RE.exec(headline);
    if (scoped !== null) {
        const rawScope = scoped[1]!.trim();
        const rawSummary = scoped[2]!.trim();
        if (rawScope.length > 0 && !rawScope.includes('. ') && rawSummary.length > 0) {
            return truncateSubject(`${input.commitType}(${lowerLead(rawScope)}): ${lowerLead(rawSummary)}`);
        }
    }
    return truncateSubject(`${input.commitType}: ${lowerLead(headline)}`);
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
                return `sp(req): specify ${subject}`;
            case 'testPlan':
                return `sp(test): plan tests for ${subject}`;
            case 'testImpl':
                return `test: add tests for ${subject}`;
            case 'completion':
                return `chore(backlog): complete ${subject}`;
            default:
                return `${implPrefix}: ${subject}`;
        }
    };
}
