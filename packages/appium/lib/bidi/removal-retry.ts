import {overlap} from './subscription-helpers.js';

// Each event may have been restored by multiple subscriptions. A module can also be missing
// individual members that were subsequently removed by name.
type Sources = Map<string | undefined, Set<string>>;

interface RemovalGroup {
  events: string[];
  contexts: string[];
  missing: string[];
}

/** Tracks what a failed by-name removal still needs to remove upstream. */
export class RemovalRetry {
  private readonly contexts: Map<string, Map<string, Sources>>;

  constructor(
    readonly channel: string | undefined,
    private readonly events: string[],
    contexts: string[],
  ) {
    this.contexts = new Map(contexts.map((context) => [context, new Map()]));
  }

  /** Record coverage added after the original upstream unsubscribe succeeded. */
  restore(names: string[], contexts: string[], id?: string): void {
    for (const context of contexts) {
      const events = this.contexts.get(context);
      if (!events) {
        continue;
      }
      for (const name of names) {
        for (const original of this.events) {
          if (!overlap(name, original)) {
            continue;
          }
          const event = name.includes('.') ? name : original;
          const sources = events.get(event) ?? new Map<string | undefined, Set<string>>();
          sources.set(id, new Set());
          events.set(event, sources);
        }
      }
    }
  }

  /** Forget coverage removed from all subscriptions in the affected contexts. */
  removeNames(names: string[], contexts: string[]): void {
    for (const context of contexts) {
      const events = this.contexts.get(context);
      if (!events) {
        continue;
      }
      for (const [event, sources] of events) {
        for (const name of names) {
          if (name === event || name === event.split('.')[0]) {
            events.delete(event);
          } else if (event === name.split('.')[0]) {
            for (const missing of sources.values()) {
              missing.add(name);
            }
          }
        }
      }
    }
  }

  /** Forget only the subscriptions removed by ID, preserving overlapping subscriptions. */
  removeIds(ids: string[]): void {
    for (const events of this.contexts.values()) {
      for (const [name, sources] of events) {
        for (const id of ids) {
          sources.delete(id);
        }
        if (!sources.size) {
          events.delete(name);
        }
      }
    }
  }

  /** Group contexts that need the same removal and the same partial modules completed. */
  *groups(contexts: Iterable<string> = this.contexts.keys()): Generator<RemovalGroup> {
    const groups = new Map<string, RemovalGroup>();
    for (const context of contexts) {
      const events = this.contexts.get(context);
      if (!events?.size) {
        continue;
      }
      const names = [...events.keys()].sort();
      const missing = new Set<string>();
      for (const sources of events.values()) {
        const sets = [...sources.values()];
        for (const member of sets[0]) {
          if (!events.has(member) && sets.every((set) => set.has(member))) {
            missing.add(member);
          }
        }
      }
      const members = [...missing].sort();
      const key = JSON.stringify([names, members]);
      const group = groups.get(key) ?? {events: names, contexts: [], missing: members};
      group.contexts.push(context);
      groups.set(key, group);
    }
    let first = true;
    for (const group of groups.values()) {
      if (first) {
        first = false;
        yield group;
      } else {
        // Earlier groups awaited upstream responses. Recheck the remaining contexts immediately before sending.
        yield* this.groups(group.contexts);
      }
    }
  }
}
