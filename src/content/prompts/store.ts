import { PROMPTS_KEY, Prompt, PromptsData } from '../../shared/prompts';
import { BackgroundRequest, BackgroundResponse } from '../../shared/types';
import { getWebext, runtimeSendMessage } from '../../shared/webext';

export type { Prompt } from '../../shared/prompts';

export interface StorageChangedEventLike {
  addListener(callback: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void): void;
  removeListener?(callback: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void): void;
}

export interface PromptStoreOptions {
  sendMessage?: (message: BackgroundRequest) => Promise<BackgroundResponse>;
  storageChanged?: StorageChangedEventLike | null;
}

export class PromptStore {
  public onUsage?: () => void;
  private cache: PromptsData | null = null;
  private listeners: Set<() => void> = new Set();
  private revision = 0;
  private readonly sendMessage: (message: BackgroundRequest) => Promise<BackgroundResponse>;
  private storageChanged: StorageChangedEventLike | null = null;
  private readonly onStorageChanged: (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string
  ) => void;
  private disposed = false;

  constructor(options: PromptStoreOptions = {}) {
    this.sendMessage = options.sendMessage ?? ((message) => runtimeSendMessage<BackgroundResponse>(message));
    this.onStorageChanged = (changes, area) => {
      if (this.disposed) return;
      if (area === 'local' && changes[PROMPTS_KEY]) {
        this.revision += 1;
        this.cache = changes[PROMPTS_KEY].newValue as PromptsData | null;
        this.notify();
      }
    };
    const target = options.storageChanged !== undefined
      ? options.storageChanged
      : getWebext()?.storage?.onChanged ?? null;
    if (target) {
      this.storageChanged = target;
      target.addListener(this.onStorageChanged);
    }
  }

  public async refresh(): Promise<void> {
    if (this.disposed) return;
    const revision = this.revision;
    const response = await this.send({ type: 'getPrompts' });
    if (!this.disposed && revision === this.revision && response.prompts) {
      this.cache = response.prompts;
      this.notify();
    }
  }

  private async send(message: BackgroundRequest) {
    const response = await this.sendMessage(message);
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

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.storageChanged?.removeListener?.(this.onStorageChanged);
    this.storageChanged = null;
    this.listeners.clear();
    this.cache = null;
    this.onUsage = undefined;
  }

  private notify(): void {
    this.listeners.forEach((cb) => cb());
  }
}

export function createPromptStore(options: PromptStoreOptions = {}): PromptStore {
  return new PromptStore(options);
}

export const promptStore = createPromptStore();
