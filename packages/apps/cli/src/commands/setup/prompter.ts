import * as readline from 'node:readline/promises';

import { GLOBAL_GROUP_RELATIVE_PATH } from '../../utils/scaffoldLumpcodeProject';

export type SetupPrompter = {
  confirm(input: { message: string; defaultValue: boolean }): Promise<boolean>;
  select(input: { message: string; choices: { value: string; label: string }[] }): Promise<string>;
  input(input: { message: string; defaultValue?: string }): Promise<string>;
  pause(input: { message: string }): Promise<void>;
};

export const WORKER_URL = 'https://www.lumpcode.com/docs/start/worker';
export const WORKER_NEXT_STEP = 'Next: leave a worker running on a clone you never edit.';
export const GLOBAL_GROUP_NOTE = `Group: ${GLOBAL_GROUP_RELATIVE_PATH} runs every lump every 5 minutes on a worker. Commit and push it (setup offers to) for a worker to see it.`;
export const AGENTS_DOCS_URL = 'https://www.lumpcode.com/docs/author/agents';
export const CONFIG_FILE_NAMES = ['config.js', 'config.ts'] as const;
export type ConfigFormat = 'js' | 'ts';
export const AGENT_PRESETS = [
  { bin: 'grok', tag: 'grok', label: 'Grok Build' },
  { bin: 'copilot', tag: 'copilot', label: 'GitHub Copilot' },
  { bin: 'claude', tag: 'claude-code', label: 'Claude Code' },
  { bin: 'opencode', tag: 'opencode', label: 'OpenCode' },
  { bin: 'codex', tag: 'codex', label: 'Codex' },
  { bin: 'agy', tag: 'antigravity', label: 'Antigravity' },
  { bin: 'dsh', tag: 'deepseek-harness', label: 'DeepSeek Harness' },
] as const;

export function noteWorkerNextStep(note: (line: string) => void): void {
  note('');
  note(WORKER_NEXT_STEP);
  note('There, `lumpcode start` runs the groups committed in .lumpcode/groups/; `lumpcode worker-status` shows them.');
  note(WORKER_URL);
  note('');
}

export function createDefaultPrompter(): SetupPrompter {
  async function question(prompt: string): Promise<string> {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(prompt);
    } finally {
      rl.close();
    }
  }
  return {
    async confirm({ message, defaultValue }) {
      const hint = defaultValue ? 'Y/n' : 'y/N';
      const raw = (await question(`${message} (${hint}) `)).trim().toLowerCase();
      if (raw === '') return defaultValue;
      if (raw === 'y' || raw === 'yes') return true;
      if (raw === 'n' || raw === 'no') return false;
      return defaultValue;
    },
    async select({ message, choices }) {
      const body = [message, ...choices.map((choice, index) => `  ${index + 1}. ${choice.label}`)].join('\n');
      const raw = (await question(`${body}\n[1] `)).trim();
      if (raw === '') return choices[0]!.value;
      const asNum = Number(raw);
      if (Number.isInteger(asNum) && asNum >= 1 && asNum <= choices.length) {
        return choices[asNum - 1]!.value;
      }
      const match = choices.find((choice) => choice.value === raw || choice.label === raw);
      return match?.value ?? choices[0]!.value;
    },
    async input({ message, defaultValue }) {
      const hint = defaultValue ? ` (${defaultValue})` : '';
      const raw = (await question(`${message}${hint} `)).trim();
      return raw === '' ? (defaultValue ?? '') : raw;
    },
    async pause({ message }) {
      await question(`${message} `);
    },
  };
}
