import { FileMemoryStore } from "@future-agi/omega-core";

export interface Decision { id: string; text: string }

/** What a project's maintainers decided about earlier findings. Each project sees only its own decisions. */
export class Decisions {
  readonly #store: FileMemoryStore;
  readonly #project: string;

  constructor(file: string, project: string) {
    this.#store = new FileMemoryStore(file);
    this.#project = project;
  }

  async list(): Promise<Decision[]> {
    const records = await this.#store.list("workspace");
    return records.filter((record) => record.workspaceId === this.#project && record.tags.includes("decision")).map((record) => ({ id: record.id, text: String(record.content) }));
  }

  async add(text: string): Promise<void> {
    if ((await this.list()).some((decision) => decision.text === text)) return;
    await this.#store.put({ scope: "workspace", workspaceId: this.#project, content: text, tags: ["decision"], importance: 0.8 });
  }

  async forget(id: string): Promise<void> {
    await this.#store.delete(id);
  }
}
