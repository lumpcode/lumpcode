import { BOOTSTRAP_PROMPT } from './bootstrapPrompt.js';
import { execFileIgnoreStdin } from './execFileIgnoreStdin.js';
import { parseAntigravityConversationId } from './parseAntigravityConversationId.js';

export async function createAntigravitySession({ model, workspacePath } = {}) {
    const args = [
        '-p',
        BOOTSTRAP_PROMPT,
        '--output-format',
        'json',
        '--disable-slash-commands',
    ];
    if (typeof model === 'string' && model.length > 0) {
        args.push('--model', model);
    }

    const execOptions = {
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
        ...(typeof workspacePath === 'string' && workspacePath.length > 0 ? { cwd: workspacePath } : {}),
    };

    try {
        const { stdout, stderr } = await execFileIgnoreStdin('agy', args, execOptions);
        const conversationId = parseAntigravityConversationId(stdout) ?? parseAntigravityConversationId(stderr);
        if (!conversationId) {
            throw new Error('Failed to create Antigravity session: no conversation_id returned');
        }
        return conversationId;
    } catch (error) {
        if (error?.message?.startsWith('Failed to create Antigravity session:')) throw error;
        const conversationId = parseAntigravityConversationId(error?.stdout) ?? parseAntigravityConversationId(error?.stderr);
        if (conversationId) return conversationId;
        throw new Error(`Failed to create Antigravity session: ${error}`);
    }
}
