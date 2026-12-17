import type {
  FireworksHttpRequest,
  FireworksHttpResponse,
  FireworksTransport,
} from "../../lib/fireworks/client.ts";

export interface MockCall {
  index: number;
  url: string;
  method: string;
  headers: Record<string, string>;
  bodyText: string;
  body: Record<string, unknown>;
  timeoutMs: number;
}

export interface MockTransportHandle {
  transport: FireworksTransport;
  calls: MockCall[];
}

export type MockHandler = (
  call: MockCall,
) => FireworksHttpResponse | Promise<FireworksHttpResponse>;

export function createMockTransport(handler: MockHandler): MockTransportHandle {
  const calls: MockCall[] = [];
  const transport: FireworksTransport = async (request: FireworksHttpRequest) => {
    let parsedBody: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(request.body);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        parsedBody = parsed as Record<string, unknown>;
      }
    } catch {
      parsedBody = {};
    }
    const call: MockCall = {
      index: calls.length,
      url: request.url,
      method: request.method,
      headers: request.headers,
      bodyText: request.body,
      body: parsedBody,
      timeoutMs: request.timeoutMs,
    };
    calls.push(call);
    return handler(call);
  };
  return { transport, calls };
}

export function jsonHttpResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): FireworksHttpResponse {
  return {
    status: init.status ?? 200,
    headers: {
      "content-type": "application/json",
      "x-firerouter-served-model": "deepseek-v4p1-flash-1214-ultrafast",
      ...(init.headers ?? {}),
    },
    bodyText: typeof body === "string" ? body : JSON.stringify(body),
  };
}

export interface CompletionEnvelopeOptions {
  id?: string;
  model?: string;
  finishReason?: string;
  cost?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  content?: string | null;
}

export function completionEnvelope(
  content: string,
  options: CompletionEnvelopeOptions = {},
): Record<string, unknown> {
  return {
    id: options.id ?? "chatcmpl-test-0001",
    object: "chat.completion",
    model: options.model ?? "deepseek-v4p1-flash-1214-ultrafast",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: options.content === undefined ? content : options.content,
        },
        finish_reason: options.finishReason ?? "stop",
      },
    ],
    usage: {
      prompt_tokens: options.promptTokens ?? 1200,
      completion_tokens: options.completionTokens ?? 420,
      total_tokens: options.totalTokens ?? 1620,
      cost: options.cost ?? 0.00004,
    },
  };
}

export function createFakeClock(start = 0): {
  now: () => number;
  advance: (ms: number) => void;
  sleep: (ms: number) => Promise<void>;
  sleeps: number[];
} {
  let current = start;
  const sleeps: number[] = [];
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
    sleep: async (ms: number) => {
      sleeps.push(ms);
      current += ms;
    },
    sleeps,
  };
}
