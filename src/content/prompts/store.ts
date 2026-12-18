import { DEFAULT_ACCOUNT_ID, normalizeAccountId, scopedStorageKey } from '../../shared/accountScope';
import { PROMPTS_KEY, Prompt, PromptsData } from '../../shared/prompts';
import { BackgroundRequestPayload, BackgroundResponse } from '../../shared/types';
import { runtimeSendMessage, webext } from '../../shared/webext';

export type { Prompt } from '../../shared/prompts';

class PromptStore {
  public onUsage?: () => void;
  private accountId: string = DEFAULT_ACCOUNT_ID;
  private cache: PromptsData | null = null;
  private listeners: Set<() => void> = new Set();

  private revision = 0;

  constructor() {
    webext.storage?.onChanged?.addListener((
      changes: { [key: string]: chrome.storage.StorageChange },
      area: string
    ) => {
      const key = scopedStorageKey(PROMPTS_KEY, this.accountId);
      if (area === 'local' && changes[key]) {
        this.revision += 1;
        this.cache = changes[key].newValue as PromptsData | null;
        this.notify();
      }
    });
  }

  public setAccountId(accountId: string): void {
    const normalized = normalizeAccountId(accountId);
    if (normalized === this.accountId) return;
    this.accountId = normalized;
    this.revision += 1;
    this.cache = null;
    this.notify();
  }

  public getAccountId(): string {
    return this.accountId;
  }

  public async refresh(): Promise<void> {
    const revision = this.revision;
    const response = await this.send({ type: 'getPrompts' });
    if (revision === this.revision && response.prompts) {
      this.cache = response.prompts;
      this.notify();
    }
  }

  private async send(message: BackgroundRequestPayload) {
    const response = await runtimeSendMessage<BackgroundResponse>({
      ...message,
      accountId: this.accountId
    });
    if (!response.ok) throw new Error(response.error);
    return response;
  }

  public getAll(): Prompt[] {
    if (!this.cache) return [];
    return Object.values(this.cache.prompts).sort((a, b) => {
      if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
      return b.updatedAt - a.updatedAt;
    });
  }

  public async save(prompt: Pick<Prompt, 'title' | 'content'> & { id?: string }): Promise<void> {
    await this.send({ type: 'savePrompt', prompt });
  }

  public async delete(id: string): Promise<void> {
    await this.send({ type: 'deletePrompt', id });
  }

  public async trackUsage(id: string): Promise<void> {
    await this.send({ type: 'trackPromptUsage', id });
    this.onUsage?.();
  }

  public subscribe(callback: () => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  private notify(): void {
    this.listeners.forEach((cb) => cb());
  }
}

export const promptStore = new PromptStore();
