import { PROMPTS_KEY, Prompt, PromptsData, sortPrompts } from '../../shared/prompts';
import { BackgroundRequest, BackgroundResponse } from '../../shared/types';
import { getWebext, runtimeSendMessage } from '../../shared/webext';

export type { Prompt } from '../../shared/prompts';

export interface StorageChangedEventLike {
  addListener(callback: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void): void;
  removeListener?(callback: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void): void;
}

export type PromptAccountContext =
  | { status: 'resolving' }
  | { status: 'unavailable'; canReload: boolean }
  | { status: 'resolved'; email: string; scopeKey: string; promptsKey: string };

export interface PromptStoreOptions {
  sendMessage?: (message: BackgroundRequest) => Promise<BackgroundResponse>;
  storageChanged?: StorageChangedEventLike | null;
  accountContext?: PromptAccountContext;
  onRetryAccount?: () => void;
  onReloadPage?: () => void;
}

const UNCONFIRMED_ACCOUNT_ERROR = 'Google account could not be confirmed.';

export class PromptStore {
  public onUsage?: () => void;
  private cache: PromptsData | null = null;
  private loadedForScopeKey: string | null = null;
  private listeners: Set<() => void> = new Set();
  private contextGeneration = 0;
  private refreshSeq = 0;
  private accountContext: PromptAccountContext;
  private readonly onRetryAccountCallback?: () => void;
  private readonly onReloadPageCallback?: () => void;
  private readonly sendMessage: (message: BackgroundRequest) => Promise<BackgroundResponse>;
  private storageChanged: StorageChangedEventLike | null = null;
  private readonly onStorageChanged: (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string
  ) => void;
  private disposed = false;

  constructor(options: PromptStoreOptions = {}) {
    this.sendMessage = options.sendMessage ?? ((message) => runtimeSendMessage<BackgroundResponse>(message));
    this.accountContext = options.accountContext ?? { status: 'resolving' };
    this.onRetryAccountCallback = options.onRetryAccount;
    this.onReloadPageCallback = options.onReloadPage;
    this.onStorageChanged = (changes, area) => {
      if (this.disposed || area !== 'local') return;
      if (this.accountContext.status !== 'resolved') return;
      const targetKey = this.accountContext.promptsKey || PROMPTS_KEY;
      if (changes[targetKey]) {
        this.refreshSeq += 1;
        this.cache = changes[targetKey].newValue as PromptsData | null;
        this.loadedForScopeKey = this.accountContext.scopeKey;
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

  public getAccountContext(): Readonly<PromptAccountContext> {
    return this.accountContext;
  }

  public isLoadedForCurrentScope(): boolean {
    return (
      this.accountContext.status === 'resolved' &&
      this.loadedForScopeKey === this.accountContext.scopeKey
    );
  }

  public retryAccount(): void {
    this.onRetryAccountCallback?.();
  }

  public reloadPage(): void {
    this.onReloadPageCallback?.();
  }

  public setAccountContext(next: PromptAccountContext): void {
    if (this.disposed) return;
    const prev = this.accountContext;
    const sameContext =
      prev.status === next.status &&
      (prev.status === 'resolving' ||
        (prev.status === 'unavailable' && next.status === 'unavailable' && prev.canReload === next.canReload) ||
        (prev.status === 'resolved' &&
          next.status === 'resolved' &&
          prev.email === next.email &&
          prev.scopeKey === next.scopeKey &&
          prev.promptsKey === next.promptsKey));
    if (sameContext) return;

    const scopeChanged =
      prev.status !== 'resolved' ||
      next.status !== 'resolved' ||
      prev.scopeKey !== next.scopeKey;

    this.accountContext = next;
    if (scopeChanged) {
      this.contextGeneration += 1;
      this.refreshSeq += 1;
      this.cache = null;
      this.loadedForScopeKey = null;
    }
    this.notify();
  }

  public async refresh(): Promise<void> {
    if (this.disposed) return;
    if (this.accountContext.status !== 'resolved') return;
    const reqGen = this.contextGeneration;
    const reqSeq = ++this.refreshSeq;
    const { email, scopeKey } = this.accountContext;
    const isStale = () =>
      this.disposed ||
      reqGen !== this.contextGeneration ||
      reqSeq !== this.refreshSeq ||
      this.accountContext.status !== 'resolved' ||
      this.accountContext.scopeKey !== scopeKey;
    let response: BackgroundResponse;
    try {
      response = await this.send({ type: 'getPrompts', detectedEmail: email });
    } catch (error) {
      // 丢弃账号切换、切回或更新刷新到达前的过期失败响应，避免污染当前界面。
      if (isStale()) return;
      throw error;
    }
    // 丢弃账号切换、重复刷新或更新的 storage.onChanged 到达前的过期响应。
    if (isStale()) {
      return;
    }
    if (response.prompts) {
      this.cache = response.prompts;
      this.loadedForScopeKey = scopeKey;
      this.notify();
    }
  }

  private requireResolvedEmail(): string {
    if (this.accountContext.status !== 'resolved') {
      throw new Error(UNCONFIRMED_ACCOUNT_ERROR);
    }
    return this.accountContext.email;
  }

  private async send(message: BackgroundRequest) {
    const response = await this.sendMessage(message);
    if (!response.ok) throw new Error(response.error);
    return response;
  }

  public getAll(): Prompt[] {
    if (this.accountContext.status !== 'resolved' || !this.cache) return [];
    return sortPrompts(Object.values(this.cache.prompts));
  }

  public async save(prompt: Pick<Prompt, 'title' | 'content'> & { id?: string }): Promise<void> {
    const detectedEmail = this.requireResolvedEmail();
    await this.send({ type: 'savePrompt', detectedEmail, prompt });
  }

  public async setPinned(id: string, isPinned: boolean): Promise<void> {
    const detectedEmail = this.requireResolvedEmail();
    await this.send({ type: 'setPromptPinned', detectedEmail, id, isPinned });
  }

  public async reorder(orderedIds: string[], pinnedGroup: boolean): Promise<void> {
    const detectedEmail = this.requireResolvedEmail();
    await this.send({ type: 'reorderPrompts', detectedEmail, orderedIds, pinnedGroup });
  }

  public async delete(id: string): Promise<void> {
    const detectedEmail = this.requireResolvedEmail();
    await this.send({ type: 'deletePrompt', detectedEmail, id });
  }

  public async trackUsage(id: string): Promise<void> {
    const detectedEmail = this.requireResolvedEmail();
    await this.send({ type: 'trackPromptUsage', detectedEmail, id });
    this.onUsage?.();
  }

  public subscribe(callback: () => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.contextGeneration += 1;
    this.refreshSeq += 1;
    this.storageChanged?.removeListener?.(this.onStorageChanged);
    this.storageChanged = null;
    this.listeners.clear();
    this.cache = null;
    this.loadedForScopeKey = null;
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
