/**
 * InMemoryChannelBus — in-process inter-agent message bus.
 *
 * Routes typed messages between agents and maintains conversation
 * history. This is what enables the back-and-forth dialogue that
 * was previously done manually (e.g. Claude proposing a plan,
 * Codex reviewing it, Claude revising).
 */

import type {
  Channel,
  ChannelBus,
  ChannelMessage,
  ChannelMessageType,
} from "@kumbaya/contracts";

/** Internal channel type with mutable messages array */
type MutableChannel = Omit<Channel, "messages"> & { messages: ChannelMessage[] };

export class InMemoryChannelBus implements ChannelBus {
  private channels = new Map<string, MutableChannel>();
  private subscribers = new Map<string, Set<(msg: ChannelMessage) => void>>();
  private nextId = 1;

  async send(
    msg: Omit<ChannelMessage, "id" | "timestamp">,
  ): Promise<ChannelMessage> {
    const full: ChannelMessage = {
      ...msg,
      id: `msg-${this.nextId++}`,
      timestamp: Date.now(),
    };

    // Ensure channel exists
    const channel = this.getOrCreateChannel(
      msg.channelId,
      msg.fromAgent,
      msg.toAgent,
    );
    channel.messages.push(full);

    // Notify subscribers
    this.notifySubscribers(msg.toAgent, full);
    // Also notify sender's subscribers (for UI updates)
    this.notifySubscribers(msg.fromAgent, full);

    return full;
  }

  async broadcast(
    teamId: string,
    fromAgent: string,
    content: string,
    type: ChannelMessageType = "broadcast",
  ): Promise<ChannelMessage> {
    const channelId = `team-${teamId}`;
    const full: ChannelMessage = {
      id: `msg-${this.nextId++}`,
      channelId,
      fromAgent,
      toAgent: "*",
      type,
      content,
      timestamp: Date.now(),
    };

    const channel = this.getOrCreateChannel(channelId, fromAgent);
    channel.messages.push(full);

    // Notify all subscribers
    for (const [, handlers] of this.subscribers) {
      for (const handler of handlers) {
        handler(full);
      }
    }

    return full;
  }

  subscribe(
    agentId: string,
    handler: (msg: ChannelMessage) => void,
  ): () => void {
    let handlers = this.subscribers.get(agentId);
    if (!handlers) {
      handlers = new Set();
      this.subscribers.set(agentId, handlers);
    }
    handlers.add(handler);

    return () => {
      handlers!.delete(handler);
      if (handlers!.size === 0) {
        this.subscribers.delete(agentId);
      }
    };
  }

  async history(channelId: string): Promise<readonly ChannelMessage[]> {
    return this.channels.get(channelId)?.messages ?? [];
  }

  /** Get or create a direct channel between two agents */
  private getOrCreateChannel(
    channelId: string,
    ...participants: string[]
  ): MutableChannel {
    let channel = this.channels.get(channelId);
    if (!channel) {
      channel = {
        id: channelId,
        teamId: channelId.startsWith("team-")
          ? channelId.slice(5)
          : "direct",
        participants,
        messages: [],
        createdAt: Date.now(),
      };
      this.channels.set(channelId, channel);
    }
    return channel;
  }

  private notifySubscribers(
    agentId: string,
    msg: ChannelMessage,
  ): void {
    // Notify specific agent subscribers
    const handlers = this.subscribers.get(agentId);
    if (handlers) {
      for (const handler of handlers) {
        handler(msg);
      }
    }
    // Notify wildcard subscribers
    if (agentId !== "*") {
      const wildcardHandlers = this.subscribers.get("*");
      if (wildcardHandlers) {
        for (const handler of wildcardHandlers) {
          handler(msg);
        }
      }
    }
  }
}
