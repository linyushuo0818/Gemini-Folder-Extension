import { PROMPTS_KEY, Prompt, PromptDraftInput, PromptsData } from '../../shared/prompts';
import { BackgroundRequest, BackgroundResponse } from '../../shared/types';
import { runtimeSendMessage, webext } from '../../shared/webext';

export type { Prompt, PromptDraftInput } from '../../shared/prompts';

class PromptStore {
  public onUsage?: () => void;
  private cache: PromptsData | null = null;
  private listeners: Set<() => void> = new Set();

  private revision = 0;

  constructor() {
    webext?.storage?.onChanged?.addListener((
      changes: { [key: string]: chrome.storage.StorageChange },
      area: string
    ) => {
      if (area === 'local' && changes[PROMPTS_KEY]) {
        this.revision += 1;
        this.cache = changes[PROMPTS_KEY].newValue as PromptsData | null;
        this.notify();
      }
    });
  }

  public async refresh(): Promise<void> {
    const revision = this.revision;
    const response = await this.send({ type: 'getPrompts' });
    if (revision === this.revision && response.prompts) {
      this.cache = response.prompts;
      this.notify();
    }
  }

  private async send(message: BackgroundRequest) {
    const response = await runtimeSendMessage<BackgroundResponse>(message);
    if (!response.ok) throw new Error(response.error);
    return response;
  }

  public getAll(): Prompt[] {
    if (!this.cache) return [];
    return Object.values(this.cache.prompts).sort((a, b) => {
      if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
      const favDiff = Number(Boolean(b.isFavorite)) - Number(Boolean(a.isFavorite));
      if (favDiff !== 0) return favDiff;
      return b.updatedAt - a.updatedAt;
    });
  }

  public getCategories(): string[] {
    const set = new Set<string>();
    for (const p of this.getAll()) {
      if (p.category) set.add(p.category);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }

  public async save(prompt: PromptDraftInput): Promise<void> {
    await this.send({ type: 'savePrompt', prompt });
  }

  public async toggleFavorite(prompt: Prompt): Promise<void> {
    await this.save({
      id: prompt.id,
      title: prompt.title,
      content: prompt.content,
      category: prompt.category ?? '',
      tags: prompt.tags ?? [],
      shortcut: prompt.shortcut ?? '',
      isFavorite: !prompt.isFavorite
    });
  }

  public async duplicate(prompt: Prompt): Promise<void> {
    await this.save({
      title: `${prompt.title} (Copy)`,
      content: prompt.content,
      category: prompt.category,
      tags: prompt.tags,
      isFavorite: false
    });
  }

  public async importPrompts(prompts: PromptDraftInput[]): Promise<number> {
    const response = await this.send({ type: 'importPrompts', prompts });
    return response.importedCount ?? 0;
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
