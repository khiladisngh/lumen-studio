import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import type { StudioEventFrame } from "./types";

export interface ParsedSseFrame {
  id: string | null;
  event: string;
  data: string;
}

/** Parse raw SSE text into discrete frames plus any incomplete trailing buffer. */
export function parseSseChunk(buffer: string): {
  frames: ParsedSseFrame[];
  remainder: string;
} {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  const remainder = blocks.pop() ?? "";
  const frames: ParsedSseFrame[] = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    let id: string | null = null;
    let event = "message";
    const dataLines: string[] = [];

    for (const rawLine of block.split("\n")) {
      if (rawLine.startsWith(":")) continue;
      const colonIdx = rawLine.indexOf(":");
      const field = colonIdx === -1 ? rawLine : rawLine.slice(0, colonIdx);
      let value = colonIdx === -1 ? "" : rawLine.slice(colonIdx + 1);
      if (value.startsWith(" ")) {
        value = value.slice(1);
      }
      if (field === "id") {
        id = value;
      } else if (field === "event") {
        event = value || "message";
      } else if (field === "data") {
        dataLines.push(value);
      }
    }

    if (dataLines.length > 0 || id !== null) {
      frames.push({ id, event, data: dataLines.join("\n") });
    }
  }

  return { frames, remainder };
}

export function invalidateQueriesForEvent(
  queryClient: QueryClient,
  frame: StudioEventFrame,
): void {
  const eventType = frame.event_type;
  if (eventType.startsWith("order.") || eventType.startsWith("qa.")) {
    void queryClient.invalidateQueries({ queryKey: ["orders"] });
    if (frame.entity_id) {
      void queryClient.invalidateQueries({ queryKey: ["orders", frame.entity_id, "trace"] });
      void queryClient.invalidateQueries({ queryKey: ["orders", frame.entity_id, "costs"] });
    }
    void queryClient.invalidateQueries({ queryKey: ["costs"] });
    return;
  }

  if (eventType.startsWith("studio.")) {
    void queryClient.invalidateQueries({ queryKey: ["studios"] });
    return;
  }

  if (eventType.startsWith("resource_gate.") || eventType.startsWith("farm.")) {
    void queryClient.invalidateQueries({ queryKey: ["farm"] });
    void queryClient.invalidateQueries({ queryKey: ["agents"] });
    return;
  }

  if (eventType.startsWith("cost.") || eventType.startsWith("ledger.")) {
    void queryClient.invalidateQueries({ queryKey: ["costs"] });
    return;
  }

  void queryClient.invalidateQueries({ queryKey: ["orders"] });
  void queryClient.invalidateQueries({ queryKey: ["farm"] });
}

export type SseConnectionState =
  | "disconnected"
  | "connecting"
  | "live"
  | "reconnecting"
  | "error";

export interface StudioSseClientOptions {
  token: string;
  endpoint?: string;
  initialSeq?: number;
  limit?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  fetchImpl?: typeof fetch;
  onEvent?: (frame: StudioEventFrame) => void;
  onStateChange?: (state: SseConnectionState) => void;
  queryClient?: QueryClient;
}

/**
 * Authenticated `fetch()` ReadableStream SSE client with `Authorization: Bearer`,
 * `since_seq` cursor resume, bounded exponential backoff, and TanStack Query invalidation.
 */
export class StudioSseClient {
  private readonly token: string;
  private readonly endpoint: string;
  private readonly limit: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly onEvent?: (frame: StudioEventFrame) => void;
  private readonly onStateChange?: (state: SseConnectionState) => void;
  private readonly queryClient?: QueryClient;

  private lastSeq: number;
  private stopped = false;
  private abortController: AbortController | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;

  constructor(options: StudioSseClientOptions) {
    this.token = options.token.trim();
    this.endpoint = options.endpoint ?? "/api/v1/events/stream";
    this.lastSeq = options.initialSeq ?? 0;
    this.limit = options.limit ?? 50;
    this.baseDelayMs = options.baseDelayMs ?? 1000;
    this.maxDelayMs = options.maxDelayMs ?? 15_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.onEvent = options.onEvent;
    this.onStateChange = options.onStateChange;
    this.queryClient = options.queryClient;
  }

  get cursor(): number {
    return this.lastSeq;
  }

  start(): void {
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.abortController?.abort();
    this.abortController = null;
    this.onStateChange?.("disconnected");
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const delay = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** this.attempt);
    this.attempt += 1;
    this.onStateChange?.("reconnecting");
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, delay);
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.onStateChange?.(this.attempt === 0 ? "connecting" : "reconnecting");

    const controller = new AbortController();
    this.abortController = controller;
    const url = `${this.endpoint}?since_seq=${this.lastSeq}&limit=${this.limit}`;
    const authHeader = /^bearer\s+/i.test(this.token) ? this.token : `Bearer ${this.token}`;

    try {
      const response = await this.fetchImpl(url, {
        method: "GET",
        headers: {
          Authorization: authHeader,
          Accept: "text/event-stream",
          "Cache-Control": "no-cache",
        },
        signal: controller.signal,
      });

      if (response.status === 401 || response.status === 403) {
        this.onStateChange?.("error");
        this.stopped = true;
        return;
      }

      if (!response.ok || !response.body) {
        this.scheduleReconnect();
        return;
      }

      this.attempt = 0;
      this.onStateChange?.("live");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (!this.stopped) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          buffer += decoder.decode(value, { stream: true });
          const { frames, remainder } = parseSseChunk(buffer);
          buffer = remainder;
          for (const frame of frames) {
            this.handleFrame(frame);
          }
        }
      }

      // Flush final buffered chunk if stream closed cleanly after delivering a batch.
      if (buffer.trim().length > 0) {
        const { frames } = parseSseChunk(`${buffer}\n\n`);
        for (const frame of frames) {
          this.handleFrame(frame);
        }
      }

      if (!this.stopped) {
        this.scheduleReconnect();
      }
    } catch {
      if (!this.stopped) {
        this.scheduleReconnect();
      }
    }
  }

  private handleFrame(raw: ParsedSseFrame): void {
    if (raw.id) {
      const parsedId = Number(raw.id);
      if (Number.isFinite(parsedId) && parsedId > this.lastSeq) {
        this.lastSeq = parsedId;
      }
    }
    if (!raw.data) return;

    try {
      const parsed = JSON.parse(raw.data) as StudioEventFrame;
      if (typeof parsed.seq === "number" && parsed.seq > this.lastSeq) {
        this.lastSeq = parsed.seq;
      }
      this.onEvent?.(parsed);
      if (this.queryClient) {
        invalidateQueriesForEvent(this.queryClient, parsed);
      }
    } catch {
      // Ignore malformed keepalive or non-JSON event frames.
    }
  }
}

export interface UseStudioEventStreamResult {
  connectionState: SseConnectionState;
  lastSeq: number;
}

export function useStudioEventStream(
  token: string | null,
  enabled: boolean,
): UseStudioEventStreamResult {
  const queryClient = useQueryClient();
  const [liveState, setLiveState] = useState<SseConnectionState>("disconnected");
  const [lastSeq, setLastSeq] = useState(0);

  useEffect(() => {
    if (!enabled || !token) {
      return;
    }

    const client = new StudioSseClient({
      token,
      queryClient,
      onStateChange: setLiveState,
      onEvent: (frame) => {
        setLastSeq((prev) => Math.max(prev, frame.seq));
      },
    });
    client.start();

    return () => {
      client.stop();
    };
  }, [enabled, queryClient, token]);

  return {
    connectionState: enabled && token ? liveState : "disconnected",
    lastSeq,
  };
}
