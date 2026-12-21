import type { Context } from '@lumpcode/core';

import type { ChatHistory } from './ChatHistory';

export interface ContextRunHistoryJson {
  contextName: Context['name'];
  date: string;
  branchName: string;
  chatHistory: ChatHistory;
}
