import type { Logger } from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import type { SessionRecord } from '../sessionRegistry';

function describeRecord(record: SessionRecord): string {
    return `${record.lump} / ${record.context} / ${record.name ?? 'anonymous'} (${record.command} ${record.sessionId})`;
}

/**
 * Deletes the agent's data of each record (taken from the registry first) through its command
 * module's `deleteSession`. A module that cannot be loaded, has no `deleteSession`, or throws
 * gives one warning per record and no retry. Never throws.
 */
export async function deleteSessionData(input: {
    records: SessionRecord[];
    loadCommandModule: (record: SessionRecord) => Promise<AgentCommandModule | undefined>;
    logger: Logger;
}): Promise<{ deleted: SessionRecord[]; leftData: SessionRecord[] }> {
    const { records, loadCommandModule, logger } = input;
    const deleted: SessionRecord[] = [];
    const leftData: SessionRecord[] = [];
    for (const record of records) {
        let reason: string;
        try {
            const mod = await loadCommandModule(record);
            if (mod === undefined) {
                reason = 'its command module cannot be loaded';
            } else if (typeof mod.deleteSession !== 'function') {
                reason = 'its command module has no deleteSession';
            } else {
                await mod.deleteSession({ sessionId: record.sessionId, workspacePath: record.cwd });
                deleted.push(record);
                continue;
            }
        } catch (error) {
            reason = error instanceof Error ? error.message : String(error);
        }
        leftData.push(record);
        logger.warn(`Session ${describeRecord(record)}: agent data left (${reason}).`);
    }
    return { deleted, leftData };
}
