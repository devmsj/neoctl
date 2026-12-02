import type { ModelGateway, ModelRequest } from "../model/model-gateway.js";
import type { ContextMetrics } from "../types/events.js";

/** Local estimate without blocking the event loop: the async form tokenizes in worker threads. */
async function localEstimate(gateway: ModelGateway, request: ModelRequest): Promise<number | undefined> {
  try {
    if (gateway.estimateInputTokensAsync) return await gateway.estimateInputTokensAsync(request);
    return gateway.estimateInputTokens?.(request);
  } catch { return undefined; /* Optional local estimate. */ }
}

async function remoteCount(gateway: ModelGateway, request: ModelRequest): Promise<number | undefined> {
  try { return await gateway.countInputTokens?.(request); } catch { return undefined; /* Unsupported/broken counters are silent. */ }
}

/**
 * Last counted input plus local growth; no learned ratios or usage-based calibration.
 * `metrics` may still be computing: the local estimate (and the remote count) run concurrently with it,
 * since none depends on another — sequential awaits would add their latencies to every open and turn.
 */
export class ContextTokenCalibration {
  private anchor?: { model?: string; gateway: ModelGateway; offset: number };

  reset(): void { this.anchor = undefined; }

  async apply(metrics: ContextMetrics | Promise<ContextMetrics>, gateway: ModelGateway, request?: ModelRequest): Promise<ContextMetrics> {
    const [resolved, local] = await Promise.all([metrics, request ? localEstimate(gateway, request) : undefined]);
    // Read after the awaits: a correct() that finished meanwhile set the anchor this estimate must use.
    const anchor = this.anchor;
    let tokens = local;
    if (anchor && anchor.model === resolved.model && anchor.gateway === gateway) tokens = (tokens ?? resolved.estimatedInputTokens) + anchor.offset;
    return this.withTokens(resolved, tokens);
  }

  async correct(metrics: ContextMetrics | Promise<ContextMetrics>, gateway: ModelGateway, request: ModelRequest): Promise<ContextMetrics> {
    // Each request starts from its own local estimate, never a stale remote correction.
    const [resolved, local, tokens] = await Promise.all([metrics, localEstimate(gateway, request), remoteCount(gateway, request)]);
    if (Number.isSafeInteger(tokens) && tokens! > 0 && !request.cancellation?.aborted) {
      this.anchor = { model: resolved.model, gateway, offset: tokens! - (local ?? resolved.estimatedInputTokens) };
      return this.withTokens(resolved, tokens);
    }
    this.reset();
    return this.withTokens(resolved, local);
  }

  private withTokens(metrics: ContextMetrics, tokens: number | undefined): ContextMetrics {
    if (!Number.isFinite(tokens) || tokens! < 0) return metrics;
    const estimatedInputTokens = Math.max(0, Math.ceil(tokens!));
    return { ...metrics, estimatedInputTokens, inputTokenSource: "estimate" as const,
      contextUsageRatio: metrics.contextWindowTokens ? estimatedInputTokens / metrics.contextWindowTokens : undefined };
  }
}
